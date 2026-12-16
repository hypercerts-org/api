local BADGE_AWARD_COUNT_AWARD = "app.certified.badge.award"
local BADGE_AWARD_COUNT_DEFINITION = "app.certified.badge.definition"

-- Sets `awardCount` on each badge definition view. It counts what
-- listBadgeAwards returns for the definition's URI with responses accepted and
-- unanswered, and with the definition's allowedIssuers as authors when they
-- name any DID: visible awards whose recipient has not rejected them. One
-- query per page.
local function add_badge_award_counts(views, run_query)
  if #views == 0 then return end
  local values, placeholders = {}, {}
  for _, view in ipairs(views) do
    values[#values + 1] = view.uri
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local allowed = "definition.record::jsonb->'allowedIssuers'"
  local rows = run_query(
    "SELECT definition.uri, COUNT(*) AS award_count FROM " .. visible_records("definition") ..
      -- Issuer entries without a DID are ignored; none at all means anyone may issue.
      " CROSS JOIN LATERAL (SELECT array_agg(issuer->>'did') FILTER (WHERE jsonb_typeof(issuer->'did') = 'string') " ..
      "AS dids FROM jsonb_array_elements(CASE WHEN jsonb_typeof(" .. allowed .. ") = 'array' " ..
      "THEN " .. allowed .. " ELSE '[]'::jsonb END) AS issuer) AS allowed_issuers" ..
      " JOIN " .. visible_records("award") .. " ON award.collection = " .. collection_literal(BADGE_AWARD_COUNT_AWARD) .. " " ..
      "AND award.record::jsonb->'badge'->>'uri' = definition.uri " ..
      "AND (allowed_issuers.dids IS NULL OR award.did = ANY(allowed_issuers.dids)) " ..
      badge_award_recipient_response_join() ..
      " WHERE definition.collection = " .. collection_literal(BADGE_AWARD_COUNT_DEFINITION) .. " " ..
      "AND definition.uri IN (" .. table.concat(placeholders, ",") .. ") " ..
      "AND COALESCE(recipient_response.record::jsonb->>'response', 'unanswered') <> 'rejected' " ..
      "GROUP BY definition.uri",
    values)
  local counts = {}
  for _, row in ipairs(rows) do
    local count = tonumber(row.award_count)
    if not count or count < 0 or count % 1 ~= 0 then
      error("BadgeDefinitionQueryFailed: badge award count unavailable", 0)
    end
    counts[row.uri] = count
  end
  for _, view in ipairs(views) do view.awardCount = counts[view.uri] or 0 end
end
