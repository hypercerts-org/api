local function activity_filter_values(key, format)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if format == "did" and not valid_did(item) then
      invalid("each " .. key .. " value must be a valid DID; resolve handles to DIDs first")
    elseif format == "activityUri" then
      local valid, collection = valid_bounded_record_uri(item)
      if not valid or collection ~= ACTIVITY then
        invalid("each uris value must be a full org.hypercerts.claim.activity AT-URI with a DID authority")
      end
    end
  end)
end

local function activity_contributor_match(values, dids)
  local marks = bind_values(values, dids)
  local set = table.concat(marks, ", ")
  local identity = "contributor.value->'contributorIdentity'->>'identity'"
  local information_identifier = "ci.record::jsonb->>'identifier'"
  return "EXISTS (SELECT 1 FROM jsonb_array_elements(" ..
    "CASE WHEN jsonb_typeof(activity.record::jsonb->'contributors') = 'array' " ..
    "THEN activity.record::jsonb->'contributors' ELSE '[]'::jsonb END) AS contributor(value) " ..
    "LEFT JOIN " .. visible_records("ci") .. " ON ci.collection = 'org.hypercerts.claim.contributorInformation' " ..
    "AND jsonb_typeof(contributor.value->'contributorIdentity'->'cid') = 'string' " ..
    "AND ci.uri = (contributor.value->'contributorIdentity'->>'uri') " ..
    "WHERE (" .. identity .. " IN (" .. set .. ") " ..
    "OR substring(" .. identity .. " from '^at://([^/]+)/') IN (" .. set .. ") " ..
    "OR " .. information_identifier .. " IN (" .. set .. ") " ..
    "OR substring(" .. information_identifier .. " from '^at://([^/]+)/') IN (" .. set .. ")))"
end

local function activity_query(authors, has_organization_record, contributors, involved_actors, uris, search, limit, cursor, direction, include_total, sort_by)
  local where, values = { "activity.collection = $1" }, { ACTIVITY }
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
  local filter_sql = table.concat(where, " AND ")
  if cursor then
    values[#values + 1] = cursor.t
    local timestamp = "$" .. #values
    values[#values + 1] = cursor.u
    local uri = "$" .. #values
    local operator = direction == "asc" and ">" or "<"
    where[#where + 1] = ranked_cursor_sql(values, cursor, "(sorted.sort_at, activity.uri) " .. operator ..
      " ((" .. timestamp .. ")::timestamptz, " .. uri .. ")")
  end

  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local page_sql = "SELECT " .. (include_total and "sorted.sort_at AS sort_at, " or "") ..
    "activity.uri, activity.did, activity.cid, activity.indexed_at::text AS indexed_at, " ..
    "activity.record::text AS record, to_char(sorted.sort_at AT TIME ZONE 'UTC', " ..
    "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp" .. ranked_column(rank_sql) .. " " ..
    "FROM " .. visible_records("activity") .. " CROSS JOIN LATERAL (SELECT " .. created_at_sort("activity") .. " AS sort_at) AS sorted" ..
    ranked_join(rank_sql) .. " " ..
    "WHERE " .. table.concat(where, " AND ") .. " ORDER BY " .. ranked_order(rank_sql) .. "sorted.sort_at " .. ordering ..
    ", activity.uri " .. ordering .. " LIMIT $" .. #values
  local sql = page_sql
  if include_total then
    sql = "WITH total AS (SELECT COUNT(*) AS total_count FROM " .. visible_records("activity") .. " WHERE " .. filter_sql .. "), " ..
      "page AS (" .. page_sql .. ") " ..
      "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, page.sort_timestamp, total.total_count " ..
      "FROM total LEFT JOIN page ON TRUE ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  end

  local rows = query(sql, values)
  local total_count
  if include_total then
    total_count = rows[1] and tonumber(rows[1].total_count)
    if not total_count or total_count < 0 or total_count > 9007199254740991 or total_count % 1 ~= 0 then
      error("ActivityQueryFailed: activity count unavailable", 0)
    end
    if rows[1].uri == nil then rows = {} end
  end
  local more = #rows > limit
  if more then rows[#rows] = nil end

  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = activity_view(row) end
  hydrate_activity_views(views)

  local next_cursor
  if more then
    local last = rows[#rows]
    next_cursor = keyset_cursor_encode(direction, last, rank_sql ~= nil)
  end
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
  local uris = activity_filter_values("uris", "activityUri")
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
