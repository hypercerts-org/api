local ACTIVITY_LIST_CONTRIBUTOR_INFORMATION = "org.hypercerts.claim.contributorInformation"

local function activity_filter_values(key, format)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if format == "did" and not valid_did(item) then
      invalid("each " .. key .. " value must be a valid DID; resolve handles to DIDs first")
    end
  end)
end

-- Matches activities with a contributor naming one of `dids`: an inline
-- identity that is the DID or an AT-URI in its repository, or a link to a
-- visible contributorInformation record whose identifier is or names it.
-- Validator migration 011 indexes both sides: hc_activity_contributors holds
-- each activity's contributor keys (the account each inline identity names and
-- the URI of each linked record) as GIN keys, hc_contributor_information_identifier
-- the account each identifier names. The keys overlap (&&) the DIDs plus the
-- URIs of the matching contributorInformation records, built once per query.
-- Keep both expressions identical to the indexes.
local function activity_contributor_match(values, dids)
  local marks = bind_values(values, dids)
  local wanted = {}
  for index, mark in ipairs(marks) do wanted[index] = mark .. "::text" end
  return "hc_gin_keys(hc_activity_contributor_keys(activity.record::jsonb->'contributors')) && " ..
    "hc_gin_keys(ARRAY[" .. table.concat(wanted, ", ") .. "] || ARRAY(SELECT ci.uri FROM " .. visible_records("ci") ..
    " WHERE ci.collection = " .. collection_literal(ACTIVITY_LIST_CONTRIBUTOR_INFORMATION) ..
    " AND hc_identity_account(ci.record::jsonb->>'identifier') IN (" .. table.concat(marks, ", ") .. ")))"
end

local function activity_query(authors, has_organization_record, contributors, involved_actors, uris, search, limit, cursor, direction, include_total, sort_by)
  local where, values = { "activity.collection = " .. collection_literal(ACTIVITY) }, {}
  if authors then add_in(where, values, "activity.did", authors) end
  add_organization_record_filter(where, has_organization_record, "activity.did")
  if contributors then
    if #contributors == 0 then where[#where + 1] = "FALSE"
    else where[#where + 1] = activity_contributor_match(values, contributors) end
  end
  if involved_actors then
    if #involved_actors == 0 then
      where[#where + 1] = "FALSE"
    else
      local marks = bind_values(values, involved_actors)
      where[#where + 1] = "(activity.did IN (" .. table.concat(marks, ", ") .. ") OR " ..
        activity_contributor_match(values, involved_actors) .. ")"
    end
  end
  if uris then add_in(where, values, "activity.uri", uris) end
  add_record_text_search(where, values, "activity", search)
  local rank_sql = search_rank_for(sort_by, values, search, { "activity.record::jsonb->>'title'" })
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "ActivityQueryFailed", record_name = "activity", alias = "activity", sort_key = created_at_sort("activity"),
    rank_sql = rank_sql, where = where, values = values, limit = limit, cursor = cursor, direction = direction,
    include_total = include_total,
  })
  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = activity_view(row) end
  hydrate_activity_views(views)
  return views, next_cursor, total_count
end

local function activity_list_response(search_enabled)
  local allowed = {
    authors = true,
    hasOrganizationRecord = true,
    contributors = true,
    involvedActors = true,
    uris = true,
    sortDirection = true,
    limit = true,
    cursor = true,
  }
  if search_enabled then
    allowed.search = true
    allowed.sortBy = true
  else
    allowed.includeTotal = true
  end
  keys_only(params, allowed, "unknown query parameter: ")

  local authors = activity_filter_values("authors", "did")
  local has_organization_record = parse_optional_flag(params, "hasOrganizationRecord")
  local contributors = activity_filter_values("contributors", "did")
  local involved_actors = activity_filter_values("involvedActors", "did")
  local uris = record_uri_values(params, ACTIVITY)
  local search
  if search_enabled then
    search = scalar(params, "search")
    if search == nil then invalid("search is required") end
    search = search:match("^%s*(.-)%s*$")
    if search == "" then search = nil end
  end
  local include_total = false
  if not search_enabled then include_total = parse_include_total(params) end
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local sort_by = search_enabled and parse_search_sort(params) or "createdAt"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", ACTIVITY)
  local activities, next_cursor, total_count = activity_query(
    authors, has_organization_record, contributors, involved_actors, uris, search, limit, cursor, direction, include_total,
    sort_by)
  local response = { activities = toarray(activities) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end
