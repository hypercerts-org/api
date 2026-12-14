local FEATURE_VIEW_TYPE = "org.hypercerts.entity.defs#featureView"

local function feature_filter_values(params, key, validate, description, max_bytes)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if max_bytes and #item > max_bytes then
      invalid(key .. " entries must be at most " .. max_bytes .. " UTF-8 bytes")
    end
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
  end)
end

local function feature_add_types(where, values, binds)
  if values == nil then return end
  if #values == 0 then
    where[#where + 1] = "FALSE"
    return
  end
  local placeholders = {}
  for _, value in ipairs(values) do
    binds[#binds + 1] = value
    placeholders[#placeholders + 1] = "$" .. #binds
  end
  where[#where + 1] = "(jsonb_typeof(feature.record::jsonb -> 'type') = 'string' AND " ..
    "feature.record::jsonb ->> 'type' IN (" .. table.concat(placeholders, ", ") .. "))"
end

local function feature_parse_organization_filter(params)
  local value = params.hasOrganizationRecord
  if value == nil then return nil end
  if type(value) == "boolean" then return value end
  value = scalar(params, "hasOrganizationRecord")
  if value == "true" then return true end
  if value == "false" then return false end
  invalid("hasOrganizationRecord must be true or false")
end

local function feature_query_rows(sql, binds)
  if db.backend() ~= "postgres" then error("FeatureQueryFailed: feature API requires PostgreSQL", 0) end
  local ok, rows = pcall(db.raw, sql, binds)
  if not ok or type(rows) ~= "table" then error("FeatureQueryFailed: feature lookup failed", 0) end
  return rows
end

local function feature_make_view(row)
  local view = feature_projection_view(row)
  view["$type"] = FEATURE_VIEW_TYPE
  return view
end

local function feature_hydrate(views)
  local ok = pcall(feature_projection_hydrate, views)
  if not ok then error("FeatureQueryFailed: author hydration failed", 0) end
end

local function feature_list_rows(filters, limit, cursor, direction)
  local where, binds = { "feature.collection = $1" }, { FEATURE_COLLECTION }
  local uris = record_uri_values(params, FEATURE_COLLECTION)
  if uris then add_in(where, binds, "feature.uri", uris) end
  if filters.authors then add_in(where, binds, "feature.did", filters.authors) end
  feature_add_types(where, filters.types, binds)
  if filters.hasOrganizationRecord ~= nil then
    local predicate = filters.hasOrganizationRecord and "EXISTS" or "NOT EXISTS"
    where[#where + 1] = predicate .. " (SELECT 1 FROM " .. visible_records("organization") .. " " ..
      "WHERE organization.collection = 'app.certified.actor.organization' " ..
      "AND organization.rkey = 'self' AND organization.did = feature.did)"
  end
  return query_record_page({
    query = feature_query_rows, failure = "FeatureQueryFailed",
    alias = "feature", sort_key = created_at_sort("feature"), where = where, values = binds,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })
end

local function list_features()
  keys_only(params, {
    uris = true,
    authors = true,
    hasOrganizationRecord = true,
    types = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })
  local authors = feature_filter_values(params, "authors", valid_did, "valid DIDs")
  local types = feature_filter_values(params, "types", nil, nil, 64)
  local has_organization_record = feature_parse_organization_filter(params)
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor_value = params.cursor
  if cursor_value ~= nil and type(cursor_value) ~= "string" then invalid("cursor must occur once as a string") end
  local cursor = decode_record_cursor(cursor_value, direction, feature_valid_uri)
  local rows, next_cursor, total_count = feature_list_rows({
    authors = authors,
    hasOrganizationRecord = has_organization_record,
    types = types,
  }, limit, cursor, direction)

  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = feature_make_view(row) end
  feature_hydrate(views)

  local response = { features = toarray(views), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return list_features()
end
