-- SQL table expression for every read of happyview_records.
--
-- The record validator (packages/record-validator) lists Lexicon-invalid
-- records in hc_validation.invalid_records. A record is hidden only when the
-- row has the same uri AND cid, so a newer unchecked version still shows.
-- Hidden records behave as if HappyView never indexed them: primary rows,
-- sidecars, joins, EXISTS checks and counts all go through this one
-- expression, so a valid parent is never hidden by an invalid neighbour.
--
-- HYPERCERTS_HIDE_INVALID_RECORDS=false (case-insensitive, trimmed) turns the
-- filter off; any other value, or none, leaves it on. Off returns today's SQL.
-- `alias` names the table in the caller's query; without it the expression is
-- aliased happyview_records so unqualified column references keep working.
local function visible_records(alias, joiner)
  local flag = type(env) == "table" and env.HYPERCERTS_HIDE_INVALID_RECORDS or nil
  local name = alias or "happyview_records"
  if type(flag) == "string" and flag:match("^%s*(.-)%s*$"):lower() == "false" then
    if alias then return "happyview_records" .. (joiner or " AS ") .. alias end
    return "happyview_records"
  end
  return "(SELECT r.* FROM happyview_records AS r WHERE NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)) AS " .. name
end

-- HappyView stores records as text, so every record::jsonb is a separate parse.
-- This wraps `source` rows matching `filters` in a subquery that parses each
-- record once: `record` is the jsonb document, `raw_record` the stored text for
-- responses (jsonb::text would reformat it). OFFSET 0 keeps PostgreSQL from
-- inlining the cast into every expression that reads `record`. Keep the filters
-- inside, on the stored row, so index conditions still apply; read sort keys,
-- ranks and later conditions from `alias.record`.
local function parsed_records(source, filters, alias)
  return "(SELECT uri, did, cid, collection, indexed_at, created_at, record AS raw_record, record::jsonb AS record FROM " ..
    source .. " WHERE " .. filters .. " OFFSET 0) AS " .. alias
end

-- A handler's fixed collection name as an SQL string literal. PostgreSQL can
-- only use a partial index (`WHERE collection = '...'`) when the query shows
-- the name: behind a bound parameter, a reused generic plan cannot prove the
-- index applies and silently skips it. Pass only constants from handler code,
-- never request input, which stays bound. The name may contain only NSID
-- characters, so it can never end the quoted literal.
local function collection_literal(collection)
  if type(collection) ~= "string" or not collection:match("^%a[%w%.%-]*$") then
    error("collection_literal: not a fixed collection name", 0)
  end
  return "'" .. collection .. "'"
end

local function invalid(message)
  error("InvalidRequest: " .. message, 0)
end

local function keys_only(values, allowed, unknown_message_prefix)
  for key in pairs(values) do
    if not allowed[key] then
      invalid(unknown_message_prefix and (unknown_message_prefix .. key) or "unknown query parameter")
    end
  end
end

local function scalar(params, key)
  local value = params[key]
  if value == nil then return nil end
  if type(value) ~= "string" and type(value) ~= "number" then
    invalid(key .. " must occur once")
  end
  return tostring(value)
end

-- Reads a repeated query parameter (?key=a&key=b) as a list of strings, or nil when absent.
-- A single value counts as a list of one. Rejects non-string entries, keyed or sparse
-- tables and more than 100 values. Item rules stay with the caller so each endpoint keeps
-- its own error messages; see unique_query_values.
local function query_string_values(params, key)
  local value = params[key]
  if value == nil then return nil end
  if type(value) == "string" then return { value } end
  if type(value) ~= "table" then
    invalid(key .. " must be a string or repeated string parameter")
  end
  local count = 0
  for index in pairs(value) do
    if type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
      invalid(key .. " must use repeated query values")
    end
    count = count + 1
  end
  if count ~= #value then invalid(key .. " must use repeated query values") end
  local values = {}
  for index = 1, count do
    if type(value[index]) ~= "string" then invalid(key .. " entries must be strings") end
    values[index] = value[index]
  end
  if #values > 100 then invalid(key .. " accepts at most 100 values") end
  return values
end

-- Runs check(item, index) on every value in order, then returns the distinct results in
-- first-seen order. check raises its own error for a bad item and may return a normalized
-- replacement; returning nothing keeps the item.
local function unique_query_values(values, check)
  local unique, seen = {}, {}
  for index, item in ipairs(values) do
    local value = check and check(item, index) or item
    if not seen[value] then
      seen[value] = true
      unique[#unique + 1] = value
    end
  end
  return unique
end

-- An optional true/false query flag: nil when omitted. HappyView can hand
-- boolean-typed query parameters to Lua as booleans rather than strings.
local function parse_optional_flag(values, key)
  local value = values[key]
  if value == nil then return nil end
  if type(value) == "boolean" then return value end
  value = scalar(values, key)
  if value == "true" then return true end
  if value == "false" then return false end
  invalid(key .. " must be true or false")
end

-- An optional true/false query flag where omitted means false.
local function parse_query_flag(values, key)
  return parse_optional_flag(values, key) == true
end

-- luacheck: push ignore 211
-- A handler may bundle this file for either helper alone.
local function parse_include_total(values)
  return parse_query_flag(values, "includeTotal")
end

-- A counted page carries its total on every row, and a single row with a NULL
-- uri when the page is empty. Returns the page rows and the total, failing with
-- message unless the total is an integer from 0 through 2^53 - 1, the largest
-- a JSON number holds exactly.
local function counted_page_rows(rows, message)
  local count = rows[1] and tonumber(rows[1].total_count)
  if not count or count < 0 or count > 9007199254740991 or count % 1 ~= 0 then error(message, 0) end
  if rows[1].uri == nil then return {}, count end
  return rows, count
end
-- luacheck: pop

local function valid_did(value)
  if type(value) ~= "string" or #value > 2048 then return false end
  local method, specific = value:match("^did:([a-z]+):(.+)$")
  if not method or not specific or specific:sub(-1) == ":" or specific:sub(-1) == "%"
    or value:find("[^%w%.:_%%%-]") then return false end
  return true
end

local function valid_record_key(value)
  return #value >= 1 and #value <= 512 and value ~= "." and value ~= ".."
    and not value:find("[^%w_~%.:%-]")
end

local function valid_record_uri(value)
  if type(value) ~= "string" or value:find("[?#]") then return false end
  local authority, collection, rkey = value:match("^at://([^/]+)/([^/]+)/([^/]+)$")
  if not authority or not valid_did(authority) or not valid_record_key(rkey) then return false end
  return true, collection, authority
end

-- luacheck: push ignore 211
-- For user-supplied filter values: bounds the size before parsing.
local function valid_bounded_record_uri(value)
  if type(value) ~= "string" or #value > 8192 then return false end
  return valid_record_uri(value)
end
-- luacheck: pop

-- Match the listed record itself, independently of any referenced records.
local function record_uri_values(params, collection)
  local supplied = query_string_values(params, "uris")
  if not supplied then return nil end
  return unique_query_values(supplied, function(uri)
    local valid, nsid = valid_bounded_record_uri(uri)
    if not valid or nsid ~= collection then
      invalid("each uris value must be a full " .. collection .. " AT-URI with a DID authority")
    end
  end)
end

-- Appends each item to binds and returns its "$n" placeholders, in order.
local function bind_values(binds, items)
  local placeholders = {}
  for _, item in ipairs(items) do
    binds[#binds + 1] = item
    placeholders[#placeholders + 1] = "$" .. #binds
  end
  return placeholders
end

-- Adds `column IN ($n, ...)` to where, binding items; an empty list matches nothing.
local function add_in(where, binds, column, items)
  if #items == 0 then
    where[#where + 1] = "FALSE"
    return
  end
  where[#where + 1] = column .. " IN (" .. table.concat(bind_values(binds, items), ", ") .. ")"
end

local BADGE_DEFINITION_COLLECTION = "app.certified.badge.definition"

local function valid_badge_definition_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == BADGE_DEFINITION_COLLECTION
end

local function valid_datetime(value)
  if type(value) ~= "string" then return false end
  local year, month, day, hour, minute, second, suffix = value:match(
    "^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):(%d%d)(.*)$")
  if not year then return false end
  year, month, day = tonumber(year), tonumber(month), tonumber(day)
  if year < 1 then return false end
  hour, minute, second = tonumber(hour), tonumber(minute), tonumber(second)
  if month < 1 or month > 12 or hour > 23 or minute > 59 or second > 59 then return false end
  local leap = year % 4 == 0 and (year % 100 ~= 0 or year % 400 == 0)
  local month_days = { 31, leap and 29 or 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 }
  if day < 1 or day > month_days[month] then return false end
  local fraction, zone = suffix:match("^(%.%d+)(Z)$")
  if not fraction then fraction, zone = suffix:match("^(%.%d+)([+-]%d%d:%d%d)$") end
  if not fraction then zone = suffix:match("^(Z)$") end
  if not zone then zone = suffix:match("^([+-]%d%d:%d%d)$") end
  if not zone or zone == "-00:00" then return false end
  if zone ~= "Z" then
    local zh, zm = zone:match("^[+-](%d%d):(%d%d)$")
    if not zh or tonumber(zh) > 23 or tonumber(zm) > 59 then return false end
  end
  return true
end

local function parse_list_limit(params)
  local limit_value = scalar(params, "limit")
  if limit_value and not limit_value:match("^%d+$") then invalid("limit must be an integer from 1 through 100") end
  local limit = limit_value and tonumber(limit_value) or 25
  if not limit or limit % 1 ~= 0 or limit < 1 or limit > 100 then invalid("limit must be an integer from 1 through 100") end
  return limit
end

-- The hex prologue every list cursor shape shares: rejects empty, over-long (8192),
-- odd-length and non-lowercase-hex tokens with "cursor is malformed" and returns the
-- decoded JSON text. Shape and JSON checks stay with each cursor's own decoder.
local function decode_hex_cursor_token(token)
  if #token == 0 or #token > 8192 or #token % 2 ~= 0 or token:find("[^0-9a-f]") then
    invalid("cursor is malformed")
  end
  return (token:gsub("..", function(pair) return string.char(tonumber(pair, 16)) end))
end

-- Hex-encodes the JSON of a cursor table.
local function cursor_encode(value)
  local encoded = json.encode(value)
  return (encoded:gsub(".", function(char) return string.format("%02x", string.byte(char)) end))
end

-- luacheck: push ignore 211
-- Decodes a hex-encoded {v, d, t, u} list cursor. Rejects malformed tokens, other
-- sort directions and unknown keys; validate_value(value) -> boolean runs the
-- endpoint-specific check on t and u. Not for endpoints that skip the 8192-character
-- cap or accept extra keys.
local function decode_cursor(token, direction, validate_value)
  if token == nil then return nil end
  local decoded = decode_hex_cursor_token(token)
  local ok, value = pcall(json.decode, decoded)
  if not ok or type(value) ~= "table" or value.v ~= 1 or value.d ~= direction
    or type(value.t) ~= "string" or type(value.u) ~= "string" then
    invalid("cursor is malformed or belongs to another sortDirection")
  end
  for key in pairs(value) do
    if key ~= "v" and key ~= "d" and key ~= "t" and key ~= "u" then invalid("cursor is malformed") end
  end
  if not validate_value(value) then invalid("cursor is malformed") end
  return value
end

-- decode_cursor for the common case: t is a datetime and u a record URI.
-- record_uri is the collection NSID u must belong to, or a predicate(uri) -> boolean
-- for endpoints with stricter URI rules. valid_t(t) defaults to valid_datetime.
local function decode_record_cursor(token, direction, record_uri, valid_t)
  valid_t = valid_t or valid_datetime
  return decode_cursor(token, direction, function(value)
    if not valid_t(value.t) then return false end
    if type(record_uri) == "function" then return record_uri(value.u) end
    local valid, collection = valid_record_uri(value.u)
    return valid and collection == record_uri
  end)
end

-- The next-page cursor after `row`. Pages ranked by relevance (see
-- rankedKeyset.lua) use version 2, which also carries the row's rank.
local function keyset_cursor_encode(direction, row, ranked, signature)
  if not ranked then
    return cursor_encode({ v = 1, d = direction, t = row.sort_timestamp, u = row.uri, f = signature })
  end
  return cursor_encode({
    v = 2, s = "relevance", d = direction, r = tonumber(row.search_rank), t = row.sort_timestamp, u = row.uri,
  })
end

-- The keyset condition that continues a page after cursor {t, u}: later rows for
-- asc, earlier ones for desc, comparing the query's sort_at and uri columns.
-- Binds t and u to values; nil without a cursor.
local function keyset_after_sql(values, cursor, direction)
  if not cursor then return nil end
  values[#values + 1] = cursor.t
  local timestamp = "$" .. #values .. "::timestamptz"
  values[#values + 1] = cursor.u
  local uri = "$" .. #values
  local operator = direction == "asc" and ">" or "<"
  return "(sort_at, uri) " .. operator .. " (" .. timestamp .. ", " .. uri .. ")"
end

-- keyset_cursor_encode for the last row of a plain page. Fails as
-- "<failure>: next-page cursor fields unavailable" when the row lacks its
-- sort_timestamp or uri.
local function next_page_cursor(direction, last, failure)
  if not last or type(last.sort_timestamp) ~= "string" or type(last.uri) ~= "string" then
    error(failure .. ": next-page cursor fields unavailable", 0)
  end
  return keyset_cursor_encode(direction, last)
end

-- decode_record_cursor, or for ranked pages a version 2 cursor with its rank.
-- A cursor from the other kind of page is rejected.
local function decode_keyset_cursor(token, direction, ranked, record_uri)
  if not ranked then return decode_record_cursor(token, direction, record_uri) end
  if token == nil then return nil end
  local ok, value = pcall(json.decode, decode_hex_cursor_token(token))
  if not ok or type(value) ~= "table" or value.v ~= 2 or value.s ~= "relevance" or value.d ~= direction
    or type(value.r) ~= "number" or value.r % 1 ~= 0 or value.r < 0 or value.r > 5
    or type(value.t) ~= "string" or type(value.u) ~= "string" then
    invalid("cursor is malformed or belongs to another sortBy or sortDirection")
  end
  local keys = { v = true, s = true, d = true, r = true, t = true, u = true }
  for key in pairs(value) do
    if not keys[key] then invalid("cursor is malformed") end
  end
  local valid_uri
  if type(record_uri) == "function" then
    valid_uri = record_uri(value.u)
  else
    local valid, collection = valid_record_uri(value.u)
    valid_uri = valid and collection == record_uri
  end
  if not valid_datetime(value.t) or not valid_uri then invalid("cursor is malformed") end
  return value
end
-- luacheck: pop

local function parse_sort_direction(params)
  local direction = scalar(params, "sortDirection") or "desc"
  if direction ~= "asc" and direction ~= "desc" then invalid("sortDirection must be 'asc' or 'desc'") end
  return direction
end

local CREATED_AT_SORT_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$"

local function fallback_timestamp(column, guarded)
  if not guarded then return column .. "::timestamptz" end
  return "CASE WHEN pg_input_is_valid(" .. column .. ", 'timestamptz') THEN " .. column .. "::timestamptz END"
end

-- Sort key for a happyview_records row: the record's own createdAt when it is a
-- valid timestamp, otherwise COALESCE(indexed_at, created_at). `alias` is the
-- table alias; nil selects unqualified columns. When `guarded_fallback` is true,
-- indexed_at and created_at are checked with pg_input_is_valid before casting
-- (matching hc_record_sort_at and workscopeTagList's historical fallback rule).
local function created_at_sort(alias, guarded_fallback)
  local prefix = alias and (alias .. ".") or ""
  local record, indexed_at, created_at = prefix .. "record", prefix .. "indexed_at", prefix .. "created_at"
  local created = record .. "::jsonb->>'createdAt'"
  return "CASE WHEN jsonb_typeof(" .. record .. "::jsonb->'createdAt') = 'string' AND " .. created ..
    " ~ '" .. CREATED_AT_SORT_PATTERN .. "' AND " .. created .. " !~ '-00:00$' AND pg_input_is_valid(" .. created ..
    ", 'timestamptz') THEN (" .. created .. ")::timestamptz ELSE COALESCE(" ..
    fallback_timestamp(indexed_at, guarded_fallback) .. ", " ..
    fallback_timestamp(created_at, guarded_fallback) .. ") END"
end

-- Filters with which a page may walk the sort index and stop after limit + 1
-- rows: the collection and an rkey. Any other filter keeps the parsed path,
-- where the filter's own index narrows the rows before they are sorted:
-- - a list of record URIs is at most a page of rows, which the primary key
--   finds directly; a page that walked the sort index testing them could read
--   the whole collection to find them;
-- - a JSON field, an EXISTS or a text search has a guessed selectivity, and a
--   page that walked the sort index testing it could read the whole
--   collection to find a rare match;
-- - an author DID can match most of a collection, and a generic plan, which
--   does not see the value, reads that author's rows by the author index and
--   sorts them, computing the indexed sort key for each one; the parsed path
--   does the same sort more cheaply.
-- The 20 collections covered by the partial index hc_record_sort
-- (record validator migration 013). Keep this set identical to that index's
-- WHERE collection IN (...) predicate so a new chronological list on an
-- unindexed collection stays on the parsed path until an index covers it.
local SORT_INDEX_COLLECTIONS = {
  ["app.certified.actor.organization"] = true,
  ["app.certified.actor.profile"] = true,
  ["app.certified.badge.award"] = true,
  ["app.certified.badge.definition"] = true,
  ["app.certified.badge.response"] = true,
  ["app.certified.link.evm"] = true,
  ["app.certified.location"] = true,
  ["org.hypercerts.claim.activity"] = true,
  ["org.hypercerts.claim.contribution"] = true,
  ["org.hypercerts.claim.contributorInformation"] = true,
  ["org.hypercerts.claim.rights"] = true,
  ["org.hypercerts.collection"] = true,
  ["org.hypercerts.context.acknowledgement"] = true,
  ["org.hypercerts.context.attachment"] = true,
  ["org.hypercerts.context.evaluation"] = true,
  ["org.hypercerts.context.measurement"] = true,
  ["org.hypercerts.entity.feature"] = true,
  ["org.hypercerts.funding.receipt"] = true,
  ["org.hypercerts.vocab.tag"] = true,
  ["org.hypercerts.workscope.tag"] = true,
}

local SORT_INDEX_FILTERS = {
  "^rkey = '[^']*'$",
  "^FALSE$",
}

-- condition without its table alias ("award.did IN ($1)" -> "did IN ($1)").
-- Returns (allowed, is_indexed_collection).
local function sort_index_filter(condition)
  local column_condition = condition:gsub("^[%w_]+%.", "", 1)
  local collection = column_condition:match("^collection = '([^']*)'$")
  if collection ~= nil then return SORT_INDEX_COLLECTIONS[collection] == true, true end
  for _, pattern in ipairs(SORT_INDEX_FILTERS) do
    if column_condition:match(pattern) then return true, false end
  end
  return false, false
end

local function sort_index_filters(where)
  local has_collection = false
  for _, condition in ipairs(where) do
    local allowed, is_collection = sort_index_filter(condition)
    if not allowed then return false end
    if is_collection then has_collection = true end
  end
  return has_collection
end

-- LIMIT for a page that walks the sort index: limit + 1 (one row of lookahead)
-- written into the SQL rather than bound. A generic plan cannot see a bound
-- LIMIT and assumes a tenth of the rows, which can make a sort of the whole
-- collection look cheaper than the index. limit is a validated integer, 1 to 100.
local function sort_index_limit(limit)
  return "LIMIT " .. string.format("%d", limit + 1)
end

-- The sort key read from the stored row (record is text), as the SQL function
-- hc_record_sort_at (record validator migration 012). This is exactly the
-- expression the hc_record_sort index (migration 013) is built on, so a page
-- that orders the stored rows by it reads the index instead of sorting the
-- collection. It returns the same value as created_at_sort, which is cheaper
-- per row where the index cannot serve the order. `alias` is the table alias;
-- nil selects unqualified columns.
local function record_sort_key(alias)
  local prefix = alias and (alias .. ".") or ""
  return "hc_record_sort_at(" .. prefix .. "record, " .. prefix .. "indexed_at, " .. prefix .. "created_at)"
end

-- The tie-breaker as the index stores it: the URI as an expression, so pages
-- order and continue by the index while lookups by URI (uri = ..., uri IN ...)
-- do not match it and keep the primary key. Same text, same order as uri.
local function record_sort_uri(alias)
  return "(" .. (alias and (alias .. ".") or "") .. "uri || '')"
end

local NULL = json.decode("null")

local function record_view(row)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and NULL or row.indexed_at,
    did = row.did,
    record = json.decode(row.record),
  }
end

-- luacheck: push ignore 211
-- Like record_view, but a row without indexed_at has no indexedAt key instead of JSON null.
-- Pass it to hydrate_actor_views for sidecars that preserve the omission.
local function record_view_omitting_indexed_at(row)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at,
    did = row.did,
    record = json.decode(row.record),
  }
end
-- luacheck: pop

local PROFILE = "app.certified.actor.profile"
local ORGANIZATION = "app.certified.actor.organization"

-- view(row) builds each profile/organization sidecar; it defaults to record_view.
local function hydrate_actor_views(actors, run_query, view)
  view = view or record_view
  if #actors == 0 then return end
  local dids, seen = {}, {}
  for _, actor in ipairs(actors) do
    if not seen[actor.did] then
      seen[actor.did] = true
      dids[#dids + 1] = actor.did
    end
  end
  local profiles, organizations = {}, {}
  local function load(collection, target)
    local params, marks = {}, {}
    for _, did in ipairs(dids) do
      params[#params + 1] = did
      marks[#marks + 1] = "$" .. #params
    end
    local rows = run_query("SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(marks, ",") .. ")", params)
    for _, row in ipairs(rows) do target[row.did] = row end
  end
  load(PROFILE, profiles)
  load(ORGANIZATION, organizations)
  for _, actor in ipairs(actors) do
    actor.profile = profiles[actor.did] and view(profiles[actor.did]) or NULL
    actor.organization = organizations[actor.did] and view(organizations[actor.did]) or NULL
  end
end

-- An atproto NSID: at least three dot-separated segments, at most 317 characters.
local function valid_nsid(value)
  if type(value) ~= "string" or #value > 317 then return false end
  local segments = {}
  for segment in value:gmatch("[^%.]+") do segments[#segments + 1] = segment end
  if #segments < 3 or table.concat(segments, ".") ~= value then return false end
  for index = 1, #segments - 1 do
    local segment = segments[index]
    if #segment > 63 or segment:find("[^A-Za-z0-9%-]") then return false end
    local first, last = segment:sub(1, 1), segment:sub(-1)
    if not first:match(index == 1 and "^[A-Za-z]$" or "^[A-Za-z0-9]$")
      or not last:match("^[A-Za-z0-9]$") then return false end
  end
  local name = segments[#segments]
  return #name <= 63 and name:match("^[A-Za-z][A-Za-z0-9]*$") ~= nil
end

local BADGE_AWARD_RESPONSE = "app.certified.badge.response"

-- The DID an award was given to: a DID subject (plain or typed), or the
-- authority of a record subject. Reads the award as `award`.
local function badge_award_recipient_did()
  local subject = "award.record::jsonb->'subject'"
  return "CASE WHEN jsonb_typeof(" .. subject .. ") = 'string' THEN award.record::jsonb->>'subject' " ..
    "WHEN jsonb_typeof(" .. subject .. ") = 'object' AND " .. subject .. "->>'$type' = 'app.certified.defs#did' " ..
    "AND jsonb_typeof(" .. subject .. "->'did') = 'string' THEN " .. subject .. "->>'did' " ..
    "ELSE split_part(" .. subject .. "->>'uri', '/', 3) END"
end

-- Joins the recipient's latest accepted or rejected response to this exact
-- award version as `recipient_response`, or NULL when they have not answered.
-- The award URI condition stays on the stored row for hc_response_award_uri;
-- the other conditions read the response parsed once.
local function badge_award_recipient_response_join()
  local responses = parsed_records(visible_records("response"),
    "response.collection = " .. collection_literal(BADGE_AWARD_RESPONSE) .. " " ..
    "AND response.did = " .. badge_award_recipient_did() .. " " ..
    "AND response.record::jsonb->'badgeAward'->>'uri' = award.uri", "response")
  return "LEFT JOIN LATERAL (SELECT response.uri, response.cid, response.indexed_at, response.did, " ..
    "response.raw_record AS record FROM " .. responses .. " " ..
    "WHERE response.record->'badgeAward'->>'cid' = award.cid " ..
    "AND response.record->>'response' IN ('accepted', 'rejected') " ..
    "ORDER BY response.indexed_at DESC NULLS LAST, response.uri DESC LIMIT 1) AS recipient_response ON TRUE"
end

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
