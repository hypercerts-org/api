local AWARD = "app.certified.badge.award"
local DEFINITION = "app.certified.badge.definition"
local RESPONSE_STATUSES = { accepted = true, rejected = true, unanswered = true }

local function valid_badge_award_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == AWARD
end

local function query(sql, values)
  if db.backend() ~= "postgres" then
    error("BadgeAwardQueryFailed: badge award API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeAwardQueryFailed: badge award query failed", 0) end
  return result
end

local function badge_award_filter_values(key, validate, description, max_bytes)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if max_bytes and #item > max_bytes then
      invalid(key .. " entries must be at most " .. max_bytes .. " UTF-8 bytes")
    end
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
  end)
end

local function subject_values()
  local value = params.subjects
  if value == nil then return nil end
  local items = {}
  if type(value) == "string" then items[1] = value
  elseif type(value) == "table" then
    for i = 1, #value do
      if type(value[i]) ~= "string" then
        invalid("subjects[" .. i .. "] must be a valid DID or full record AT-URI")
      end
      items[#items + 1] = value[i]
    end
  else invalid("subjects must be a string or repeated string parameter") end
  if #items > 100 then invalid("subjects accepts at most 100 values") end
  local subjects, seen = { dids = {}, uris = {} }, {}
  for index, item in ipairs(items) do
    local is_did = valid_did(item)
    local valid_uri, collection
    if not is_did then valid_uri, collection = valid_record_uri(item) end
    if not is_did and (not valid_uri or not valid_nsid(collection)) then
      invalid("subjects[" .. index .. "] must be a valid DID or full record AT-URI with a valid collection NSID")
    end
    if not seen[item] then
      seen[item] = true
      if is_did then subjects.dids[#subjects.dids + 1] = item
      else subjects.uris[#subjects.uris + 1] = item end
    end
  end
  return subjects
end

local function add_filter(where, values, column, items)
  if not items then return end
  if #items == 0 then where[#where + 1] = "FALSE"; return end
  local placeholders = {}
  for _, item in ipairs(items) do
    values[#values + 1] = item
    placeholders[#placeholders + 1] = "$" .. #values
  end
  where[#where + 1] = column .. " IN (" .. table.concat(placeholders, ",") .. ")"
end

local function add_subject_filter(where, values, subjects)
  if not subjects then return end
  local clauses = {}
  if #subjects.dids > 0 then
    local placeholders = {}
    for _, did in ipairs(subjects.dids) do
      values[#values + 1] = did
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local did_values = " IN (" .. table.concat(placeholders, ",") .. ")"
    local subject = "award.record::jsonb->'subject'"
    clauses[#clauses + 1] = "(jsonb_typeof(" .. subject .. ") = 'string' AND " ..
      "award.record::jsonb->>'subject'" .. did_values .. ")"
    clauses[#clauses + 1] = "(jsonb_typeof(" .. subject .. ") = 'object' AND " ..
      subject .. "->>'$type' = 'app.certified.defs#did' AND " ..
      "jsonb_typeof(" .. subject .. "->'did') = 'string' AND " ..
      subject .. "->>'did'" .. did_values .. ")"
  end
  if #subjects.uris > 0 then
    local placeholders = {}
    for _, uri in ipairs(subjects.uris) do
      values[#values + 1] = uri
      placeholders[#placeholders + 1] = "$" .. #values
    end
    clauses[#clauses + 1] = "(jsonb_typeof(award.record::jsonb->'subject') = 'object' AND " ..
      "award.record::jsonb->'subject'->>'uri' IN (" .. table.concat(placeholders, ",") .. "))"
  end
  if #clauses == 0 then where[#where + 1] = "FALSE"
  else where[#where + 1] = "(" .. table.concat(clauses, " OR ") .. ")" end
end

local function badge_award_view(row)
  local view = record_view(row)
  view.indexedAt = row.indexed_at or NULL
  view.author = { did = view.did }
  if row.badge_uri ~= nil then
    view.badge = {
      uri = row.badge_uri,
      cid = row.badge_cid,
      indexedAt = row.badge_indexed_at or NULL,
      did = row.badge_did,
      record = json.decode(row.badge_record),
    }
  else
    view.badge = NULL
  end
  if row.recipient_response_uri ~= nil then
    local recipient_response = {
      uri = row.recipient_response_uri,
      cid = row.recipient_response_cid,
      indexedAt = row.recipient_response_indexed_at or NULL,
      did = row.recipient_response_did,
      record = json.decode(row.recipient_response_record),
    }
    view.responseStatus = recipient_response.record.response
    view.recipientResponse = recipient_response
  else
    view.responseStatus = "unanswered"
    view.recipientResponse = NULL
  end
  return view
end

-- Joins each award (as `award`) to the current indexed version of its badge definition as `badge`,
-- by AT-URI: editing a definition must not drop its earlier awards (TECH-1066).
local function badge_definition_join()
  return "LEFT JOIN " .. visible_records("badge") .. " ON badge.collection = " .. collection_literal(DEFINITION) .. " " ..
    "AND badge.uri = award.record::jsonb->'badge'->>'uri'"
end

-- Joins the page's awards to their badge definition and recipient response.
local function badge_award_page_joins()
  return badge_definition_join() .. " " .. badge_award_recipient_response_join()
end

-- The response columns of a page whose awards (as `award`) carry their badge
-- and response joins; `keys` names the relation holding the page's sort_at.
local function badge_award_columns(keys)
  return "SELECT award.uri, award.did, award.cid, award.indexed_at::text AS indexed_at, " ..
    "award.raw_record AS record, to_char(" .. keys .. ".sort_at AT TIME ZONE 'UTC', " ..
    "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp, " ..
    "badge.uri AS badge_uri, badge.cid AS badge_cid, badge.indexed_at::text AS badge_indexed_at, " ..
    "badge.did AS badge_did, badge.record::text AS badge_record, " ..
    "recipient_response.uri AS recipient_response_uri, recipient_response.cid AS recipient_response_cid, " ..
    "recipient_response.indexed_at::text AS recipient_response_indexed_at, " ..
    "recipient_response.did AS recipient_response_did, recipient_response.record::text AS recipient_response_record"
end

-- Awards filtered only by columns with statistics (see sort_index_filters):
-- order and cut the stored awards by the indexed sort key, so the page reads
-- about limit + 1 awards, and join the badge and response to the page only.
-- The cursor applies to the page only, so a total counts every match.
local function indexed_award_page_sql(where, values, limit, cursor, direction, include_total)
  local matches = visible_records("award") .. " WHERE " .. table.concat(where, " AND ")
  local sort, key = record_sort_key("award"), record_sort_uri("award")
  local page_filter = ""
  if cursor then
    values[#values + 1], values[#values + 2] = cursor.t, cursor.u
    local operator = direction == "asc" and ">" or "<"
    page_filter = " AND (" .. sort .. ", " .. key .. ") " .. operator .. " (($" .. (#values - 1) ..
      ")::timestamptz, $" .. #values .. ")"
  end
  local ordering = direction == "asc" and "ASC" or "DESC"
  local page = "(SELECT award.uri, award.did, award.cid, award.indexed_at, award.record AS raw_record, " ..
    "award.record, " .. sort .. " AS sort_at FROM " .. matches .. page_filter .. " ORDER BY " .. sort .. " " ..
    ordering .. ", " .. key .. " " .. ordering .. " " .. sort_index_limit(limit) .. ") AS award " .. badge_award_page_joins()
  local order = " ORDER BY award.sort_at " .. ordering .. ", award.uri " .. ordering
  if not include_total then return badge_award_columns("award") .. " FROM " .. page .. order end
  -- The left join keeps the count on an empty page.
  return "WITH total AS (SELECT COUNT(*) AS total_count FROM " .. matches .. ") " .. badge_award_columns("award") ..
    ", total.total_count FROM total LEFT JOIN (" .. page .. ") ON TRUE" .. order
end

-- Awards with any other filter: parse each matching award once for its sort
-- key and filters, so the filter's own index narrows them before the sort, and
-- join the badge and response to the page only. The cursor applies to the
-- page only, so a total counts every match.
local function parsed_award_page_sql(where, joins, joined_where, values, limit, cursor, direction, include_total)
  local page_filter = ""
  if cursor then
    values[#values + 1] = cursor.t
    local cursor_timestamp = "($" .. #values .. ")::timestamptz"
    values[#values + 1] = cursor.u
    local operator = direction == "asc" and ">" or "<"
    page_filter = " WHERE (sort_at, uri) " .. operator .. " (" .. cursor_timestamp .. ", $" .. #values .. ")"
  end
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local matches = parsed_records(visible_records("award"), table.concat(where, " AND "), "award") ..
    " CROSS JOIN LATERAL (SELECT " .. created_at_sort("award") .. " AS sort_at) sorted" ..
    (#joined_where > 0 and " " .. table.concat(joins, " ") .. " WHERE " .. table.concat(joined_where, " AND ") or "")
  local page_order = " ORDER BY sort_at " .. ordering .. ", uri " .. ordering .. " LIMIT $" .. #values
  -- `keys` names the page's (uri, sort_at) keys: `sorted` when counted, else the award.
  local keys = include_total and "sorted" or "award"
  local order = " ORDER BY " .. keys .. ".sort_at " .. ordering .. ", " .. keys .. ".uri " .. ordering
  if include_total then
    -- Share only keys between count and page, fetching awards after LIMIT.
    -- Bound each URI lookup even when a generic plan overestimates the page.
    -- The left join keeps the count on an empty page.
    return "WITH matching AS (SELECT award.uri, sorted.sort_at FROM " .. matches .. "), " ..
      "total AS (SELECT COUNT(*) AS total_count FROM matching), " ..
      "page AS (SELECT * FROM matching" .. page_filter .. page_order .. ") " ..
      badge_award_columns(keys) .. ", total.total_count FROM total LEFT JOIN (page AS sorted CROSS JOIN LATERAL " ..
      "(SELECT uri, did, cid, indexed_at, record AS raw_record, record FROM " .. visible_records() ..
      " WHERE uri = sorted.uri LIMIT 1) AS award " .. badge_award_page_joins() .. ") ON TRUE" .. order
  end
  -- A top-N sort keeps only the page's awards, so carry them along.
  return "WITH matching AS (SELECT award.*, sorted.sort_at FROM " .. matches .. ") " ..
    badge_award_columns(keys) .. " FROM (SELECT * FROM matching" .. page_filter .. page_order .. ") AS award " ..
    badge_award_page_joins() .. order
end

local function list_badge_awards(authors, badge_uris, badge_types, subjects, responses, limit, cursor, direction,
  include_total)
  local where, values = { "award.collection = " .. collection_literal(AWARD) }, {}
  local uris = record_uri_values(params, AWARD)
  if uris then add_in(where, values, "award.uri", uris) end
  add_filter(where, values, "award.did", authors)
  if badge_uris then
    local uri_expression = "award.record::jsonb->'badge'->>'uri'"
    add_filter(where, values, uri_expression, badge_uris)
  end
  add_subject_filter(where, values, subjects)
  -- Filters on the badge or response add only the join they read.
  local joins, joined_where = {}, {}
  if badge_types then
    joins[#joins + 1] = badge_definition_join()
    add_filter(joined_where, values, "badge.record::jsonb->>'badgeType'", badge_types)
  end
  if responses then
    joins[#joins + 1] = badge_award_recipient_response_join()
    if #responses == 0 then joined_where[#joined_where + 1] = "FALSE"
    else
      local placeholders = {}
      for _, status in ipairs(responses) do
        values[#values + 1] = status
        placeholders[#placeholders + 1] = "$" .. #values
      end
      joined_where[#joined_where + 1] = "COALESCE(recipient_response.record::jsonb->>'response', 'unanswered') IN (" ..
        table.concat(placeholders, ",") .. ")"
    end
  end
  local sql
  if #joined_where == 0 and sort_index_filters(where) then
    sql = indexed_award_page_sql(where, values, limit, cursor, direction, include_total)
  else
    sql = parsed_award_page_sql(where, joins, joined_where, values, limit, cursor, direction, include_total)
  end
  local rows = query(sql, values)
  local total_count
  if include_total then
    rows, total_count = counted_page_rows(rows, "BadgeAwardQueryFailed: badge award count unavailable")
  end
  local more = #rows > limit
  if more then rows[#rows] = nil end
  local views, author_views = {}, {}
  for _, row in ipairs(rows) do
    local view = badge_award_view(row)
    views[#views + 1] = view
    author_views[#author_views + 1] = view.author
  end
  hydrate_actor_views(author_views, query)
  for _, author in ipairs(author_views) do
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
    next_cursor = cursor_encode({ v = 1, d = direction, t = last.sort_timestamp, u = last.uri })
  end
  return views, next_cursor, total_count
end

local function handle_list_badge_awards()
  keys_only(params, {
    uris = true,
    authors = true, badgeUris = true, badgeTypes = true, subjects = true, responses = true,
    sortDirection = true, limit = true, cursor = true, includeTotal = true,
  })
  local authors = badge_award_filter_values("authors", valid_did, "valid DIDs")
  local badge_uris = badge_award_filter_values("badgeUris", valid_badge_definition_uri, "badge-definition AT-URIs")
  local badge_types = badge_award_filter_values("badgeTypes", nil, nil, 100)
  local subjects = subject_values()
  local responses = badge_award_filter_values("responses", function(value) return RESPONSE_STATUSES[value] == true end,
    "accepted, rejected, or unanswered statuses")
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_badge_award_uri)
  local include_total = parse_include_total(params)
  local views, next_cursor, total_count = list_badge_awards(authors, badge_uris, badge_types, subjects, responses,
    limit, cursor, direction, include_total)
  local response = { badgeAwards = toarray(views) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end

function handle()
  return handle_list_badge_awards()
end
