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

local function query(sql, values)
  if db.backend() ~= "postgres" then error("ProfileQueryFailed: profile API requires PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("ProfileQueryFailed: profile lookup failed", 0) end
  return result
end

local function requested_actors(value)
  if value == nil then invalid("actors is required") end

  local actors = {}
  if type(value) == "string" then
    actors[1] = scalar(params, "actors")
  elseif type(value) == "table" then
    for index = 1, #value do
      if type(value[index]) ~= "string" then invalid("actors entries must be strings") end
      actors[#actors + 1] = value[index]
    end
  else
    invalid("actors must be a string or repeated string parameter")
  end

  if #actors < 1 or #actors > 100 then invalid("actors must contain 1 through 100 DIDs") end

  local unique, seen = {}, {}
  for _, did in ipairs(actors) do
    if not valid_did(did) then invalid("each actors value must be a valid DID") end
    if not seen[did] then
      seen[did] = true
      unique[#unique + 1] = did
    end
  end
  return actors, unique
end

local function get_profiles()
  keys_only(params, { actors = true })
  local actors, unique = requested_actors(params.actors)

  local values, placeholders = {}, {}
  for _, did in ipairs(unique) do
    values[#values + 1] = did
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local sql = "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record "
    .. "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(PROFILE) .. " AND rkey = 'self' AND did IN ("
    .. table.concat(placeholders, ", ") .. ")"
  local rows = query(sql, values)

  local profiles_by_did = {}
  for _, row in ipairs(rows) do profiles_by_did[row.did] = record_view(row) end

  local null = json.decode("null")
  local profiles = {}
  for _, did in ipairs(actors) do
    profiles[#profiles + 1] = { actor = did, profile = profiles_by_did[did] or null }
  end
  return { profiles = toarray(profiles) }
end

function handle()
  return get_profiles()
end
