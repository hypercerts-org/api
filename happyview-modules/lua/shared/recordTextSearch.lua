-- Activities and collections share the same inline text fields. Do not search
-- serialized Leaflet documents, annotations or external references.
local function add_record_text_search(where, values, alias, search)
  if search == nil then return end
  values[#values + 1] = search
  local term = "lower($" .. #values .. ")"
  local description = "parsed.doc->'description'"
  local inline = "CASE WHEN " .. description .. "->>'$type' = 'org.hypercerts.defs#descriptionString' " ..
    "THEN " .. description .. "->>'value' END"
  local function matches(field)
    return "strpos(lower(" .. field .. "), " .. term .. ") > 0"
  end
  -- HappyView stores JSON as text. OFFSET 0 prevents PostgreSQL from inlining
  -- the cast into every field expression, so the search parses each candidate once.
  where[#where + 1] = "EXISTS (SELECT 1 FROM (SELECT " .. alias ..
    ".record::jsonb AS doc OFFSET 0) AS parsed WHERE " .. matches("parsed.doc->>'title'") ..
    " OR " .. matches("parsed.doc->>'shortDescription'") .. " OR " .. matches(inline) .. ")"
end
