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
