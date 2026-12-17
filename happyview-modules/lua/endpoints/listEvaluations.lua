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

local function valid_did(value)
  if type(value) ~= "string" or #value > 2048 then return false end
  local method, specific = value:match("^did:([a-z]+):(.+)$")
  if not method or not specific or specific:sub(-1) == ":" or specific:sub(-1) == "%"
    or value:find("[^%w%.:_%%%-]") then return false end
  return true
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

local EVALUATION = "org.hypercerts.context.evaluation"
local EVALUATOR_HYDRATION_LIMIT = 100
local EVALUATOR_ARRAY_LIMIT = 1000
local EVALUATION_NULL = json.decode("null")

local function evaluation_query(sql, values)
  if db.backend() ~= "postgres" then
    error("EvaluationQueryFailed: evaluation API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("EvaluationQueryFailed: evaluation lookup failed", 0)
  end
  return result
end

local function evaluation_evaluator_array(value)
  if type(value) ~= "table" then return nil end
  local count = 0
  for key in pairs(value) do
    if type(key) ~= "number" or key < 1 or key % 1 ~= 0 then return nil end
    count = count + 1
  end
  if count ~= #value then return nil end
  return value
end

local function evaluation_view(row, skip_invalid)
  local view = record_view(row)
  if type(view.record) ~= "table" then
    if skip_invalid then return nil end
    error("EvaluationQueryFailed: indexed evaluation has no evaluator array", 0)
  end
  local evaluators = evaluation_evaluator_array(view.record.evaluators)
  if evaluators and #evaluators > EVALUATOR_ARRAY_LIMIT then
    if skip_invalid then return nil end
    error("EvaluationQueryFailed: indexed evaluation exceeds the evaluator limit", 0)
  end
  view.author = { did = row.did }
  return view
end

local function hydrate_evaluation_views(views)
  local actors = {}
  local evaluator_projections = {}
  local evaluator_actors = {}

  for view_index, view in ipairs(views) do
    actors[#actors + 1] = view.author
    local projections, hydrated_actors = {}, {}
    local sources = evaluation_evaluator_array(view.record.evaluators) or {}
    for _, source in ipairs(sources) do
      if type(source) == "table" and valid_did(source.did) then
        local projection_position = #projections + 1
        local evaluator = { did = source.did }
        -- Only the first 100 response entries are looked up; later ones carry just the DID.
        if projection_position <= EVALUATOR_HYDRATION_LIMIT then
          local actor = { did = source.did }
          actors[#actors + 1] = actor
          hydrated_actors[projection_position] = actor
        end
        projections[projection_position] = evaluator
      end
    end
    evaluator_projections[view_index] = projections
    evaluator_actors[view_index] = hydrated_actors
  end

  hydrate_actor_views(actors, evaluation_query)

  for view_index, view in ipairs(views) do
    local projections = evaluator_projections[view_index]
    for position, actor in pairs(evaluator_actors[view_index]) do
      if actor.profile ~= EVALUATION_NULL then projections[position].profile = actor.profile end
      if actor.organization ~= EVALUATION_NULL then projections[position].organization = actor.organization end
    end
    view.evaluators = toarray(projections)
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

-- jsonb_build_object calls nesting `value` under the fixed keys in `path`:
-- { "a", "b" } gives jsonb_build_object('a', jsonb_build_object('b', value)).
-- Keys come from handler code, never request input; each must be a plain name.
local function jsonb_object_at(path, value)
  local object = value
  for index = #path, 1, -1 do
    local key = path[index]
    if type(key) ~= "string" or not key:match("^%a%w*$") then
      error("jsonb_object_at: not a fixed key", 0)
    end
    object = "jsonb_build_object('" .. key .. "', " .. object .. ")"
  end
  return object
end

-- "FROM unnest(ARRAY[$n::text, ...]) AS wanted(value)", binding each item.
-- An ARRAY constructor, unlike a function call, takes any number of values.
local function wanted_values_from(binds, items)
  local values = {}
  for _, placeholder in ipairs(bind_values(binds, items)) do values[#values + 1] = placeholder .. "::text" end
  return "FROM unnest(ARRAY[" .. table.concat(values, ", ") .. "]) AS wanted(value)"
end

-- Adds a match for "some element of the jsonb array `array` has one of `items`
-- (strings) at `path`" to where, binding each item: one containment
-- (`array @> '[{path: item}]'`) per item, any of which may hold. A partial
-- jsonb_path_ops GIN index on the array expression serves it. A value that is
-- not an array, or an element without a string at `path`, never matches, and a
-- record matching several items is still one row. An empty list matches nothing.
-- The containments are built once, in an uncommon shape for a reason: written
-- as `@> ANY (ARRAY(SELECT ...))`, `array` is parsed once per row and the
-- planner estimates any number of items like a few. Joined with OR, each
-- containment parses the record again, and 100 of them look like most of the
-- collection, so plans read the whole collection 100 times over.
local function add_array_contains_any(where, binds, array, path, items)
  if #items == 0 then
    where[#where + 1] = "FALSE"
    return
  end
  where[#where + 1] = array .. " @> ANY (ARRAY(SELECT jsonb_build_array(" ..
    jsonb_object_at(path, "wanted.value") .. ") " .. wanted_values_from(binds, items) .. "))"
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

-- An optional rank in front of a list's (timestamp, URI) keyset: rows order by
-- ranked.search_rank (highest first), then by the usual keyset. rank_sql is an
-- SQL expression over the list's row, or nil for the plain keyset.

-- Joins the rank as ranked.search_rank after the row and its sort timestamp.
local function ranked_join(rank_sql)
  if not rank_sql then return "" end
  return " CROSS JOIN LATERAL (SELECT " .. rank_sql .. " AS search_rank) AS ranked"
end

-- Selects the rank for the next-page cursor.
local function ranked_column(rank_sql)
  return rank_sql and ", ranked.search_rank AS search_rank" or ""
end

-- Puts the rank ahead of the keyset in ORDER BY.
local function ranked_order(rank_sql)
  return rank_sql and "ranked.search_rank DESC, " or ""
end

-- Continues after the cursor's rank: lower ranks, or the same rank past the
-- cursor's keyset. Without a ranked cursor the keyset condition is unchanged.
local function ranked_cursor_sql(values, cursor, keyset_sql)
  if cursor == nil or cursor.r == nil then return keyset_sql end
  values[#values + 1] = cursor.r
  local rank = "$" .. #values
  return "(ranked.search_rank < " .. rank .. " OR (ranked.search_rank = " .. rank .. " AND " .. keyset_sql .. "))"
end

-- Standard record lists use the same (timestamp, URI) keyset. The caller
-- supplies its filters, timestamp fallback and error-mapping query function.
-- page.rank_sql, for searches sorted by relevance, puts a rank ahead of the
-- keyset (see rankedKeyset.lua), on counted pages too.
-- page.record_name names the records in a count error ("record" by default).
local TIMESTAMP_FORMAT = "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'"

-- A chronological page without a rank: filter, order and cut the stored rows,
-- so the (collection, sort timestamp, URI) index serves the order and cursor
-- and the page reads about limit + 1 rows. The order is record_sort_key on the
-- stored row, the same value as created_at_sort; nothing else here parses the
-- record. A total
-- counts the same filters without the cursor, and the left join keeps it on an
-- empty page.
local function keyset_page_rows(page)
  -- Without an alias, filters name happyview_records, which visible_records() keeps.
  local alias = page.alias or "happyview_records"
  local source = visible_records(page.alias)
  local values = page.values
  local sort, uri, key = record_sort_key(page.alias), alias .. ".uri", record_sort_uri(page.alias)
  local where = table.concat(page.where, " AND ")
  local filters = { where }
  if page.cursor then
    values[#values + 1], values[#values + 2] = page.cursor.t, page.cursor.u
    local operator = page.direction == "asc" and ">" or "<"
    filters[#filters + 1] = "(" .. sort .. ", " .. key .. ") " .. operator .. " (($" .. (#values - 1) ..
      ")::timestamptz, $" .. #values .. ")"
  end
  local ordering = page.direction == "asc" and "ASC" or "DESC"
  local rows_sql = "SELECT " .. uri .. ", " .. alias .. ".did, " .. alias .. ".cid, " .. alias ..
    ".indexed_at::text AS indexed_at, " .. alias .. ".record, " .. sort .. " AS sort_at FROM " ..
    source .. " WHERE " .. table.concat(filters, " AND ") ..
    " ORDER BY " .. sort .. " " .. ordering .. ", " .. key .. " " .. ordering .. " " .. sort_index_limit(page.limit)
  local columns = "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, " ..
    "to_char(page.sort_at AT TIME ZONE 'UTC', " .. TIMESTAMP_FORMAT .. ") AS sort_timestamp"
  local order = " ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  if not page.include_total then
    return page.query(columns .. " FROM (" .. rows_sql .. ") AS page" .. order, values)
  end
  -- count_if reads the parsed record; parse only when a list asks for it.
  local count = page.count_if
    and "SELECT COUNT(*) FILTER (WHERE " .. page.count_if .. ") AS total_count FROM " ..
      parsed_records(source, where, alias)
    or "SELECT COUNT(*) AS total_count FROM " .. source .. " WHERE " .. where
  local sql = "WITH total AS (" .. count .. ") " .. columns .. ", total.total_count FROM total LEFT JOIN (" ..
    rows_sql .. ") AS page ON TRUE" .. order
  return counted_page_rows(page.query(sql, values), page.failure .. ": " .. (page.record_name or "record") ..
    " count unavailable")
end

local function record_page_rows(page)
  local rank = page.rank_sql
  local standard_sort = page.sort_key == created_at_sort(page.alias)
    or page.sort_key == created_at_sort(page.alias, true)
  -- The index serves only the standard order, and only filters it can trust.
  if not rank and standard_sort and sort_index_filters(page.where) then
    return keyset_page_rows(page)
  end
  local alias = page.alias or "candidate"
  -- Filters read the stored row; the sort key and rank read the parsed record.
  local candidates = parsed_records(visible_records(page.alias), table.concat(page.where, " AND "), alias)
  local values = page.values
  local uri = page.include_total and "uri" or alias .. ".uri"
  local cursor_sql
  if page.cursor then
    local timestamp, key = #values + 1, #values + 2
    values[timestamp], values[key] = page.cursor.t, page.cursor.u
    local operator = page.direction == "asc" and ">" or "<"
    cursor_sql = ranked_cursor_sql(values, page.cursor,
      "(sorted.sort_at, " .. uri .. ") " .. operator .. " (($" .. timestamp .. ")::timestamptz, $" .. key .. ")")
  end
  values[#values + 1] = page.limit + 1
  local ordering = page.direction == "asc" and "ASC" or "DESC"
  local page_order = " ORDER BY " .. ranked_order(rank) .. "sorted.sort_at " .. ordering .. ", " .. uri .. " " ..
    ordering .. " LIMIT $" .. #values
  local timestamp = "to_char(sorted.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp"
  local sql
  if page.include_total then
    -- Share only keys between count and page, fetching records after LIMIT.
    -- Bound each URI lookup even when a generic plan overestimates the page.
    -- The left join preserves the count even past the last record.
    local eligibility = page.count_if and ", " .. page.count_if .. " AS eligible" or ""
    local count_filter = page.count_if and " FILTER (WHERE eligible)" or ""
    -- A ranked page keeps each match's rank, joined as ranked.search_rank again
    -- for the shared order and cursor conditions.
    local rank_column = rank and ", " .. rank .. " AS search_rank" or ""
    local page_rows = rank and "sorted.*" or "*"
    local page_rank = rank and ", sorted.search_rank" or ""
    sql = "WITH matching AS (SELECT uri, " .. page.sort_key .. " AS sort_at" .. rank_column .. eligibility ..
      " FROM " .. candidates .. "), " ..
      "total AS (SELECT COUNT(*)" .. count_filter .. " AS total_count FROM matching), " ..
      "page AS (SELECT " .. page_rows .. " FROM matching AS sorted" .. ranked_join(rank and "sorted.search_rank") ..
      (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order .. ") " ..
      "SELECT item.uri, item.did, item.cid, item.indexed_at::text AS indexed_at, item.record::text AS record, " ..
      timestamp .. page_rank .. ", total.total_count FROM total LEFT JOIN (page AS sorted " ..
      "CROSS JOIN LATERAL (SELECT uri, did, cid, indexed_at, record FROM " .. visible_records() ..
      " WHERE uri = sorted.uri LIMIT 1) AS item) ON TRUE " ..
      "ORDER BY " .. (rank and "sorted.search_rank DESC, " or "") .. "sorted.sort_at " .. ordering .. ", sorted.uri " ..
      ordering
  else
    -- A top-N sort keeps only the page's rows, so carry the stored text along.
    sql = "SELECT " .. uri .. ", " .. alias .. ".did, " .. alias .. ".cid, " .. alias .. ".indexed_at::text AS indexed_at, " ..
      alias .. ".raw_record AS record, " .. timestamp .. ranked_column(rank) .. " FROM " .. candidates ..
      " CROSS JOIN LATERAL (SELECT " .. page.sort_key .. " AS sort_at) AS sorted" ..
      ranked_join(rank) .. (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order
  end
  local rows = page.query(sql, values)
  if not page.include_total then return rows end
  return counted_page_rows(rows, page.failure .. ": " .. (page.record_name or "record") .. " count unavailable")
end

-- Only project and hydrate rows after removing the lookahead.
local function query_record_page(page)
  local rows, count = record_page_rows(page)
  local next_cursor
  if #rows > page.limit then
    rows[#rows] = nil
    local last = rows[#rows]
    next_cursor = keyset_cursor_encode(page.direction, last, page.rank_sql ~= nil, page.signature)
  end
  return rows, next_cursor, count
end

local function evaluation_filter_values(key, format)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if format == "did" and not valid_did(item) then
      invalid("each " .. key .. " value must be a valid DID; resolve handles to DIDs first")
    elseif format == "at-uri" then
      local valid, collection = valid_record_uri(item)
      if not valid or not valid_nsid(collection) then
        invalid("each " .. key .. " value must be a full AT-URI with a DID authority and valid collection NSID")
      end
    end
  end)
end

local function evaluation_list_filters(authors, evaluators, subjects)
  local where, values = { "evaluation.collection = " .. collection_literal(EVALUATION) }, {}
  local uris = record_uri_values(params, EVALUATION)
  if uris then add_in(where, values, "evaluation.uri", uris) end
  if authors then add_in(where, values, "evaluation.did", authors) end
  if evaluators then
    -- hc_evaluation_evaluators indexes this array expression; keep it identical.
    add_array_contains_any(where, values, "evaluation.record::jsonb->'evaluators'", { "did" }, evaluators)
  end
  -- hc_evaluation_subject_uri indexes this expression; keep it identical.
  if subjects then add_in(where, values, "evaluation.record::jsonb->'subject'->>'uri'", subjects) end
  return where, values
end

local function evaluation_list_scan_batch(rows, views, limit)
  local last_scanned, has_unscanned = nil, false
  for index = 1, math.min(#rows, limit) do
    local row = rows[index]
    last_scanned = row
    local view = evaluation_view(row, true)
    if view then views[#views + 1] = view end
    if #views == limit then
      has_unscanned = index < #rows
      break
    end
  end
  return last_scanned, #views == limit, has_unscanned
end

local function evaluation_list_query(authors, evaluators, subjects, limit, cursor, direction, include_total)
  local where, values = evaluation_list_filters(authors, evaluators, subjects)
  local views, next_cursor, total_count = {}, nil, nil
  -- Mirror evaluation_view's skip rules in the count only. Keep the scan
  -- and cursor positions identical whether or not a total was requested.
  local count_if = "jsonb_typeof(evaluation.record::jsonb) IN ('object', 'array') AND " ..
    "CASE WHEN jsonb_typeof(evaluation.record::jsonb->'evaluators') = 'array' THEN " ..
    "jsonb_array_length(evaluation.record::jsonb->'evaluators') <= " .. EVALUATOR_ARRAY_LIMIT .. " ELSE TRUE END"
  -- Bound work when many indexed rows are unrepresentable; the cursor lets callers continue.
  for batch = 1, 10 do
    local page_values = {}
    for i, value in ipairs(values) do page_values[i] = value end
    local rows, continuation, count = query_record_page({
      query = evaluation_query, failure = "EvaluationQueryFailed",
      alias = "evaluation", sort_key = created_at_sort("evaluation"), where = where, values = page_values,
      limit = limit, cursor = cursor, direction = direction, include_total = include_total and batch == 1,
      count_if = count_if,
    })
    if batch == 1 then total_count = count end
    local last_scanned, limit_reached, has_unscanned = evaluation_list_scan_batch(rows, views, limit)
    if not last_scanned then break end
    cursor = { t = last_scanned.sort_timestamp, u = last_scanned.uri }
    if limit_reached then
      if continuation or has_unscanned then
        next_cursor = cursor_encode({ v = 1, d = direction, t = cursor.t, u = cursor.u })
      end
      break
    end
    if not continuation then break end
    if batch == 10 then next_cursor = continuation end
  end
  hydrate_evaluation_views(views)
  return views, next_cursor, total_count
end

local function list_evaluations()
  keys_only(params, {
    uris = true,
    authors = true,
    evaluators = true,
    subjects = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })

  local authors = evaluation_filter_values("authors", "did")
  local evaluators = evaluation_filter_values("evaluators", "did")
  local subjects = evaluation_filter_values("subjects", "at-uri")
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local include_total = parse_include_total(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, EVALUATION)
  local evaluations, next_cursor, total_count = evaluation_list_query(
    authors, evaluators, subjects, limit, cursor, direction, include_total)

  local response = { evaluations = toarray(evaluations), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return list_evaluations()
end
