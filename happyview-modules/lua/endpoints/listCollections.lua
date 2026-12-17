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

local COLLECTION_PROJECTION_PROFILE = "app.certified.actor.profile"
local COLLECTION_PROJECTION_ORGANIZATION = "app.certified.actor.organization"
local COLLECTION_PROJECTION_LOCATION = "app.certified.location"
local COLLECTION_PROJECTION_TAG = "org.hypercerts.vocab.tag"
local COLLECTION_PROJECTION_NULL = json.decode("null")

local function collection_projection_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

local function collection_projection_add_unique(values, seen, value)
  if not seen[value] then
    seen[value] = true
    values[#values + 1] = value
  end
end

local function collection_projection_load_actor_records(collection, dids)
  if #dids == 0 then return {} end
  local values, placeholders = {}, {}
  for _, did in ipairs(dids) do
    values[#values + 1] = did
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local rows = collection_projection_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(placeholders, ", ") .. ")",
    values)
  local by_did = {}
  for _, row in ipairs(rows) do by_did[row.did] = row end
  return by_did
end

-- Match location and tag references by AT-URI while preserving each reference's pinned CID.
local function collection_projection_load_by_uri(collection, uris)
  local rows_by_uri = {}
  for first = 1, #uris, 300 do
    local values, placeholders = {}, {}
    local last = math.min(first + 299, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = collection_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function collection_projection_reference(value, field, expected_collection, omit_invalid)
  if type(value) ~= "table" or type(value.uri) ~= "string" or type(value.cid) ~= "string" then
    if omit_invalid then return nil end
    error("CollectionQueryFailed: indexed collection has an invalid " .. field .. " reference", 0)
  end
  local valid, collection = valid_bounded_record_uri(value.uri)
  if not valid then
    if omit_invalid then return nil end
    error("CollectionQueryFailed: indexed collection has an invalid " .. field .. " reference", 0)
  end
  return {
    uri = value.uri,
    cid = value.cid,
    matches_collection = not expected_collection or collection == expected_collection,
  }
end

local function collection_projection_view(row)
  local record = json.decode(row.record)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and COLLECTION_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    author = { did = row.did },
    record = record,
  }
end

local function collection_projection_hydrate(views, omit_invalid)
  if #views == 0 then return end

  local author_dids, seen_authors = {}, {}
  local location_uris, seen_locations = {}, {}
  local tag_uris, seen_tags = {}, {}
  for _, view in ipairs(views) do
    collection_projection_add_unique(author_dids, seen_authors, view.did)
    if view.record.location ~= nil then
      local reference = collection_projection_reference(view.record.location, "location", COLLECTION_PROJECTION_LOCATION, omit_invalid)
      if reference and reference.matches_collection then
        collection_projection_add_unique(location_uris, seen_locations, reference.uri)
      end
    end
    if view.record.tags ~= nil then
      if type(view.record.tags) ~= "table" then
        error("CollectionQueryFailed: indexed collection tags are not an array", 0)
      end
      for _, source in ipairs(view.record.tags) do
        local reference = collection_projection_reference(source, "tag", COLLECTION_PROJECTION_TAG, omit_invalid)
        if reference and reference.matches_collection then
          collection_projection_add_unique(tag_uris, seen_tags, reference.uri)
        end
      end
    end
  end

  local profiles = collection_projection_load_actor_records(COLLECTION_PROJECTION_PROFILE, author_dids)
  local organizations = collection_projection_load_actor_records(COLLECTION_PROJECTION_ORGANIZATION, author_dids)
  local locations = collection_projection_load_by_uri(COLLECTION_PROJECTION_LOCATION, location_uris)
  local tags = collection_projection_load_by_uri(COLLECTION_PROJECTION_TAG, tag_uris)

  for _, view in ipairs(views) do
    view.author.profile = profiles[view.did] and record_view(profiles[view.did]) or COLLECTION_PROJECTION_NULL
    view.author.organization = organizations[view.did] and record_view(organizations[view.did]) or COLLECTION_PROJECTION_NULL

    local source_location = view.record.location ~= nil and
      collection_projection_reference(view.record.location, "location", COLLECTION_PROJECTION_LOCATION, omit_invalid) or nil
    if source_location ~= nil then
      local row = locations[source_location.uri]
      view.location = {
        uri = source_location.uri,
        cid = source_location.cid,
        record = row and record_view(row) or COLLECTION_PROJECTION_NULL,
      }
    end

    local source_tags = view.record.tags
    if source_tags ~= nil then
      local projected_tags = {}
      for _, source in ipairs(source_tags) do
        local reference = collection_projection_reference(source, "tag", COLLECTION_PROJECTION_TAG, omit_invalid)
        if reference then
          local row = tags[reference.uri]
          projected_tags[#projected_tags + 1] = {
            uri = reference.uri,
            cid = reference.cid,
            record = row and record_view(row) or COLLECTION_PROJECTION_NULL,
          }
        end
      end
      view.tags = toarray(projected_tags)
    end
  end
end

local COLLECTION = "org.hypercerts.collection"

local function collection_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

local function collection_view(row)
  return collection_projection_view(row)
end

local function collection_hydrate(views, omit_invalid)
  return collection_projection_hydrate(views, omit_invalid)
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

-- Adds a match for "for every one of `items` (strings), some element of the
-- jsonb array `array` has it at `path`" to where, binding each item: one
-- containment (`array @> '[{path: item1}, {path: item2}, ...]'`) listing every
-- item, which a partial jsonb_path_ops GIN index on the array expression serves.
-- Shapes match as for add_array_contains_any. An empty list adds no condition:
-- every one of no items is present. The array of items is built once per query.
local function add_array_contains_all(where, binds, array, path, items)
  if #items == 0 then return end
  where[#where + 1] = array .. " @> (SELECT jsonb_agg(" ..
    jsonb_object_at(path, "wanted.value") .. ") " .. wanted_values_from(binds, items) .. ")"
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

local RECORD_TEXT_SEARCH_ACTIVITY = "org.hypercerts.claim.activity"
local RECORD_TEXT_SEARCH_COLLECTION = "org.hypercerts.collection"

-- Activities and collections share the same inline text fields. Do not search
-- serialized Leaflet documents, annotations or external references.
local function record_text_search_fields(record)
  local description = record .. "->'description'"
  return {
    record .. "->>'title'",
    record .. "->>'shortDescription'",
    "CASE WHEN " .. description .. "->>'$type' = 'org.hypercerts.defs#descriptionString' " ..
      "THEN " .. description .. "->>'value' END",
  }
end

local function add_record_text_search(where, values, alias, search)
  if search == nil then return end
  if text_search_indexed(search) then
    -- Restate the trigram index's partial predicate (migration 003) so the
    -- planner can prove the index covers this query.
    where[#where + 1] = alias .. ".collection IN (" .. collection_literal(RECORD_TEXT_SEARCH_ACTIVITY) .. ", " ..
      collection_literal(RECORD_TEXT_SEARCH_COLLECTION) .. ")"
  end
  where[#where + 1] = text_search_matcher(values, search)(alias, record_text_search_fields)
end

local ORGANIZATION_RECORD_FILTER_ORGANIZATION = "app.certified.actor.organization"

-- Keeps rows whose DID has (true) or lacks (false) a visible organization
-- record; nil adds no filter. `did_column` names the row's DID column.
local function add_organization_record_filter(where, has_organization_record, did_column)
  if has_organization_record == nil then return end
  local predicate = has_organization_record and "EXISTS" or "NOT EXISTS"
  where[#where + 1] = predicate .. " (SELECT 1 FROM " .. visible_records("organization") .. " " ..
    "WHERE organization.collection = " .. collection_literal(ORGANIZATION_RECORD_FILTER_ORGANIZATION) .. " AND organization.rkey = 'self' " ..
    "AND organization.did = " .. did_column .. ")"
end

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

local function collection_filter_values(key, kind)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if kind == "did" and not valid_did(item) then
      invalid("each authors value must be a valid DID; resolve handles to DIDs first")
    elseif kind == "recordUri" then
      if not valid_bounded_record_uri(item) then
        invalid("each " .. key .. " value must be a full AT-URI with a DID authority")
      end
    elseif kind == "tagUri" then
      local valid, collection = valid_bounded_record_uri(item)
      if not valid or collection ~= "org.hypercerts.vocab.tag" then
        invalid("each tagUris value must be a full org.hypercerts.vocab.tag AT-URI with a DID authority")
      end
    elseif kind == "type" and #item > 64 then
      invalid("types entries must be at most 64 UTF-8 bytes")
    end
  end)
end

local function collection_list_filters(filters, search)
  local where, values = { "collection.collection = " .. collection_literal(COLLECTION) }, {}

  if filters.authors then add_in(where, values, "collection.did", filters.authors) end
  add_organization_record_filter(where, filters.hasOrganizationRecord, "collection.did")
  if filters.types then add_in(where, values, "collection.record::jsonb->>'type'", filters.types) end
  if filters.uris then add_in(where, values, "collection.uri", filters.uris) end
  if filters.itemUris then
    -- hc_collection_items indexes this array expression; keep it identical.
    add_array_contains_any(where, values, "collection.record::jsonb->'items'", { "itemIdentifier", "uri" },
      filters.itemUris)
  end
  if filters.tagUris then
    -- hc_collection_tags indexes this array expression; keep it identical.
    add_array_contains_all(where, values, "collection.record::jsonb->'tags'", { "uri" }, filters.tagUris)
  end
  add_record_text_search(where, values, "collection", search)
  return where, values
end

local function collection_list_query(filters, search, limit, cursor, direction, include_total)
  local where, values = collection_list_filters(filters, search)
  local rank_sql = search_rank_for(filters.sortBy, values, search, { "collection.record::jsonb->>'title'" })
  local rows, next_cursor, total_count = query_record_page({
    query = collection_query, failure = "CollectionQueryFailed", record_name = "collection", alias = "collection",
    sort_key = created_at_sort("collection"), rank_sql = rank_sql, where = where, values = values, limit = limit,
    cursor = cursor, direction = direction, include_total = include_total,
  })
  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = collection_view(row) end
  -- A malformed sidecar reference must not discard a collection page or its cursor.
  collection_hydrate(views, true)
  return views, next_cursor, total_count
end

local function collection_list_response(search_enabled)
  local allowed = {
    authors = true,
    hasOrganizationRecord = true,
    types = true,
    uris = true,
    itemUris = true,
    tagUris = true,
    sortDirection = true,
    limit = true,
    cursor = true,
    includeTotal = true,
  }
  if search_enabled then
    allowed.search = true
    allowed.sortBy = true
  end
  keys_only(params, allowed, "unknown query parameter: ")

  local authors = collection_filter_values("authors", "did")
  local has_organization_record = parse_optional_flag(params, "hasOrganizationRecord")
  local types = collection_filter_values("types", "type")
  local uris = record_uri_values(params, COLLECTION)
  local item_uris = collection_filter_values("itemUris", "recordUri")
  local tag_uris = collection_filter_values("tagUris", "tagUri")
  local search = search_enabled and parse_search_term(params) or nil
  local include_total = parse_include_total(params)
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local sort_by = search_enabled and parse_search_sort(params) or "createdAt"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", COLLECTION)
  local collections, next_cursor, total_count = collection_list_query({
    authors = authors,
    hasOrganizationRecord = has_organization_record,
    types = types,
    uris = uris,
    itemUris = item_uris,
    tagUris = tag_uris,
    sortBy = sort_by,
  }, search, limit, cursor, direction, include_total)
  local response = { collections = toarray(collections) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end

function handle()
  return collection_list_response(false)
end
