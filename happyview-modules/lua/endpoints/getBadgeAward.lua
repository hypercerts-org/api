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

local function valid_badge_award_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == AWARD
end

local function query(sql, values)
  if db.backend() ~= "postgres" then
    error("BadgeAwardQueryFailed: badge award API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeAwardQueryFailed: badge award lookup failed", 0) end
  return result
end

local function get_badge_award(uri)
  local sql = "SELECT award.uri, award.did, award.cid, award.indexed_at::text AS indexed_at, " ..
    "award.record::text AS record, badge.uri AS badge_uri, badge.cid AS badge_cid, " ..
    "badge.indexed_at::text AS badge_indexed_at, badge.did AS badge_did, badge.record::text AS badge_record, " ..
    "recipient_response.uri AS recipient_response_uri, recipient_response.cid AS recipient_response_cid, " ..
    "recipient_response.indexed_at::text AS recipient_response_indexed_at, " ..
    "recipient_response.did AS recipient_response_did, recipient_response.record::text AS recipient_response_record " ..
    "FROM " .. visible_records("award") .. " " ..
    "LEFT JOIN " .. visible_records("badge") .. " ON badge.collection = " .. collection_literal(DEFINITION) .. " " ..
    "AND badge.uri = award.record::jsonb->'badge'->>'uri' " ..
    "AND badge.cid = award.record::jsonb->'badge'->>'cid' " ..
    badge_award_recipient_response_join() .. " " ..
    "WHERE award.collection = " .. collection_literal(AWARD) .. " AND award.uri = $1 LIMIT 1"
  local rows = query(sql, { uri })
  if #rows == 0 then error("RecordNotFound: badge award is not indexed", 0) end

  local row = rows[1]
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
  local author = view.author
  hydrate_actor_views({ author }, query)
  if author.profile ~= NULL then author.profile.indexedAt = author.profile.indexedAt or NULL end
  if author.organization ~= NULL then author.organization.indexedAt = author.organization.indexedAt or NULL end
  return { badgeAward = view }
end

local function handle_get_badge_award()
  keys_only(params, { uri = true })
  local uri = scalar(params, "uri")
  if not uri or not valid_badge_award_uri(uri) then
    invalid("uri must be a full app.certified.badge.award AT-URI with a DID authority")
  end
  return get_badge_award(uri)
end

function handle()
  return handle_get_badge_award()
end
