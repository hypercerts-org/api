-- Searches accounts by name (TECH-908): a profile's displayName or an
-- organization's legalName. Each result is one account, so the keyset key is
-- the account DID rather than a record URI. See query-paths.md "Account search".

local function actor_dids(values)
  local supplied = query_string_values(values, "actors")
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if not valid_did(item) then invalid("each actors value must be a valid DID") end
  end)
end

local PROFILE_COLUMNS = { "parsed.record->>'displayName' AS name" }
local ORGANIZATION_COLUMNS = {
  "parsed.record->>'legalName' AS name", "parsed.record->>'visibility' AS visibility",
}

-- Visible self records in `collection` meeting `conditions` (on the stored
-- row), each parsed once: DID, URI, sort timestamp and `columns`, SQL over
-- `parsed.record`. Only these scalars leave the subquery.
local function account_records(collection, conditions, columns)
  local where = { "collection = " .. collection_literal(collection), "rkey = 'self'" }
  table.move(conditions, 1, #conditions, #where + 1, where)
  return "(SELECT parsed.did, parsed.uri, " .. created_at_sort("parsed") .. " AS sort_at, " ..
    table.concat(columns, ", ") .. " FROM " ..
    parsed_records(visible_records(), table.concat(where, " AND "), "parsed") .. ")"
end

-- An account one name matched still needs its other record. Looks it up by
-- DID, only when that record's own half did not match.
local function other_record(collection, columns, kind, found)
  return " LEFT JOIN LATERAL " .. account_records(collection, {
    "did = matched_" .. found .. ".did", "matched_" .. kind .. ".did IS NULL",
  }, columns) .. " AS other_" .. kind .. " ON TRUE"
end

-- One row per matching account: its DID, the earlier of its two records'
-- createdAt, and with sortBy=relevance the rank of its better name. Each name
-- half uses its trigram index (migration 006); a full join merges them by DID.
-- Without a term both halves hold every record, so no lookups are needed.
local function matching_accounts(filters, values)
  local search = filters.search
  local profiles, organizations = {}, {}
  if filters.actors then
    add_in(profiles, values, "did", filters.actors)
    organizations[1] = profiles[1]
  end
  local lookups = ""
  if search then
    local matches = text_search_matcher(values, search)
    profiles[#profiles + 1] = matches("happyview_records", profile_name_fields)
    organizations[#organizations + 1] = matches("happyview_records", organization_search_fields)
    lookups = other_record(PROFILE, PROFILE_COLUMNS, "profile", "organization") ..
      other_record(ORGANIZATION, ORGANIZATION_COLUMNS, "organization", "profile")
  end
  local from = account_records(PROFILE, profiles, PROFILE_COLUMNS) .. " AS matched_profile FULL JOIN " ..
    account_records(ORGANIZATION, organizations, ORGANIZATION_COLUMNS) ..
    " AS matched_organization ON matched_organization.did = matched_profile.did" .. lookups
  local function column(kind, name)
    if not search then return "matched_" .. kind .. "." .. name end
    return "COALESCE(matched_" .. kind .. "." .. name .. ", other_" .. kind .. "." .. name .. ")"
  end
  local rank = search_rank_for(filters.sortBy, values, search, {
    column("profile", "name"), column("organization", "name"),
  })
  -- The account's organization record answers both account filters.
  local where = {}
  if filters.hasOrganizationRecord ~= nil then
    where[#where + 1] = column("organization", "uri") .. " IS " ..
      (filters.hasOrganizationRecord and "NOT NULL" or "NULL")
  end
  if filters.excludeUnlisted then
    where[#where + 1] = column("organization", "visibility") .. " IS DISTINCT FROM 'unlisted'"
  end
  return "SELECT COALESCE(matched_profile.did, matched_organization.did) AS did, LEAST(" ..
    column("profile", "sort_at") .. ", " .. column("organization", "sort_at") .. ") AS sort_at" ..
    (rank and ", " .. rank .. " AS search_rank" or "") .. " FROM " .. from ..
    (#where > 0 and " WHERE " .. table.concat(where, " AND ") or "")
end

-- The page's rows, keyed by DID as `uri` for the shared cursor and count
-- helpers, with the total when requested.
local function actor_page_rows(filters, limit, cursor, direction, include_total)
  local values = {}
  local matching = matching_accounts(filters, values)
  local rank = filters.sortBy == "relevance" and "sorted.search_rank" or nil
  local cursor_sql
  if cursor then
    values[#values + 1] = cursor.t
    values[#values + 1] = cursor.u
    local operator = direction == "asc" and ">" or "<"
    cursor_sql = ranked_cursor_sql(values, cursor, "(sorted.sort_at, sorted.did) " .. operator ..
      " (($" .. (#values - 1) .. ")::timestamptz, $" .. #values .. ")")
  end
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local page = " FROM %s AS sorted" .. ranked_join(rank) .. (cursor_sql and " WHERE " .. cursor_sql or "") ..
    " ORDER BY " .. ranked_order(rank) .. "sorted.sort_at " .. ordering .. ", sorted.did " .. ordering ..
    " LIMIT $" .. #values
  local columns = "sorted.did AS uri, to_char(sorted.sort_at AT TIME ZONE 'UTC', " ..
    "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp"
  if not include_total then
    return actor_query("SELECT " .. columns .. ranked_column(rank) .. page:format("(" .. matching .. ")"), values)
  end
  -- The left join keeps the count on an empty page.
  local sql = "WITH matching AS (" .. matching .. "), total AS (SELECT COUNT(*) AS total_count FROM matching), " ..
    "page AS (SELECT sorted.*" .. page:format("matching") .. ") SELECT " .. columns ..
    (rank and ", sorted.search_rank" or "") .. ", total.total_count FROM total LEFT JOIN page AS sorted ON TRUE ORDER BY " ..
    (rank and "sorted.search_rank DESC, " or "") .. "sorted.sort_at " .. ordering .. ", sorted.did " .. ordering
  return counted_page_rows(actor_query(sql, values), "ActorQueryFailed: account count unavailable")
end

function handle()
  keys_only(params, {
    search = true, actors = true, hasOrganizationRecord = true, excludeUnlisted = true,
    sortBy = true, sortDirection = true, limit = true, cursor = true, includeTotal = true,
  })
  local filters = {
    actors = actor_dids(params),
    search = parse_search_term(params),
    hasOrganizationRecord = parse_optional_flag(params, "hasOrganizationRecord"),
    excludeUnlisted = parse_query_flag(params, "excludeUnlisted"),
    sortBy = parse_search_sort(params),
  }
  local include_total = parse_include_total(params)
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local ranked = filters.sortBy == "relevance"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, ranked, valid_did)

  local rows, total_count = actor_page_rows(filters, limit, cursor, direction, include_total)
  local next_cursor
  if #rows > limit then
    rows[#rows] = nil
    next_cursor = keyset_cursor_encode(direction, rows[#rows], ranked)
  end
  local dids = {}
  for index, row in ipairs(rows) do dids[index] = row.uri end
  local response = { actors = toarray(lookup_actors(dids)), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
