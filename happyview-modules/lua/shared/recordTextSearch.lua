-- Activities and collections share the same inline text fields. Do not search
-- serialized Leaflet documents, annotations or external references.
local function add_record_text_search(where, values, alias, search)
  if search == nil then return end
  values[#values + 1] = search
  local term = "lower($" .. #values .. ")"
  local record = alias .. ".record::jsonb"
  local description = record .. "->'description'"
  where[#where + 1] = "(strpos(lower(" .. record .. "->>'title'), " .. term .. ") > 0 " ..
    "OR strpos(lower(" .. record .. "->>'shortDescription'), " .. term .. ") > 0 " ..
    "OR (" .. description .. "->>'$type' = 'org.hypercerts.defs#descriptionString' " ..
    "AND strpos(lower(" .. description .. "->>'value'), " .. term .. ") > 0))"
end
