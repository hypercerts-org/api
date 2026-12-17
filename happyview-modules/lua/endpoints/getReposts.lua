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

local FEED_REACTIONS = {
  likes = {
    collection = "app.certified.feed.like",
    output = "likes",
    count = "likeCount",
    failure = "LikeQueryFailed",
  },
  reposts = {
    collection = "app.certified.feed.repost",
    output = "reposts",
    count = "repostCount",
    failure = "RepostQueryFailed",
  },
}

local function feed_reaction_query(reaction, sql, values)
  if db.backend() ~= "postgres" then error(reaction.failure .. ": reaction queries require PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error(reaction.failure .. ": indexed reaction query failed", 0) end
  return result
end

local function feed_reaction_query_page(reaction, mode, identity, limit, cursor, direction, include_total)
  local filters, values = { "collection = " .. collection_literal(reaction.collection) }, { identity }
  if mode == "subject" then
    -- Subject identity is the AT-URI only; a newer CID must not split one reaction relationship.
    -- hc_like_subject_uri and hc_repost_subject_uri index this expression per collection.
    filters[#filters + 1] = "record::jsonb->'subject'->>'uri' = $1"
  else
    filters[#filters + 1] = "did = $1"
  end

  local after = keyset_after_sql(values, cursor, direction)
  local cursor_filter = after and " WHERE " .. after or ""

  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local subject_uri = "record::jsonb->'subject'->>'uri'"
  -- Select the earliest representative before applying the caller's independent page direction.
  local sql = "WITH ranked_reactions AS (SELECT uri, did, cid, indexed_at::text AS indexed_at, raw_record AS record, sorted.sort_at, ROW_NUMBER() OVER (PARTITION BY did, " .. subject_uri .. " ORDER BY sorted.sort_at ASC, uri ASC) AS relationship_rank FROM " .. parsed_records(visible_records(), table.concat(filters, " AND "), "candidates") .. " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted), " ..
    "representatives AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM ranked_reactions WHERE relationship_rank = 1), "

  local page = "page AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM representatives" .. cursor_filter .. " ORDER BY sort_at " .. ordering .. ", uri " .. ordering .. " LIMIT $" .. #values .. ") "
  local select_page = "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, to_char(page.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp "
  if include_total then
    sql = sql .. "total AS (SELECT COUNT(*) AS total_count FROM representatives), " .. page ..
      select_page .. ", total.total_count FROM total LEFT JOIN page ON TRUE ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  else
    sql = sql .. page .. select_page .. "FROM page ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  end
  return sql, values
end

local function feed_reaction_build_views(reaction, rows, mode)
  local views = {}
  for _, row in ipairs(rows) do
    if mode == "subject" then
      views[#views + 1] = { did = row.did, [reaction.output == "likes" and "like" or "repost"] = record_view(row) }
    else
      views[#views + 1] = record_view(row)
    end
  end
  if mode == "subject" then
    local ok = pcall(hydrate_actor_views, views, function(sql, values)
      return feed_reaction_query(reaction, sql, values)
    end)
    if not ok then error(reaction.failure .. ": actor hydration failed", 0) end
  end
  return views
end

local function feed_reaction_list(reaction_name, mode)
  local reaction = FEED_REACTIONS[reaction_name]
  local allowed = { sortDirection = true, limit = true, cursor = true, includeTotal = true }
  allowed[mode == "subject" and "subject" or "actor"] = true
  keys_only(params, allowed)

  local identity = scalar(params, mode == "subject" and "subject" or "actor")
  if mode == "subject" then
    if not identity or #identity > 8192 or not valid_record_uri(identity) then
      invalid("subject must be a full DID-authority AT-URI")
    end
  elseif not identity or not valid_did(identity) then
    invalid("actor must be a valid DID")
  end

  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, reaction.collection)
  -- Subject lists always count their actors; actor lists count only on request.
  local include_total = parse_include_total(params) or mode == "subject"
  local sql, values = feed_reaction_query_page(reaction, mode, identity, limit, cursor, direction, include_total)
  local rows = feed_reaction_query(reaction, sql, values)

  local total_count
  if include_total then
    rows, total_count = counted_page_rows(rows, reaction.failure .. ": distinct " ..
      (mode == "subject" and "actor" or "subject") .. " count unavailable")
  end

  local more = #rows > limit
  if more then rows[#rows] = nil end
  local ok, views = pcall(feed_reaction_build_views, reaction, rows, mode)
  if not ok then error(reaction.failure .. ": reaction view construction failed", 0) end

  local next_cursor
  if more then next_cursor = next_page_cursor(direction, rows[#rows], reaction.failure) end

  local response = { [reaction.output] = toarray(views) }
  if mode == "subject" then
    response[reaction.count] = total_count
  elseif include_total then
    response.totalCount = total_count
  end
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return feed_reaction_list("reposts", "subject")
end
