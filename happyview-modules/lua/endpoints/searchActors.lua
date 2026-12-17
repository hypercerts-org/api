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

local LOCATION = "app.certified.location"

-- Match only the URI: the indexed version may differ from the organization's pinned CID.
local function location_uri(organization)
  if organization == NULL then return nil end
  local reference = organization.record.location
  if type(reference) ~= "table" or type(reference.uri) ~= "string" then return nil end
  local valid, collection = valid_record_uri(reference.uri)
  if valid and collection == LOCATION then return reference.uri end
  return nil
end

local function hydrate_actor_locations(actors, run_query)
  local uris, seen = {}, {}
  for _, actor in ipairs(actors) do
    local uri = location_uri(actor.organization)
    if uri and not seen[uri] then
      seen[uri] = true
      uris[#uris + 1] = uri
    end
  end
  if #uris == 0 then return end

  local values, marks = {}, {}
  for _, uri in ipairs(uris) do
    values[#values + 1] = uri
    marks[#marks + 1] = "$" .. #values
  end
  local rows = run_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(LOCATION) .. " AND uri IN (" .. table.concat(marks, ", ") .. ")",
    values)
  local locations = {}
  for _, row in ipairs(rows) do locations[row.uri] = row end
  for _, actor in ipairs(actors) do
    local uri = location_uri(actor.organization)
    if uri and locations[uri] then actor.location = record_view(locations[uri]) end
  end
end

local function actor_query(sql, values)
  if db.backend() ~= "postgres" then error("ActorQueryFailed: actor API requires PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("ActorQueryFailed: indexed actor lookup failed", 0)
  end
  return result
end

-- run_query defaults to the actor API's own error mapping; the organization
-- endpoints pass theirs so their documented OrganizationQueryFailed is kept.
local function lookup_actors(dids, run_query)
  run_query = run_query or actor_query
  local actors = {}
  for index, did in ipairs(dids) do
    actors[index] = { did = did, location = NULL }
  end
  hydrate_actor_views(actors, run_query)
  hydrate_actor_locations(actors, run_query)
  return actors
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

-- The required search term of a search endpoint, trimmed, or nil when it is
-- blank: a blank term applies no text filter.
local function parse_search_term(values)
  local search = scalar(values, "search")
  if search == nil then invalid("search is required") end
  -- Trim in linear time: the pattern "^%s*(.-)%s*$" is quadratic on a long run
  -- of inner whitespace, inside one C call that no Lua hook can interrupt.
  local first = search:find("%S")
  if not first then return nil end
  return search:match("^.*%S", first)
end

-- sortBy for search endpoints: "createdAt" (default) or "relevance".
local function parse_search_sort(values)
  local value = scalar(values, "sortBy")
  if value == nil or value == "createdAt" then return "createdAt" end
  if value == "relevance" then return "relevance" end
  invalid("sortBy must be createdAt or relevance")
end

-- How well a record matches the search, from 5 (best) to 1, as Certified ranks
-- results: the name equals the term (5), starts with it (4), has a word that
-- starts with it (3), or contains it (2); otherwise the record matched on
-- another field, such as its description (1). `term` is the lowered search
-- term in SQL; `names` are SQL text expressions, and the best one counts.
local function search_rank_sql(term, names)
  local cases = {}
  for _, name in ipairs(names) do
    local value = "lower(COALESCE(" .. name .. ", ''))"
    -- Check the boundary before any occurrence, keeping punctuation inside
    -- the term literal: "team/green.org" qualifies, "green-org" does not.
    local prefixes = {}
    for _, boundary in ipairs({ " ", "-", "_", ".", "@", "/" }) do
      prefixes[#prefixes + 1] = "strpos(" .. value .. ", '" .. boundary .. "' || " .. term .. ") > 0"
    end
    cases[#cases + 1] = "CASE WHEN btrim(" .. value .. ") = " .. term .. " THEN 5 " ..
      "WHEN strpos(btrim(" .. value .. "), " .. term .. ") = 1 THEN 4 " ..
      "WHEN strpos(" .. value .. ", " .. term .. ") = 0 THEN 1 " ..
      "WHEN " .. table.concat(prefixes, " OR ") .. " THEN 3 ELSE 2 END"
  end
  if #cases == 1 then return cases[1] end
  return "GREATEST(" .. table.concat(cases, ", ") .. ")"
end

-- The rank expression for a search: nil for createdAt order, a constant when
-- there is no term (blank search), otherwise search_rank_sql over `names`.
local function search_rank_for(sort_by, values, search, names)
  if sort_by ~= "relevance" then return nil end
  if search == nil then return "0" end
  values[#values + 1] = search
  return search_rank_sql("lower($" .. #values .. ")", names)
end

-- Whether a trimmed search term can use a trigram index (record validator
-- migrations 003 and 006). Without a usable trigram, LIKE can scan the entire
-- GIN index. Be conservative: require three consecutive ASCII letters or digits.
local function text_search_indexed(search)
  return search:find("%w%w%w") ~= nil
end

-- The matchers below bind `search` once and return a function that builds the
-- case-insensitive substring condition for one record: matches(alias, fields),
-- where `fields` maps the record's jsonb expression to its searched text
-- expressions. A field without text does not match. Both match the same records.

-- An escaped, literal LIKE on `alias.record::jsonb`, the expression the trigram
-- indexes cover.
local function text_search_index_matcher(values, search)
  -- Escape the escape character itself as well as both LIKE wildcards.
  values[#values + 1] = "%" .. search:gsub("([!%%_])", "!%1") .. "%"
  local term = "lower($" .. #values .. ")"
  return function(alias, fields)
    local matches = {}
    for _, field in ipairs(fields(alias .. ".record::jsonb")) do
      matches[#matches + 1] = "lower(" .. field .. ") LIKE " .. term .. " ESCAPE '!'"
    end
    return "(" .. table.concat(matches, " OR ") .. ")"
  end
end

-- Parses the record once and uses strpos, for a record already in hand.
local function text_search_parsed_matcher(values, search)
  values[#values + 1] = search
  local term = "lower($" .. #values .. ")"
  return function(alias, fields)
    local matches = {}
    for _, field in ipairs(fields("parsed.doc")) do
      matches[#matches + 1] = "strpos(lower(" .. field .. "), " .. term .. ") > 0"
    end
    -- HappyView stores JSON as text. OFFSET 0 prevents PostgreSQL from inlining
    -- the cast into every field expression, so the search parses each candidate once.
    return "EXISTS (SELECT 1 FROM (SELECT " .. alias .. ".record::jsonb AS doc OFFSET 0) AS parsed WHERE " ..
      table.concat(matches, " OR ") .. ")"
  end
end

-- The index matcher for terms a trigram index can serve, otherwise the parsed one.
local function text_search_matcher(values, search)
  if text_search_indexed(search) then return text_search_index_matcher(values, search) end
  return text_search_parsed_matcher(values, search)
end

-- luacheck: push ignore 211
-- A handler may bundle this file for either helper alone.
-- The profile name searchActors matches, for text_search_matcher. Migration
-- 006's hc_profile_search_trgm indexes it as its first column.
local function profile_name_fields(record)
  return { record .. "->>'displayName'" }
end

-- The profile text searchProfiles and searchOrganizations match, for
-- text_search_matcher. Migration 006's hc_profile_search_trgm indexes it.
local function profile_search_fields(record)
  local fields = profile_name_fields(record)
  fields[#fields + 1] = record .. "->>'description'"
  return fields
end
-- luacheck: pop

-- The organization text searchOrganizations and searchActors match, for
-- text_search_matcher. Migration 006's hc_organization_search_trgm indexes it.
local function organization_search_fields(record)
  return { record .. "->>'legalName'" }
end

-- Searches accounts by name (TECH-908): a profile's displayName or an
-- organization's legalName. Each result is one account, so the keyset key is
-- the account DID rather than a record URI. See query-paths.md "Account search".

local function actor_dids(values)
  local supplied = query_string_values(values, "actors")
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if not valid_did(item) then invalid("each actors value must be a valid DID") end
  end)
end

local PROFILE_COLUMNS = { "parsed.record->>'displayName' AS name" }
local ORGANIZATION_COLUMNS = {
  "parsed.record->>'legalName' AS name", "parsed.record->>'visibility' AS visibility",
}

-- Visible self records in `collection` meeting `conditions` (on the stored
-- row), each parsed once: DID, URI, sort timestamp and `columns`, SQL over
-- `parsed.record`. Only these scalars leave the subquery.
local function account_records(collection, conditions, columns)
  local where = { "collection = " .. collection_literal(collection), "rkey = 'self'" }
  table.move(conditions, 1, #conditions, #where + 1, where)
  return "(SELECT parsed.did, parsed.uri, " .. created_at_sort("parsed") .. " AS sort_at, " ..
    table.concat(columns, ", ") .. " FROM " ..
    parsed_records(visible_records(), table.concat(where, " AND "), "parsed") .. ")"
end

-- An account one name matched still needs its other record. Looks it up by
-- DID, only when that record's own half did not match.
local function other_record(collection, columns, kind, found)
  return " LEFT JOIN LATERAL " .. account_records(collection, {
    "did = matched_" .. found .. ".did", "matched_" .. kind .. ".did IS NULL",
  }, columns) .. " AS other_" .. kind .. " ON TRUE"
end

-- One row per matching account: its DID as `uri` (the keyset key), the earlier of its two records'
-- createdAt, and with sortBy=relevance the rank of its better name. Each name
-- half uses its trigram index (migration 006); a full join merges them by DID.
-- Without a term both halves hold every record, so no lookups are needed.
local function matching_accounts(filters, values)
  local search = filters.search
  local profiles, organizations = {}, {}
  if filters.actors then
    add_in(profiles, values, "did", filters.actors)
    organizations[1] = profiles[1]
  end
  local lookups = ""
  if search then
    local matches = text_search_matcher(values, search)
    profiles[#profiles + 1] = matches("happyview_records", profile_name_fields)
    organizations[#organizations + 1] = matches("happyview_records", organization_search_fields)
    lookups = other_record(PROFILE, PROFILE_COLUMNS, "profile", "organization") ..
      other_record(ORGANIZATION, ORGANIZATION_COLUMNS, "organization", "profile")
  end
  local from = account_records(PROFILE, profiles, PROFILE_COLUMNS) .. " AS matched_profile FULL JOIN " ..
    account_records(ORGANIZATION, organizations, ORGANIZATION_COLUMNS) ..
    " AS matched_organization ON matched_organization.did = matched_profile.did" .. lookups
  local function column(kind, name)
    if not search then return "matched_" .. kind .. "." .. name end
    return "COALESCE(matched_" .. kind .. "." .. name .. ", other_" .. kind .. "." .. name .. ")"
  end
  local rank = search_rank_for(filters.sortBy, values, search, {
    column("profile", "name"), column("organization", "name"),
  })
  -- The account's organization record answers both account filters.
  local where = {}
  if filters.hasOrganizationRecord ~= nil then
    where[#where + 1] = column("organization", "uri") .. " IS " ..
      (filters.hasOrganizationRecord and "NOT NULL" or "NULL")
  end
  if filters.excludeUnlisted then
    where[#where + 1] = column("organization", "visibility") .. " IS DISTINCT FROM 'unlisted'"
  end
  return "SELECT COALESCE(matched_profile.did, matched_organization.did) AS uri, LEAST(" ..
    column("profile", "sort_at") .. ", " .. column("organization", "sort_at") .. ") AS sort_at" ..
    (rank and ", " .. rank .. " AS search_rank" or "") .. " FROM " .. from ..
    (#where > 0 and " WHERE " .. table.concat(where, " AND ") or "")
end

-- The page's rows, keyed by DID as `uri` for the shared cursor and count
-- helpers, with the total when requested.
local function actor_page_rows(filters, limit, cursor, direction, include_total)
  local values = {}
  local matching = matching_accounts(filters, values)
  local rank = filters.sortBy == "relevance" and "sorted.search_rank" or nil
  local cursor_sql = cursor and ranked_cursor_sql(values, cursor, keyset_after_sql(values, cursor, direction))
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local page = " FROM %s AS sorted" .. ranked_join(rank) .. (cursor_sql and " WHERE " .. cursor_sql or "") ..
    " ORDER BY " .. ranked_order(rank) .. "sorted.sort_at " .. ordering .. ", sorted.uri " .. ordering ..
    " LIMIT $" .. #values
  local columns = "sorted.uri, to_char(sorted.sort_at AT TIME ZONE 'UTC', " ..
    "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp"
  if not include_total then
    return actor_query("SELECT " .. columns .. ranked_column(rank) .. page:format("(" .. matching .. ")"), values)
  end
  -- The left join keeps the count on an empty page.
  local sql = "WITH matching AS (" .. matching .. "), total AS (SELECT COUNT(*) AS total_count FROM matching), " ..
    "page AS (SELECT sorted.*" .. page:format("matching") .. ") SELECT " .. columns ..
    (rank and ", sorted.search_rank" or "") .. ", total.total_count FROM total LEFT JOIN page AS sorted ON TRUE ORDER BY " ..
    (rank and "sorted.search_rank DESC, " or "") .. "sorted.sort_at " .. ordering .. ", sorted.uri " .. ordering
  return counted_page_rows(actor_query(sql, values), "ActorQueryFailed: account count unavailable")
end

function handle()
  keys_only(params, {
    search = true, actors = true, hasOrganizationRecord = true, excludeUnlisted = true,
    sortBy = true, sortDirection = true, limit = true, cursor = true, includeTotal = true,
  })
  local filters = {
    actors = actor_dids(params),
    search = parse_search_term(params),
    hasOrganizationRecord = parse_optional_flag(params, "hasOrganizationRecord"),
    excludeUnlisted = parse_query_flag(params, "excludeUnlisted"),
    sortBy = parse_search_sort(params),
  }
  local include_total = parse_include_total(params)
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local ranked = filters.sortBy == "relevance"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, ranked, valid_did)

  local rows, total_count = actor_page_rows(filters, limit, cursor, direction, include_total)
  local next_cursor
  if #rows > limit then
    rows[#rows] = nil
    next_cursor = keyset_cursor_encode(direction, rows[#rows], ranked)
  end
  local dids = {}
  for index, row in ipairs(rows) do dids[index] = row.uri end
  local response = { actors = toarray(lookup_actors(dids)), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
