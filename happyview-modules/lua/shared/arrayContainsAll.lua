-- Adds a match for "for every one of `items` (strings), some element of the
-- jsonb array `array` has it at `path`" to where, binding each item: one
-- containment (`array @> '[{path: item1}, {path: item2}, ...]'`) listing every
-- item, which a partial jsonb_path_ops GIN index on the array expression serves.
-- Shapes match as for add_array_contains_any. An empty list adds no condition:
-- every one of no items is present. The array of items is built once per query.
local function add_array_contains_all(where, binds, array, path, items)
  if #items == 0 then return end
  where[#where + 1] = array .. " @> (SELECT jsonb_agg(" ..
    jsonb_object_at(path, "wanted.value") .. ") " .. wanted_values_from(binds, items) .. ")"
end
