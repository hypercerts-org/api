local AWARD = "app.certified.badge.award"
local DEFINITION = "app.certified.badge.definition"
local RESPONSE = "app.certified.badge.response"
local RESPONSE_STATUSES = { accepted = true, rejected = true, unanswered = true }
local MATCH_MODES = { exact = true, uri = true }

local function valid_badge_award_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == AWARD
end

local function valid_badge_definition_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == DEFINITION
end

local function query(sql, values)
  if db.backend() ~= "postgres" then
    error("BadgeAwardQueryFailed: badge award API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeAwardQueryFailed: badge award query failed", 0) end
  return result
end

local function array_values(key, validate, description, max_bytes)
  local value = params[key]
  if value == nil then return nil end
  local values = {}
  if type(value) == "string" then values[1] = value
  elseif type(value) == "table" then
    for i = 1, #value do
      if type(value[i]) ~= "string" then invalid(key .. " entries must be strings") end
      values[#values + 1] = value[i]
    end
  else invalid(key .. " must be a string or repeated string parameter") end
  if #values > 100 then invalid(key .. " accepts at most 100 values") end
  local unique, seen = {}, {}
  for _, item in ipairs(values) do
    if max_bytes and #item > max_bytes then
      invalid(key .. " entries must be at most " .. max_bytes .. " UTF-8 bytes")
    end
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
    if not seen[item] then seen[item] = true; unique[#unique + 1] = item end
  end
  return unique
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

local function decode_badge_award_cursor(token, direction)
  if not token then return nil end
  if #token % 2 ~= 0 or token:find("[^0-9a-f]") then invalid("cursor is malformed") end
  local decoded = token:gsub("..", function(pair) return string.char(tonumber(pair, 16)) end)
  local ok, value = pcall(json.decode, decoded)
  if not ok or type(value) ~= "table" or value.v ~= 1 or value.d ~= direction
    or type(value.t) ~= "string" or type(value.u) ~= "string" then
    invalid("cursor is malformed or belongs to another sortDirection")
  end
  for key in pairs(value) do
    if key ~= "v" and key ~= "d" and key ~= "t" and key ~= "u" then invalid("cursor is malformed") end
  end
  if not valid_datetime(value.t) or not valid_badge_award_uri(value.u) then invalid("cursor is malformed") end
  return value
end

local function recipient_did_expression()
  local subject = "award.record::jsonb->'subject'"
  return "CASE WHEN jsonb_typeof(" .. subject .. ") = 'string' THEN award.record::jsonb->>'subject' " ..
    "WHEN jsonb_typeof(" .. subject .. ") = 'object' AND " .. subject .. "->>'$type' = 'app.certified.defs#did' " ..
    "AND jsonb_typeof(" .. subject .. "->'did') = 'string' THEN " .. subject .. "->>'did' " ..
    "ELSE split_part(" .. subject .. "->>'uri', '/', 3) END"
end

-- The subject's answer is their latest matching response, by createdAt and then the greater record key,
-- whatever its value. Only accepted and rejected are answers; any other value is not consent and reads
-- as unanswered, so an unknown newer response never lets an older acceptance count.
local function response_status(value)
  if value == "accepted" or value == "rejected" then return value end
  return "unanswered"
end
-- The same classification in SQL, for the responses filter.
local RESPONSE_STATUS_SQL = "CASE recipient_response.record::jsonb->>'response' WHEN 'accepted' THEN 'accepted' " ..
  "WHEN 'rejected' THEN 'rejected' ELSE 'unanswered' END"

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
    view.responseStatus = response_status(recipient_response.record.response)
    view.recipientResponse = recipient_response
  else
    view.responseStatus = "unanswered"
    view.recipientResponse = NULL
  end
  return view
end

local function parse_boolean(key)
  local value = params[key]
  if value == nil then return false end
  if type(value) == "boolean" then return value end
  value = scalar(params, key)
  if value == "true" then return true end
  if value == "false" then return false end
  invalid(key .. " must be true or false")
end

-- How a strongRef is joined. "exact" (the default) needs the referenced version's CID. "uri" ignores the
-- CID: responseMatch=uri keeps a response after an edit to the award (e.g. validUntil), and
-- definitionMatch=uri joins the definition's latest indexed version after an edit to it (e.g. a rename).
local function parse_match(key)
  local value = scalar(params, key)
  if value == nil then return "exact" end
  if not MATCH_MODES[value] then invalid(key .. " must be exact or uri") end
  return value
end

local function list_badge_awards(filters, limit, cursor, direction, include_total)
  local where, values = { "award.collection = $1" }, { AWARD }
  add_filter(where, values, "award.did", filters.authors)
  if filters.badge_uris then
    local uri_expression = "award.record::jsonb->'badge'->>'uri'"
    add_filter(where, values, uri_expression, filters.badge_uris)
  end
  add_subject_filter(where, values, filters.subjects)
  if filters.badge_types then
    add_filter(where, values, "badge.record::jsonb->>'badgeType'", filters.badge_types)
  end
  if filters.issued_by_definition_author then
    -- The badge's definition lives in the award author's own repository. An exact prefix test, so a
    -- malformed badge.uri cannot pass and needs no indexed definition; not LIKE, as DIDs may contain _ and %.
    where[#where + 1] = "starts_with(award.record::jsonb->'badge'->>'uri', 'at://' || award.did || '/" ..
      DEFINITION .. "/')"
  end
  local responses = filters.responses
  if responses then
    if #responses == 0 then where[#where + 1] = "FALSE"
    else
      local placeholders = {}
      for _, status in ipairs(responses) do
        values[#values + 1] = status
        placeholders[#placeholders + 1] = "$" .. #values
      end
      where[#where + 1] = RESPONSE_STATUS_SQL .. " IN (" ..
        table.concat(placeholders, ",") .. ")"
    end
  end
  -- The cursor is kept out of `where` so that, when a total is requested, the
  -- count and the page share one `matched` set and differ only by cursor/limit.
  local cursor_timestamp, cursor_uri
  if cursor then
    values[#values + 1] = cursor.t
    cursor_timestamp = "($" .. #values .. ")::timestamptz"
    values[#values + 1] = cursor.u
    cursor_uri = "$" .. #values
  end
  local operator = direction == "asc" and ">" or "<"
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local response_version = ""
  if filters.response_match == "exact" then
    response_version = "AND response.record::jsonb->'badgeAward'->>'cid' = award.cid "
  end
  local definition_version = ""
  if filters.definition_match == "exact" then
    definition_version = "AND badge.cid = award.record::jsonb->'badge'->>'cid' "
  end
  local page_columns = "page.uri, page.did, page.cid, page.indexed_at, page.record, page.sort_timestamp, " ..
    "page.badge_uri, page.badge_cid, page.badge_indexed_at, page.badge_did, page.badge_record, " ..
    "page.recipient_response_uri, page.recipient_response_cid, page.recipient_response_indexed_at, " ..
    "page.recipient_response_did, page.recipient_response_record"
  local select_from = "SELECT award.uri, award.did, award.cid, award.indexed_at::text AS indexed_at, " ..
    "award.record::text AS record, to_char(sorted.sort_at AT TIME ZONE 'UTC', " ..
    "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp, " ..
    "badge.uri AS badge_uri, badge.cid AS badge_cid, badge.indexed_at::text AS badge_indexed_at, " ..
    "badge.did AS badge_did, badge.record::text AS badge_record, " ..
    "recipient_response.uri AS recipient_response_uri, recipient_response.cid AS recipient_response_cid, " ..
    "recipient_response.indexed_at::text AS recipient_response_indexed_at, " ..
    "recipient_response.did AS recipient_response_did, recipient_response.record::text AS recipient_response_record " ..
    "FROM happyview_records AS award CROSS JOIN LATERAL (SELECT " .. created_at_sort("award") .. " AS sort_at) sorted " ..
    "LEFT JOIN happyview_records AS badge ON badge.collection = '" .. DEFINITION .. "' " ..
    "AND badge.uri = award.record::jsonb->'badge'->>'uri' " .. definition_version ..
    "LEFT JOIN LATERAL (SELECT response.uri, response.cid, response.indexed_at, response.did, response.record " ..
    "FROM happyview_records AS response WHERE response.collection = '" .. RESPONSE .. "' " ..
    "AND response.did = " .. recipient_did_expression() .. " " ..
    "AND response.record::jsonb->'badgeAward'->>'uri' = award.uri " .. response_version ..
    "ORDER BY " .. created_at_sort("response") .. " DESC NULLS LAST, response.rkey COLLATE \"C\" DESC " ..
    "LIMIT 1) AS recipient_response ON TRUE " ..
    "WHERE " .. table.concat(where, " AND ")
  local sql
  if include_total then
    local page_filter = ""
    if cursor then
      page_filter = " WHERE (sort_at, uri) " .. operator .. " (" .. cursor_timestamp .. ", " .. cursor_uri .. ")"
    end
    -- sort_at stays inside the CTEs: HappyView cannot decode raw timestamptz output columns.
    local matched = select_from:gsub("^SELECT ", "SELECT sorted.sort_at, ", 1)
    sql = "WITH matched AS (" .. matched .. "), " ..
      "total AS (SELECT COUNT(*) AS total_count FROM matched), " ..
      "page AS (SELECT * FROM matched" .. page_filter .. " ORDER BY sort_at " .. ordering ..
      ", uri " .. ordering .. " LIMIT $" .. #values .. ") " ..
      "SELECT " .. page_columns .. ", total.total_count FROM total LEFT JOIN page ON TRUE " ..
      "ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  else
    local cursor_filter = ""
    if cursor then
      cursor_filter = " AND (sorted.sort_at, award.uri) " .. operator .. " (" .. cursor_timestamp .. ", " .. cursor_uri .. ")"
    end
    sql = select_from .. cursor_filter .. " ORDER BY sorted.sort_at " .. ordering ..
      ", award.uri " .. ordering .. " LIMIT $" .. #values
  end
  local rows = query(sql, values)
  local total_count
  if include_total then
    total_count = rows[1] and tonumber(rows[1].total_count)
    if not total_count or total_count < 0 or total_count % 1 ~= 0 then
      error("BadgeAwardQueryFailed: badge award count unavailable", 0)
    end
    -- `total LEFT JOIN page` yields one row with a NULL page when the page is empty.
    if rows[1].uri == nil then rows = {} end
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
    authors = true, badgeUris = true, badgeTypes = true, subjects = true, responses = true,
    issuedByDefinitionAuthor = true, responseMatch = true, definitionMatch = true,
    sortDirection = true, limit = true, cursor = true, includeTotal = true,
  })
  local filters = {}
  filters.authors = array_values("authors", valid_did, "valid DIDs")
  filters.badge_uris = array_values("badgeUris", valid_badge_definition_uri, "badge-definition AT-URIs")
  filters.badge_types = array_values("badgeTypes", nil, nil, 100)
  filters.subjects = subject_values()
  filters.responses = array_values("responses", function(value) return RESPONSE_STATUSES[value] == true end,
    "accepted, rejected, or unanswered statuses")
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_badge_award_cursor(scalar(params, "cursor"), direction)
  local include_total = parse_boolean("includeTotal")
  filters.issued_by_definition_author = parse_boolean("issuedByDefinitionAuthor")
  filters.response_match = parse_match("responseMatch")
  filters.definition_match = parse_match("definitionMatch")
  local views, next_cursor, total_count = list_badge_awards(filters, limit, cursor, direction, include_total)
  local response = { badgeAwards = toarray(views) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end

function handle()
  return handle_list_badge_awards()
end
