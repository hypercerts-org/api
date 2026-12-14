local function location_filter_values(params, key, validate, description, max_bytes)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if max_bytes and #item > max_bytes then invalid(key .. " entries must be at most " .. max_bytes .. " UTF-8 bytes") end
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
  end)
end

local function add_optional_in(where, params, column, values)
  if not values then return end
  if #values == 0 then where[#where + 1] = "FALSE"; return end
  local placeholders = {}
  for _, value in ipairs(values) do
    params[#params + 1] = value
    placeholders[#placeholders + 1] = "$" .. #params
  end
  where[#where + 1] = column .. " IN (" .. table.concat(placeholders, ",") .. ")"
end

local function query_locations(filters, limit, cursor, direction, include_total)
  if db.backend() ~= "postgres" then error("LocationQueryFailed: location API requires PostgreSQL", 0) end
  local where, binds = { "collection = $1" }, { COLLECTION }
  add_optional_in(where, binds, "did", filters.authors)
  add_optional_in(where, binds, "uri", filters.uris)
  add_optional_in(where, binds, "(record::jsonb)->>'locationType'", filters.locationTypes)
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "LocationQueryFailed",
    sort_key = created_at_sort(), where = where, values = binds,
    limit = limit, cursor = cursor, direction = direction, include_total = include_total,
  })
  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = record_view(row) end
  hydrate(views)
  return views, next_cursor, total_count
end

local function list_locations()
  keys_only(params, { authors = true, uris = true, locationTypes = true, limit = true, includeTotal = true, cursor = true, sortDirection = true })
  local authors = location_filter_values(params, "authors", valid_did, "valid DIDs")
  local uris = location_filter_values(params, "uris", valid_location_uri, "full app.certified.location AT-URIs with DID authorities")
  local types = location_filter_values(params, "locationTypes", nil, nil, 20)
  local limit = parse_list_limit(params)
  local include_total = parse_include_total(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_location_uri)
  local views, next_cursor, total_count = query_locations({ authors = authors, uris = uris, locationTypes = types }, limit, cursor, direction, include_total)
  local response = { locations = toarray(views), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return list_locations()
end
