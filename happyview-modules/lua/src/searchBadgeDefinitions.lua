local COLLECTION = "app.certified.badge.definition"

local function query(sql, values)
  if db.backend() ~= "postgres" then
    error("BadgeDefinitionQueryFailed: badge definition API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeDefinitionQueryFailed: badge definition query failed", 0) end
  return result
end

local function badge_definition_filter_values(key, validate, description, max_bytes)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if max_bytes and #item > max_bytes then
      invalid(key .. " entries must be at most " .. max_bytes .. " UTF-8 bytes")
    end
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
  end)
end

local function add_badge_definition_filter(where, values, column, items)
  if not items then return end
  if #items == 0 then where[#where + 1] = "FALSE"; return end
  local placeholders = {}
  for _, item in ipairs(items) do
    values[#values + 1] = item
    placeholders[#placeholders + 1] = "$" .. #values
  end
  where[#where + 1] = column .. " IN (" .. table.concat(placeholders, ",") .. ")"
end

local function query_badge_definitions(authors, badge_types, uris, search, limit, cursor, direction, sort_by)
  local where, values = { "collection = " .. collection_literal(COLLECTION) }, {}
  if uris then add_in(where, values, "uri", uris) end
  add_badge_definition_filter(where, values, "did", authors)
  add_badge_definition_filter(where, values, "record::jsonb->>'badgeType'", badge_types)
  if search ~= nil then
    values[#values + 1] = search
    local term = "$" .. #values
    where[#where + 1] = "(strpos(lower(COALESCE(record::jsonb->>'title', '')), lower(" .. term .. ")) > 0 " ..
      "OR strpos(lower(COALESCE(record::jsonb->>'description', '')), lower(" .. term .. ")) > 0)"
  end
  local rank_sql = search_rank_for(sort_by, values, search, { "record::jsonb->>'title'" })
  if cursor then
    values[#values + 1] = cursor.t
    local timestamp = "$" .. #values
    values[#values + 1] = cursor.u
    local uri = "$" .. #values
    local operator = direction == "asc" and ">" or "<"
    where[#where + 1] = ranked_cursor_sql(values, cursor,
      "(sorted.sort_at, uri) " .. operator .. " ((" .. timestamp .. ")::timestamptz, " .. uri .. ")")
  end
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local sort_expression = created_at_sort()
  local sql = "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record, " ..
    "to_char(sorted.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp" ..
    ranked_column(rank_sql) .. " FROM " .. visible_records() .. " CROSS JOIN LATERAL (SELECT " .. sort_expression ..
    " AS sort_at) sorted" .. ranked_join(rank_sql) .. " WHERE " ..
    table.concat(where, " AND ") .. " ORDER BY " .. ranked_order(rank_sql) .. "sorted.sort_at " .. ordering .. ", uri " .. ordering ..
    " LIMIT $" .. #values
  local rows = query(sql, values)
  local more = #rows > limit
  if more then rows[#rows] = nil end
  local views, authors_to_hydrate = {}, {}
  for _, row in ipairs(rows) do
    local view = record_view(row)
    view.indexedAt = row.indexed_at or NULL
    view.author = { did = view.did }
    views[#views + 1] = view
    authors_to_hydrate[#authors_to_hydrate + 1] = view.author
  end
  hydrate_actor_views(authors_to_hydrate, query)
  for _, author in ipairs(authors_to_hydrate) do
    if author.profile ~= NULL then
      author.profile.indexedAt = author.profile.indexedAt or NULL
    end
    if author.organization ~= NULL then
      author.organization.indexedAt = author.organization.indexedAt or NULL
    end
  end
  local next_cursor
  if more then
    local last = rows[#rows]
    next_cursor = keyset_cursor_encode(direction, last, rank_sql ~= nil)
  end
  return views, next_cursor
end

local function handle_search_badge_definitions()
  keys_only(params, {
    search = true, uris = true, authors = true, badgeTypes = true, sortDirection = true, limit = true, cursor = true,
    includeAwardCount = true, sortBy = true,
  })
  local search = scalar(params, "search")
  if search == nil then invalid("search is required") end
  search = search:match("^%s*(.-)%s*$")
  if search == "" then search = nil end
  local authors = badge_definition_filter_values("authors", valid_did, "valid DIDs")
  local badge_types = badge_definition_filter_values("badgeTypes", nil, nil, 100)
  local uris = record_uri_values(params, COLLECTION)
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local sort_by = parse_search_sort(params)
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", valid_badge_definition_uri)
  local include_award_count = parse_query_flag(params, "includeAwardCount")
  local views, next_cursor = query_badge_definitions(authors, badge_types, uris, search, limit, cursor, direction, sort_by)
  if include_award_count then add_badge_award_counts(views, query) end
  local response = { badgeDefinitions = toarray(views) }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return handle_search_badge_definitions()
end
