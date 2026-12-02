local AWARD = "app.certified.badge.award"
local DEFINITION = "app.certified.badge.definition"
local RESPONSE = "app.certified.badge.response"
local MATCH_MODES = { exact = true, uri = true }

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

local function recipient_did_expression()
  local subject = "award.record::jsonb->'subject'"
  return "CASE WHEN jsonb_typeof(" .. subject .. ") = 'string' THEN award.record::jsonb->>'subject' " ..
    "WHEN jsonb_typeof(" .. subject .. ") = 'object' AND " .. subject .. "->>'$type' = 'app.certified.defs#did' " ..
    "AND jsonb_typeof(" .. subject .. "->'did') = 'string' THEN " .. subject .. "->>'did' " ..
    "ELSE split_part(" .. subject .. "->>'uri', '/', 3) END"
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

-- The subject's answer is their latest matching response, by createdAt and then the greater record key,
-- whatever its value. Only accepted and rejected are answers; any other value is not consent and reads
-- as unanswered, so an unknown newer response never lets an older acceptance count.
local function response_status(value)
  if value == "accepted" or value == "rejected" then return value end
  return "unanswered"
end

local function get_badge_award(uri, response_match, definition_match)
  local recipient_did = recipient_did_expression()
  local definition_version = ""
  if definition_match == "exact" then
    definition_version = "AND badge.cid = award.record::jsonb->'badge'->>'cid' "
  end
  local response_version = ""
  if response_match == "exact" then
    response_version = "AND response.record::jsonb->'badgeAward'->>'cid' = award.cid "
  end
  local sql = "SELECT award.uri, award.did, award.cid, award.indexed_at::text AS indexed_at, " ..
    "award.record::text AS record, badge.uri AS badge_uri, badge.cid AS badge_cid, " ..
    "badge.indexed_at::text AS badge_indexed_at, badge.did AS badge_did, badge.record::text AS badge_record, " ..
    "recipient_response.uri AS recipient_response_uri, recipient_response.cid AS recipient_response_cid, " ..
    "recipient_response.indexed_at::text AS recipient_response_indexed_at, " ..
    "recipient_response.did AS recipient_response_did, recipient_response.record::text AS recipient_response_record " ..
    "FROM happyview_records AS award " ..
    "LEFT JOIN happyview_records AS badge ON badge.collection = $3 " ..
    "AND badge.uri = award.record::jsonb->'badge'->>'uri' " .. definition_version ..
    "LEFT JOIN LATERAL (SELECT response.uri, response.cid, response.indexed_at, response.did, response.record " ..
    "FROM happyview_records AS response WHERE response.collection = $4 AND response.did = " .. recipient_did .. " " ..
    "AND response.record::jsonb->'badgeAward'->>'uri' = award.uri " .. response_version ..
    "ORDER BY " .. created_at_sort("response") .. " DESC NULLS LAST, response.rkey COLLATE \"C\" DESC " ..
    "LIMIT 1) AS recipient_response ON TRUE " ..
    "WHERE award.collection = $1 AND award.uri = $2 LIMIT 1"
  local rows = query(sql, { AWARD, uri, DEFINITION, RESPONSE })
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
    view.responseStatus = response_status(recipient_response.record.response)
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
  keys_only(params, { uri = true, responseMatch = true, definitionMatch = true })
  local uri = scalar(params, "uri")
  if not uri or not valid_badge_award_uri(uri) then
    invalid("uri must be a full app.certified.badge.award AT-URI with a DID authority")
  end
  local response_match = parse_match("responseMatch")
  local definition_match = parse_match("definitionMatch")
  return get_badge_award(uri, response_match, definition_match)
end

function handle()
  return handle_get_badge_award()
end
