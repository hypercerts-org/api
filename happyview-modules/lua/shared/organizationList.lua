-- Hydrates page rows through the shared actor lookup, keeping this API's error
-- mapping. Rows are unique per DID, so the result keeps row order.
local function organization_actors(rows)
  local dids = {}
  for index, row in ipairs(rows) do dids[index] = row.did end
  return lookup_actors(dids, query)
end

local function valid_organization_uri(value)
  local valid, collection = valid_record_uri(value)
  -- The record key is the last path segment, so this suffix means rkey == "self".
  return valid and collection == ORGANIZATION and value:sub(-5) == "/self"
end

local function organization_filter_values(params, key)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if key == "actors" and not valid_did(item) then invalid("each actors value must be a valid DID") end
    if key == "organizationTypes" and #item > 128 then
      invalid("each organizationTypes value must be at most 128 characters")
    end
  end)
end

local function add_organization_types(where, values, organization_types)
  if not organization_types then return end
  if #organization_types == 0 then where[#where + 1] = "FALSE"; return end
  local placeholders = {}
  for _, organization_type in ipairs(organization_types) do
    values[#values + 1] = organization_type
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local array_value = "CASE WHEN jsonb_typeof(organization.record::jsonb->'organizationType') = 'array' " ..
    "THEN organization.record::jsonb->'organizationType' ELSE '[]'::jsonb END"
  where[#where + 1] = "EXISTS (SELECT 1 FROM jsonb_array_elements_text(" .. array_value ..
    ") AS organization_type(value) WHERE organization_type.value IN (" .. table.concat(placeholders, ", ") .. "))"
end

local function organization_search_fields(record)
  return { record .. "->>'legalName'" }
end

-- The organization's legal name or its account's visible profile matches.
local function organization_search_condition(values, search)
  local indexed = text_search_indexed(search)
  local matches = text_search_matcher(values, search)
  -- Check each candidate's own profile, by account. Through the profile index
  -- or a hashed subquery, a term would read every personal profile, and those
  -- far outnumber organizations. OFFSET 0 keeps PostgreSQL from hashing it.
  local parsed = indexed and text_search_parsed_matcher(values, search) or matches
  local profile = "EXISTS (SELECT 1 FROM " .. visible_records("profile") .. " WHERE profile.collection = " ..
    collection_literal(PROFILE) .. " AND profile.did = organization.did AND profile.rkey = 'self' AND " ..
    parsed("profile", profile_search_fields) .. " OFFSET 0)"
  if not indexed then return "(" .. matches("organization", organization_search_fields) .. " OR " .. profile .. ")" end
  -- Legal names come from hc_organization_search_trgm. An account has one
  -- organization record, with key self, so a matching one is the candidate's own.
  return "(organization.did IN (SELECT named.did FROM " .. visible_records("named") .. " WHERE named.collection = " ..
    collection_literal(ORGANIZATION) .. " AND named.rkey = 'self' AND " ..
    matches("named", organization_search_fields) .. ") OR " .. profile .. ")"
end

local function query_organizations(filters, limit, cursor, direction, include_total)
  local where, values = { "organization.collection = " .. collection_literal(ORGANIZATION), "organization.rkey = 'self'" }, {}
  if filters.actors then add_in(where, values, "organization.did", filters.actors) end
  add_organization_types(where, values, filters.organizationTypes)
  if filters.visibility ~= nil then
    values[#values + 1] = filters.visibility
    where[#where + 1] = "organization.record::jsonb->>'visibility' = $" .. #values
  end
  if filters.excludeUnlisted then
    where[#where + 1] = "(organization.record::jsonb->>'visibility') IS DISTINCT FROM 'unlisted'"
  end
  local search = filters.search
  local profile_collection = collection_literal(PROFILE)
  if search then where[#where + 1] = organization_search_condition(values, search) end
  -- Search matches the legal name or the account's profile, so rank by the better of its two names.
  local rank_sql = search_rank_for(filters.sortBy, values, search, {
    "organization.record::jsonb->>'legalName'",
    "(SELECT profile.record::jsonb->>'displayName' FROM " .. visible_records("profile") ..
      " WHERE profile.collection = " .. profile_collection .. " AND profile.did = organization.did" ..
      " AND profile.rkey = 'self' LIMIT 1)",
  })
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "OrganizationQueryFailed", alias = "organization", sort_key = created_at_sort("organization"),
    rank_sql = rank_sql,
    where = where, values = values, limit = limit, cursor = cursor, direction = direction, include_total = include_total,
  })
  return organization_actors(rows), next_cursor, total_count
end

local function organizations_response(search_enabled)
  local allowed = {
    organizationTypes = true,
    visibility = true,
    excludeUnlisted = true,
    sortDirection = true,
    limit = true,
    cursor = true,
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
  if search_enabled then actors = organization_filter_values(params, "actors") end
  local organization_types = organization_filter_values(params, "organizationTypes")
  local visibility = scalar(params, "visibility")
  local search
  if search_enabled then
    search = scalar(params, "search")
    if search == nil then invalid("search is required") end
    search = search:match("^%s*(.-)%s*$")
    if search == "" then search = nil end
  end

  local include_total = not search_enabled and parse_include_total(params)
  local limit = parse_list_limit(params)

  local direction = parse_sort_direction(params)
  local sort_by = search_enabled and parse_search_sort(params) or "createdAt"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", valid_organization_uri)
  local exclude_unlisted = parse_query_flag(params, "excludeUnlisted")
  if exclude_unlisted and visibility == "unlisted" then
    invalid("excludeUnlisted cannot be combined with visibility=unlisted")
  end
  local filters = {
    actors = actors,
    organizationTypes = organization_types,
    visibility = visibility,
    excludeUnlisted = exclude_unlisted,
    search = search,
    sortBy = sort_by,
  }
  local actors_result, next_cursor, total_count = query_organizations(filters, limit, cursor, direction, include_total)
  local response = { actors = toarray(actors_result), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
