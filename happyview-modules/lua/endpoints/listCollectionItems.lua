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

local function parse_list_limit(params)
  local limit_value = scalar(params, "limit")
  if limit_value and not limit_value:match("^%d+$") then invalid("limit must be an integer from 1 through 100") end
  local limit = limit_value and tonumber(limit_value) or 25
  if not limit or limit % 1 ~= 0 or limit < 1 or limit > 100 then invalid("limit must be an integer from 1 through 100") end
  return limit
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

local ITEM_COLLECTION = "org.hypercerts.collection"
local ITEM_ACTIVITY = "org.hypercerts.claim.activity"
local ITEM_FEATURE = "org.hypercerts.entity.feature"
local ITEM_NULL = json.decode("null")

local function collection_items_cursor_decode(token, collection_uri)
  if token == nil then return nil end
  local decoded = decode_hex_cursor_token(token)
  local ok, value = pcall(json.decode, decoded)
  if not ok or type(value) ~= "table" or value.v ~= 1 or value.u ~= collection_uri
    or type(value.i) ~= "number" or value.i < 1 or value.i % 1 ~= 0 then
    invalid("cursor is malformed or belongs to another collection")
  end
  for key in pairs(value) do
    if key ~= "v" and key ~= "u" and key ~= "i" then invalid("cursor is malformed") end
  end
  return value
end

local function collection_items_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

-- Match embedded item references by AT-URI: HappyView indexes only the current
-- version at each URI, while itemIdentifier retains the pinned CID.
local function collection_items_load_by_uri(collection, uris)
  local rows_by_uri = {}
  for first = 1, #uris, 300 do
    local values, placeholders = {}, {}
    local last = math.min(first + 299, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = collection_items_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function collection_items_feature_view(row)
  return feature_projection_view(row)
end

local function collection_items_hydrate_features(views)
  return feature_projection_hydrate(views)
end

local function collection_items_summary(row)
  local record = json.decode(row.record)
  local view = {
    ["$type"] = "org.hypercerts.collection.listCollectionItems#collectionSummaryView",
    uri = row.uri,
    cid = row.cid,
    did = row.did,
    title = record.title,
  }
  if record.type ~= nil then view.type = record.type end
  if record.shortDescription ~= nil then view.shortDescription = record.shortDescription end
  return view
end

local function collection_items_resolve(items)
  local uris = {
    [ITEM_ACTIVITY] = {},
    [ITEM_COLLECTION] = {},
    [ITEM_FEATURE] = {},
  }
  local seen = { [ITEM_ACTIVITY] = {}, [ITEM_COLLECTION] = {}, [ITEM_FEATURE] = {} }
  for _, item in ipairs(items) do
    local source = item.itemIdentifier
    if type(source) ~= "table" or type(source.uri) ~= "string" or type(source.cid) ~= "string" then
      error("CollectionQueryFailed: indexed collection item has an invalid strong reference", 0)
    end
    local valid, target_collection = valid_record_uri(source.uri)
    if valid and uris[target_collection] and not seen[target_collection][source.uri] then
      seen[target_collection][source.uri] = true
      uris[target_collection][#uris[target_collection] + 1] = source.uri
    end
  end

  local activity_rows = collection_items_load_by_uri(ITEM_ACTIVITY, uris[ITEM_ACTIVITY])
  local collection_rows = collection_items_load_by_uri(ITEM_COLLECTION, uris[ITEM_COLLECTION])
  local feature_rows = collection_items_load_by_uri(ITEM_FEATURE, uris[ITEM_FEATURE])

  local activities, activity_views = {}, {}
  for uri, row in pairs(activity_rows) do
    local view = activity_projection_view(row)
    activities[uri] = view
    activity_views[#activity_views + 1] = view
  end
  activity_projection_hydrate_views(activity_views)
  for _, view in ipairs(activity_views) do
    view["$type"] = "org.hypercerts.claim.getActivity#activityView"
  end

  local features, feature_views = {}, {}
  for uri, row in pairs(feature_rows) do
    local view = collection_items_feature_view(row)
    features[uri] = view
    feature_views[#feature_views + 1] = view
  end
  collection_items_hydrate_features(feature_views)

  local resolved = {}
  for uri, view in pairs(activities) do resolved[uri] = view end
  for uri, row in pairs(collection_rows) do resolved[uri] = collection_items_summary(row) end
  for uri, view in pairs(features) do resolved[uri] = view end
  return resolved
end

local function collection_items_response()
  keys_only(params, { collection = true, limit = true, cursor = true }, "unknown query parameter: ")
  local collection_uri = scalar(params, "collection")
  local valid, collection = valid_record_uri(collection_uri)
  if not collection_uri or not valid or collection ~= ITEM_COLLECTION then
    invalid("collection must be a full org.hypercerts.collection AT-URI with a DID authority")
  end
  local limit = parse_list_limit(params)
  local cursor = collection_items_cursor_decode(scalar(params, "cursor"), collection_uri)

  local collection_rows = collection_items_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(ITEM_COLLECTION) .. " AND uri = $1 LIMIT 1",
    { collection_uri })
  if #collection_rows == 0 then error("RecordNotFound: collection record is not indexed", 0) end

  local record = json.decode(collection_rows[1].record)
  local source_items = record.items
  if source_items == nil then source_items = {} end
  if source_items == ITEM_NULL or type(source_items) ~= "table" then
    error("CollectionQueryFailed: indexed collection items are not an array", 0)
  end

  local finish = cursor and cursor.i or 0
  local page, page_sources = {}, {}
  while finish < #source_items and #page < limit do
    finish = finish + 1
    local source = source_items[finish]
    local reference = type(source) == "table" and source.itemIdentifier
    local usable = type(reference) == "table" and type(reference.cid) == "string" and #reference.cid > 0
      and valid_record_uri(reference.uri)
    if usable then
      local item = {}
      for key, value in pairs(source) do item[key] = value end
      -- The source may name its own type (#item); this is a view of it.
      item["$type"] = nil
      page[#page + 1] = item
      page_sources[#page_sources + 1] = source
    end
  end

  local resolved = collection_items_resolve(page_sources)
  for index, source in ipairs(page_sources) do
    local reference = source.itemIdentifier
    page[index].record = resolved[reference.uri] or ITEM_NULL
  end

  local response = { items = toarray(page) }
  if finish < #source_items then
    response.cursor = cursor_encode({ v = 1, u = collection_uri, i = finish })
  end
  return response
end

function handle()
  return collection_items_response()
end
