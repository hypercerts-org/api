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

local function badge_definition_search_fields(record)
  return { record .. "->>'title'", record .. "->>'description'" }
end

local function query_badge_definitions(authors, badge_types, uris, search, page)
  local where, values = { "collection = " .. collection_literal(COLLECTION) }, {}
  if uris then add_in(where, values, "uri", uris) end
  add_badge_definition_filter(where, values, "did", authors)
  add_badge_definition_filter(where, values, "record::jsonb->>'badgeType'", badge_types)
  if search ~= nil then
    -- Migration 006's hc_badge_definition_search_trgm covers these fields.
    where[#where + 1] = text_search_matcher(values, search)("happyview_records", badge_definition_search_fields)
  end
  local rank_sql = search_rank_for(page.sort_by, values, search, { "record::jsonb->>'title'" })
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "BadgeDefinitionQueryFailed", record_name = "badge definition", sort_key = created_at_sort(),
    rank_sql = rank_sql, where = where, values = values, limit = page.limit, cursor = page.cursor,
    direction = page.direction, include_total = page.include_total,
  })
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
  return views, next_cursor, total_count
end

local function handle_search_badge_definitions()
  keys_only(params, {
    search = true, uris = true, authors = true, badgeTypes = true, sortDirection = true, limit = true, cursor = true,
    includeAwardCount = true, sortBy = true, includeTotal = true,
  })
  local search = parse_search_term(params)
  local authors = badge_definition_filter_values("authors", valid_did, "valid DIDs")
  local badge_types = badge_definition_filter_values("badgeTypes", nil, nil, 100)
  local uris = record_uri_values(params, COLLECTION)
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local sort_by = parse_search_sort(params)
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", valid_badge_definition_uri)
  local include_award_count = parse_query_flag(params, "includeAwardCount")
  local include_total = parse_include_total(params)
  local views, next_cursor, total_count = query_badge_definitions(authors, badge_types, uris, search, {
    limit = limit, cursor = cursor, direction = direction, sort_by = sort_by, include_total = include_total,
  })
  if include_award_count then add_badge_award_counts(views, query) end
  local response = { badgeDefinitions = toarray(views) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end

function handle()
  return handle_search_badge_definitions()
end
