local COLLECTION = BADGE_DEFINITION_COLLECTION

local function query(sql, values)
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeDefinitionQueryFailed: badge definition query failed", 0) end
  return result
end

local function badge_definition_filter_values(params, key, validate, description, max_bytes)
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

local function list_badge_definitions(authors, badge_types, uris, limit, cursor, direction, include_total)
  if db.backend() ~= "postgres" then
    error("BadgeDefinitionQueryFailed: badge definition API requires PostgreSQL", 0)
  end
  local where, values = { "collection = " .. collection_literal(COLLECTION) }, {}
  if uris then add_in(where, values, "uri", uris) end
  add_badge_definition_filter(where, values, "did", authors)
  add_badge_definition_filter(where, values, "record::jsonb->>'badgeType'", badge_types)
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "BadgeDefinitionQueryFailed",
    sort_key = created_at_sort(), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = include_total,
  })
  local views, authors_to_hydrate = {}, {}
  for _, row in ipairs(rows) do
    local view = record_view(row)
    view.author = { did = view.did }
    views[#views + 1] = view
    authors_to_hydrate[#authors_to_hydrate + 1] = view.author
  end
  hydrate_actor_views(authors_to_hydrate, query)
  return views, next_cursor, total_count
end

local function handle_list_badge_definitions()
  keys_only(params, {
    uris = true, authors = true, badgeTypes = true, limit = true, includeTotal = true, includeAwardCount = true,
    cursor = true, sortDirection = true,
  })
  local authors = badge_definition_filter_values(params, "authors", valid_did, "valid DIDs")
  local badge_types = badge_definition_filter_values(params, "badgeTypes", nil, nil, 100)
  local uris = record_uri_values(params, COLLECTION)
  local limit = parse_list_limit(params)
  local include_total = parse_include_total(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_badge_definition_uri)
  local include_award_count = parse_query_flag(params, "includeAwardCount")
  local views, next_cursor, total_count = list_badge_definitions(authors, badge_types, uris, limit, cursor, direction, include_total)
  if include_award_count then add_badge_award_counts(views, query) end
  local response = { badgeDefinitions = toarray(views), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return handle_list_badge_definitions()
end
