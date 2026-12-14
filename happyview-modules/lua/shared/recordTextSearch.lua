local RECORD_TEXT_SEARCH_ACTIVITY = "org.hypercerts.claim.activity"
local RECORD_TEXT_SEARCH_COLLECTION = "org.hypercerts.collection"

-- Activities and collections share the same inline text fields. Do not search
-- serialized Leaflet documents, annotations or external references.
local function add_record_text_search(where, values, alias, search)
  if search == nil then return end
  -- The record validator's migration 003 builds a trigram index for this LIKE.
  -- Without a usable trigram, LIKE can scan the entire GIN index. Be
  -- conservative: require three consecutive ASCII letters or digits.
  local indexed = search:find("%w%w%w") ~= nil
  -- Escape the escape character itself as well as both LIKE wildcards.
  values[#values + 1] = indexed and ("%" .. search:gsub("([!%%_])", "!%1") .. "%") or search
  local term = "lower($" .. #values .. ")"
  local record = indexed and alias .. ".record::jsonb" or "parsed.doc"
  local description = record .. "->'description'"
  local inline = "CASE WHEN " .. description .. "->>'$type' = 'org.hypercerts.defs#descriptionString' " ..
    "THEN " .. description .. "->>'value' END"
  local function matches(field)
    if indexed then return "lower(" .. field .. ") LIKE " .. term .. " ESCAPE '!'" end
    return "strpos(lower(" .. field .. "), " .. term .. ") > 0"
  end
  local predicate = matches(record .. "->>'title'") .. " OR " ..
    matches(record .. "->>'shortDescription'") .. " OR " .. matches(inline)
  if indexed then
    -- Restate the trigram index's partial predicate (migration 003) so the
    -- planner can prove the index covers this query.
    where[#where + 1] = alias .. ".collection IN (" .. collection_literal(RECORD_TEXT_SEARCH_ACTIVITY) .. ", " ..
      collection_literal(RECORD_TEXT_SEARCH_COLLECTION) .. ")"
    where[#where + 1] = "(" .. predicate .. ")"
    return
  end
  -- HappyView stores JSON as text. OFFSET 0 prevents PostgreSQL from inlining
  -- the cast into every field expression, so the search parses each candidate once.
  where[#where + 1] = "EXISTS (SELECT 1 FROM (SELECT " .. alias ..
    ".record::jsonb AS doc OFFSET 0) AS parsed WHERE " .. predicate .. ")"
end
