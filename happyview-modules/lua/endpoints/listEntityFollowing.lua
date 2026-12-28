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

-- SQL counterpart of valid_record_uri for counts that must exclude malformed
-- subjects before pagination. Keep the collection segment open: unsupported
-- collections still identify relationships. The column is a trusted SQL name.
local function record_uri_predicate(column)
  local key = "split_part(" .. column .. ", '/', 5)"
  return column .. [[ COLLATE "C" ~ '^at://did:[a-z]+:[A-Za-z0-9._:%-]*[A-Za-z0-9._-]/[^/?#]+/[A-Za-z0-9_~.:-]+$']] ..
    " AND octet_length(split_part(" .. column .. ", '/', 3)) <= 2048" ..
    " AND octet_length(" .. key .. ") <= 512 AND " .. key .. " NOT IN ('.', '..')"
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

local ACTIVITY_PROJECTION_CONTRIBUTOR_INFORMATION = "org.hypercerts.claim.contributorInformation"
local ACTIVITY_PROJECTION_PROFILE = "app.certified.actor.profile"
local ACTIVITY_PROJECTION_ORGANIZATION = "app.certified.actor.organization"
local ACTIVITY_PROJECTION_NULL = json.decode("null")

local function activity_projection_query(sql, values)
  if db.backend() ~= "postgres" then error("ActivityQueryFailed: activity API requires PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("ActivityQueryFailed: activity lookup failed", 0)
  end
  return result
end

local function activity_projection_record_view(row, nullable_indexed_at)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and nullable_indexed_at and ACTIVITY_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    record = json.decode(row.record),
  }
end

local function activity_projection_identity_did(identifier)
  if valid_did(identifier) then return identifier end
  local valid, _, authority = valid_record_uri(identifier)
  if valid then return authority end
  return nil
end

-- Match contributor-information strong references by AT-URI while preserving
-- contributorIdentity.cid on each projected contributor.
local function activity_projection_load_contributor_information(uris)
  local rows_by_uri = {}
  for first = 1, #uris, 500 do
    local values, placeholders = {}, {}
    local last = math.min(first + 499, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = activity_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(ACTIVITY_PROJECTION_CONTRIBUTOR_INFORMATION) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function activity_projection_load_actor_records(collection, dids)
  local by_did = {}
  for first = 1, #dids, 500 do
    local values, placeholders = {}, {}
    local last = math.min(first + 499, #dids)
    for index = first, last do
      values[#values + 1] = dids[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = activity_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do by_did[row.did] = row end
  end
  return by_did
end

local function activity_projection_add_unique(values, seen, value)
  if not seen[value] then
    seen[value] = true
    values[#values + 1] = value
  end
end

local function activity_projection_view(row)
  local record = json.decode(row.record)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and ACTIVITY_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    author = { did = row.did },
    record = record,
  }
end

local function activity_projection_hydrate_views(views)
  local information_uris, seen_information_uris = {}, {}
  local author_dids, seen_authors = {}, {}
  local profile_dids, seen_profiles = {}, {}
  local projected_contributors, contributor_resolutions = {}, {}

  for view_index, view in ipairs(views) do
    activity_projection_add_unique(author_dids, seen_authors, view.did)
    activity_projection_add_unique(profile_dids, seen_profiles, view.did)
    local source_contributors = view.record.contributors
    if source_contributors ~= nil then
      if type(source_contributors) ~= "table" then
        error("ActivityQueryFailed: activity contributors are not an array", 0)
      end
      local projections = {}
      for _, source in ipairs(source_contributors) do
        if type(source) ~= "string" then
          local projection = {}
          for key, value in pairs(source) do projection[key] = value end
          -- The source may name its own type (#contributor); this is a view of it.
          projection["$type"] = nil
          projection.contributorInformation = ACTIVITY_PROJECTION_NULL
          projection.actor = ACTIVITY_PROJECTION_NULL
          projections[#projections + 1] = projection

          local identity = source.contributorIdentity
          local resolution = { projection = projection }
          if type(identity) == "table" and type(identity.uri) == "string" and type(identity.cid) == "string" then
            resolution.information_uri = identity.uri
            activity_projection_add_unique(information_uris, seen_information_uris, identity.uri)
          elseif type(identity) == "table" then
            resolution.identifier = identity.identity
          end
          contributor_resolutions[#contributor_resolutions + 1] = resolution
        end
      end
      projected_contributors[view_index] = projections
    end
  end

  local contributor_information = activity_projection_load_contributor_information(information_uris)
  for _, resolution in ipairs(contributor_resolutions) do
    local projection = resolution.projection
    local identifier = resolution.identifier
    if resolution.information_uri then
      local row = contributor_information[resolution.information_uri]
      if row then
        local information = activity_projection_record_view(row, true)
        projection.contributorInformation = information
        identifier = information.record.identifier
      end
    end
    local did = activity_projection_identity_did(identifier)
    if did then
      projection.actor = { did = did }
      activity_projection_add_unique(profile_dids, seen_profiles, did)
    end
  end

  local profiles = activity_projection_load_actor_records(ACTIVITY_PROJECTION_PROFILE, profile_dids)
  local organizations = activity_projection_load_actor_records(ACTIVITY_PROJECTION_ORGANIZATION, author_dids)
  for _, view in ipairs(views) do
    local author = view.author
    author.profile = profiles[author.did] and activity_projection_record_view(profiles[author.did]) or ACTIVITY_PROJECTION_NULL
    author.organization = organizations[author.did] and activity_projection_record_view(organizations[author.did]) or ACTIVITY_PROJECTION_NULL
  end
  for _, projections in pairs(projected_contributors) do
    for _, projection in ipairs(projections) do
      local actor = projection.actor
      if actor ~= ACTIVITY_PROJECTION_NULL then
        actor.profile = profiles[actor.did] and activity_projection_record_view(profiles[actor.did]) or ACTIVITY_PROJECTION_NULL
      end
    end
  end

  for view_index, projections in pairs(projected_contributors) do
    views[view_index].contributors = toarray(projections)
  end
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

local FEATURE_PROJECTION_PROFILE = "app.certified.actor.profile"
local FEATURE_PROJECTION_ORGANIZATION = "app.certified.actor.organization"
local FEATURE_PROJECTION_NULL = json.decode("null")

local function feature_projection_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

local function feature_projection_load_actor_records(collection, dids)
  if #dids == 0 then return {} end
  local values, placeholders = {}, {}
  for _, did in ipairs(dids) do
    values[#values + 1] = did
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local rows = feature_projection_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(placeholders, ", ") .. ")",
    values)
  local by_did = {}
  for _, row in ipairs(rows) do by_did[row.did] = row end
  return by_did
end

local function feature_projection_view(row)
  return {
    ["$type"] = "org.hypercerts.collection.listCollectionItems#featureView",
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and FEATURE_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    author = { did = row.did },
    record = json.decode(row.record),
  }
end

local function feature_projection_hydrate(views)
  if #views == 0 then return end
  local dids, seen = {}, {}
  for _, view in ipairs(views) do
    if not seen[view.did] then
      seen[view.did] = true
      dids[#dids + 1] = view.did
    end
  end
  local profiles = feature_projection_load_actor_records(FEATURE_PROJECTION_PROFILE, dids)
  local organizations = feature_projection_load_actor_records(FEATURE_PROJECTION_ORGANIZATION, dids)
  for _, view in ipairs(views) do
    view.author.profile = profiles[view.did] and record_view(profiles[view.did]) or FEATURE_PROJECTION_NULL
    view.author.organization = organizations[view.did] and record_view(organizations[view.did]) or FEATURE_PROJECTION_NULL
  end
end

local ENTITY_FOLLOW = "app.certified.graph.entityFollow"
local ENTITY_FOLLOW_NULL = json.decode("null")

local function entity_follow_query(sql, values)
  if db.backend() ~= "postgres" then
    error("EntityFollowQueryFailed: entity-follow queries require PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("EntityFollowQueryFailed: entity-follow lookup failed", 0)
  end
  return result
end

local function entity_follow_typed_view(row)
  local view = record_view(row)
  view["$type"] = "app.certified.graph.getEntityFollow#entityFollowRecordView"
  return view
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

local function entity_follow_query_page(mode, identity, limit, cursor, direction, include_total, subject_filter)
  local filters, values = { "collection = " .. collection_literal(ENTITY_FOLLOW) }, { identity }
  if mode == "followers" then
    include_total = true
    filters[#filters + 1] = "record::jsonb->'subject'->>'uri' = $1"
  else
    filters[#filters + 1] = "did = $1"
  end

  local subject_uri = "record::jsonb->'subject'->>'uri'"
  local source = parsed_records(visible_records(), table.concat(filters, " AND "), "candidates")
  local subject_column, eligibility = "", ""
  if subject_filter then
    -- Filter only representatives on their parsed subject.
    subject_column = subject_uri .. " AS subject_uri, "
    eligibility = " AND " .. subject_filter(values)
  end
  local after = keyset_after_sql(values, cursor, direction)
  local cursor_filter = after and " WHERE " .. after or ""

  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local ranked_follows = "ranked_follows AS (SELECT uri, did, cid, indexed_at::text AS indexed_at, raw_record AS record, " ..
    subject_column .. "sorted.sort_at, ROW_NUMBER() OVER (PARTITION BY did, " .. subject_uri ..
    " ORDER BY sorted.sort_at ASC, uri ASC) AS relationship_rank FROM " .. source ..
    " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted)"
  local representatives = "representatives AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM ranked_follows WHERE relationship_rank = 1" .. eligibility .. ")"
  local page = "page AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM representatives" .. cursor_filter .. " ORDER BY sort_at " .. ordering .. ", uri " .. ordering .. " LIMIT $" .. #values .. ")"
  local sql
  if include_total then
    sql = "WITH " .. ranked_follows .. ", " .. representatives .. ", total AS (SELECT COUNT(*) AS total_count FROM representatives), " .. page .. " " ..
      "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, total.total_count, to_char(page.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp FROM total LEFT JOIN page ON TRUE ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  else
    sql = "WITH " .. ranked_follows .. ", " .. representatives .. ", " .. page .. " " ..
      "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, to_char(page.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp FROM page ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  end
  local rows = entity_follow_query(sql, values)
  local total_count
  if include_total then
    rows, total_count = counted_page_rows(rows, "EntityFollowQueryFailed: entity-follow count unavailable")
  end
  local more = #rows > limit
  if more then rows[#rows] = nil end

  local next_cursor
  if more then next_cursor = next_page_cursor(direction, rows[#rows], "EntityFollowQueryFailed") end
  return rows, next_cursor, total_count
end

local ENTITY_FOLLOW_ACTIVITY = "org.hypercerts.claim.activity"
local ENTITY_FOLLOW_COLLECTION = "org.hypercerts.collection"
local ENTITY_FOLLOW_FEATURE = "org.hypercerts.entity.feature"

local function entity_follow_target_rows(collection, uris)
  if #uris == 0 then return {} end
  local values, placeholders = {}, {}
  for _, uri in ipairs(uris) do
    values[#values + 1] = uri
    placeholders[#placeholders + 1] = "$" .. #values
  end
  return entity_follow_query(
    "SELECT DISTINCT ON (uri) uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ") ORDER BY uri, COALESCE(indexed_at::timestamptz, created_at::timestamptz) DESC, cid DESC",
    values)
end

local function entity_follow_subject_uri(row)
  local record = json.decode(row.record)
  local subject = type(record) == "table" and record.subject or nil
  local uri = type(subject) == "table" and subject.uri or nil
  local valid, collection = valid_record_uri(uri)
  if not valid then return nil end
  return uri, collection
end

local function entity_follow_resolve_entities(rows, subjects_by_row)
  local supported = {
    [ENTITY_FOLLOW_ACTIVITY] = { uris = {}, seen = {} },
    [ENTITY_FOLLOW_COLLECTION] = { uris = {}, seen = {} },
    [ENTITY_FOLLOW_FEATURE] = { uris = {}, seen = {} },
  }
  local row_uris = {}
  for _, row in ipairs(rows) do
    local subject = subjects_by_row[row]
    local uri, collection = subject.uri, subject.collection
    row_uris[row] = uri
    local group = supported[collection]
    if group and not group.seen[uri] then
      group.seen[uri] = true
      group.uris[#group.uris + 1] = uri
    end
  end

  local views_by_uri = {}
  local activity_views = {}
  for _, row in ipairs(entity_follow_target_rows(ENTITY_FOLLOW_ACTIVITY, supported[ENTITY_FOLLOW_ACTIVITY].uris)) do
    local view = activity_projection_view(row)
    views_by_uri[row.uri] = view
    activity_views[#activity_views + 1] = view
  end
  activity_projection_hydrate_views(activity_views)
  for _, view in ipairs(activity_views) do
    view["$type"] = "org.hypercerts.claim.getActivity#activityView"
  end

  local collection_views = {}
  for _, row in ipairs(entity_follow_target_rows(ENTITY_FOLLOW_COLLECTION, supported[ENTITY_FOLLOW_COLLECTION].uris)) do
    local view = collection_projection_view(row)
    views_by_uri[row.uri] = view
    collection_views[#collection_views + 1] = view
  end
  -- A malformed sidecar reference on one followed collection must not fail the whole page.
  collection_projection_hydrate(collection_views, true)
  for _, view in ipairs(collection_views) do
    view["$type"] = "org.hypercerts.collection.getCollection#collectionView"
  end

  local feature_views = {}
  for _, row in ipairs(entity_follow_target_rows(ENTITY_FOLLOW_FEATURE, supported[ENTITY_FOLLOW_FEATURE].uris)) do
    local view = feature_projection_view(row)
    views_by_uri[row.uri] = view
    feature_views[#feature_views + 1] = view
  end
  feature_projection_hydrate(feature_views)

  local entities = {}
  for index, row in ipairs(rows) do
    local uri = row_uris[row]
    entities[index] = {
      ["$type"] = "app.certified.graph.listEntityFollowing#entityFollowingItem",
      uri = uri,
      entity = views_by_uri[uri] or ENTITY_FOLLOW_NULL,
      follow = entity_follow_typed_view(row),
    }
  end
  return entities
end

-- Every following page filters subjects in SQL with the same rule as
-- entity_follow_subject_uri, so stored follows with malformed subjects cannot
-- make one request scan page after page of rows that are then dropped.
local function following_subject_filter()
  local supplied = query_string_values(params, "collectionTypes")
  local types = supplied and unique_query_values(supplied, function(item)
    if #item == 0 or #item > 64 then invalid("collectionTypes entries must be 1–64 UTF-8 bytes") end
  end)
  return function(values)
    local where = { record_uri_predicate("subject_uri") }
    if types then
      local collection = collection_literal(ENTITY_FOLLOW_COLLECTION)
      where[#where + 1] = "split_part(subject_uri, '/', 4) = " .. collection
      -- One current row per URI. Check only its type, not the follow's CID.
      local kind = "(SELECT target.record::jsonb->>'type' FROM " .. visible_records("target") ..
        " WHERE target.uri = subject_uri AND target.collection = " .. collection .. " LIMIT 1)"
      add_in(where, values, kind, types)
    end
    return table.concat(where, " AND ")
  end
end

-- A backstop for the SQL filter: if rows still slip through, stop after this
-- many queries and return a cursor that resumes after the last scanned row.
local ENTITY_FOLLOWING_MAX_SCANS = 3

local function list_entity_following_page(actor, limit, cursor, direction, include_total)
  local candidates, subjects_by_row = {}, {}
  local scan_cursor = cursor
  local scan_limit = limit + 1
  local subject_filter = following_subject_filter()
  local total_count
  local scans, resume_cursor = 0, nil

  while #candidates < limit + 1 do
    scans = scans + 1
    local batch, batch_cursor, count = entity_follow_query_page("following", actor, scan_limit, scan_cursor,
      direction, include_total and total_count == nil, subject_filter)
    total_count = total_count or count
    for _, row in ipairs(batch) do
      local uri, collection = entity_follow_subject_uri(row)
      if uri then
        candidates[#candidates + 1] = row
        subjects_by_row[row] = { uri = uri, collection = collection }
        if #candidates == limit + 1 then break end
      end
    end

    if #candidates == limit + 1 or not batch_cursor then break end
    if scans >= ENTITY_FOLLOWING_MAX_SCANS then
      -- Every row of this batch was examined, so resume after its last row.
      resume_cursor = batch_cursor
      break
    end
    scan_cursor = decode_record_cursor(batch_cursor, direction, ENTITY_FOLLOW)
  end

  local rows = {}
  for index = 1, math.min(limit, #candidates) do rows[index] = candidates[index] end
  if resume_cursor then return rows, resume_cursor, subjects_by_row, total_count end

  local next_cursor
  if #candidates > limit then next_cursor = next_page_cursor(direction, rows[#rows], "EntityFollowQueryFailed") end
  return rows, next_cursor, subjects_by_row, total_count
end

local function list_entity_following()
  keys_only(params, { actor = true, sortDirection = true, limit = true, cursor = true,
    includeTotal = true, collectionTypes = true }, "unknown query parameter: ")
  local actor = scalar(params, "actor")
  if not actor or not valid_did(actor) then invalid("actor must be a valid DID") end

  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, ENTITY_FOLLOW)
  local rows, next_cursor, subjects_by_row, total_count = list_entity_following_page(actor, limit, cursor,
    direction, parse_include_total(params))
  local response = { entities = toarray(entity_follow_resolve_entities(rows, subjects_by_row)), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return list_entity_following()
end
