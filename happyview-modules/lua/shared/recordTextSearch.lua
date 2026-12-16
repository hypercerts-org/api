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
