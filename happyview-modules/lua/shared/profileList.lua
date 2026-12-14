local PROFILE_LIST_ORGANIZATION = "app.certified.actor.organization"

local function valid_profile_uri(value)
  local valid, collection = valid_record_uri(value)
  -- The record key is the last path segment, so this suffix means rkey == "self".
  return valid and collection == PROFILE and value:sub(-5) == "/self"
end

local function profile_filter_values(params, key)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if not valid_did(item) then invalid("each " .. key .. " value must be a valid DID") end
  end)
end

-- Leaves out accounts whose visible organization record is marked unlisted.
-- Accounts without an organization record, and organizations with any other
-- or no visibility, stay.
local function add_unlisted_organization_filter(where, did_column)
  where[#where + 1] = "NOT EXISTS (SELECT 1 FROM " .. visible_records("organization") .. " " ..
    "WHERE organization.collection = " .. collection_literal(PROFILE_LIST_ORGANIZATION) .. " AND organization.rkey = 'self' " ..
    "AND organization.did = " .. did_column .. " AND organization.record::jsonb->>'visibility' = 'unlisted')"
end

local function query_profiles(filters, limit, cursor, direction, include_total)
  local where, values = { "collection = " .. collection_literal(PROFILE), "rkey = 'self'" }, {}
  if filters.actors then add_in(where, values, "did", filters.actors) end
  -- Without an alias, filters apply to happyview_records on every query path.
  add_organization_record_filter(where, filters.hasOrganizationRecord, "happyview_records.did")
  if filters.excludeUnlisted then add_unlisted_organization_filter(where, "happyview_records.did") end
  local search = filters.search
  if search then
    values[#values + 1] = search
    local term = "$" .. #values
    where[#where + 1] = "(strpos(lower(COALESCE(record::jsonb->>'displayName', '')), lower(" .. term
      .. ")) > 0 OR strpos(lower(COALESCE(record::jsonb->>'description', '')), lower(" .. term .. ")) > 0)"
  end
  local rank_sql = search_rank_for(filters.sortBy, values, search, { "record::jsonb->>'displayName'" })
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "ProfileQueryFailed", sort_key = created_at_sort(), rank_sql = rank_sql,
    where = where, values = values, limit = limit, cursor = cursor, direction = direction, include_total = include_total,
  })
  local profiles = {}
  for _, row in ipairs(rows) do profiles[#profiles + 1] = record_view(row) end
  return profiles, next_cursor, total_count
end

local function profiles_response(search_enabled)
  local allowed = {
    limit = true, cursor = true, sortDirection = true, hasOrganizationRecord = true, excludeUnlisted = true,
  }
  if search_enabled then
    allowed.actors = true
    allowed.search = true
    allowed.sortBy = true
  else
    allowed.includeTotal = true
  end
  keys_only(params, allowed)
  local actors
  if search_enabled then actors = profile_filter_values(params, "actors") end
  local search
  if search_enabled then
    search = scalar(params, "search")
    if search == nil then invalid("search is required") end
    search = search:match("^%s*(.-)%s*$")
    if search == "" then search = nil else search = search:lower() end
  end

  local include_total = not search_enabled and parse_include_total(params)
  local limit = parse_list_limit(params)

  local direction = parse_sort_direction(params)
  local sort_by = search_enabled and parse_search_sort(params) or "createdAt"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", valid_profile_uri)
  local filters = {
    actors = actors,
    search = search,
    hasOrganizationRecord = parse_optional_flag(params, "hasOrganizationRecord"),
    excludeUnlisted = parse_query_flag(params, "excludeUnlisted"),
    sortBy = sort_by,
  }
  local profiles, next_cursor, total_count = query_profiles(filters, limit, cursor, direction, include_total)
  local response = { profiles = toarray(profiles), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
