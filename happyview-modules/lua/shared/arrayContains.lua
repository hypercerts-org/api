-- jsonb_build_object calls nesting `value` under the fixed keys in `path`:
-- { "a", "b" } gives jsonb_build_object('a', jsonb_build_object('b', value)).
-- Keys come from handler code, never request input; each must be a plain name.
local function jsonb_object_at(path, value)
  local object = value
  for index = #path, 1, -1 do
    local key = path[index]
    if type(key) ~= "string" or not key:match("^%a%w*$") then
      error("jsonb_object_at: not a fixed key", 0)
    end
    object = "jsonb_build_object('" .. key .. "', " .. object .. ")"
  end
  return object
end

-- "FROM unnest(ARRAY[$n::text, ...]) AS wanted(value)", binding each item.
-- An ARRAY constructor, unlike a function call, takes any number of values.
local function wanted_values_from(binds, items)
  local values = {}
  for _, placeholder in ipairs(bind_values(binds, items)) do values[#values + 1] = placeholder .. "::text" end
  return "FROM unnest(ARRAY[" .. table.concat(values, ", ") .. "]) AS wanted(value)"
end

-- Adds a match for "some element of the jsonb array `array` has one of `items`
-- (strings) at `path`" to where, binding each item: one containment
-- (`array @> '[{path: item}]'`) per item, any of which may hold. A partial
-- jsonb_path_ops GIN index on the array expression serves it. A value that is
-- not an array, or an element without a string at `path`, never matches, and a
-- record matching several items is still one row. An empty list matches nothing.
-- The containments are built once, in an uncommon shape for a reason: written
-- as `@> ANY (ARRAY(SELECT ...))`, `array` is parsed once per row and the
-- planner estimates any number of items like a few. Joined with OR, each
-- containment parses the record again, and 100 of them look like most of the
-- collection, so plans read the whole collection 100 times over.
local function add_array_contains_any(where, binds, array, path, items)
  if #items == 0 then
    where[#where + 1] = "FALSE"
    return
  end
  where[#where + 1] = array .. " @> ANY (ARRAY(SELECT jsonb_build_array(" ..
    jsonb_object_at(path, "wanted.value") .. ") " .. wanted_values_from(binds, items) .. "))"
end
