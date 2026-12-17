-- The required search term of a search endpoint, trimmed, or nil when it is
-- blank: a blank term applies no text filter.
local function parse_search_term(values)
  local search = scalar(values, "search")
  if search == nil then invalid("search is required") end
  -- Trim in linear time: the pattern "^%s*(.-)%s*$" is quadratic on a long run
  -- of inner whitespace, inside one C call that no Lua hook can interrupt.
  local first = search:find("%S")
  if not first then return nil end
  return search:match("^.*%S", first)
end

-- sortBy for search endpoints: "createdAt" (default) or "relevance".
local function parse_search_sort(values)
  local value = scalar(values, "sortBy")
  if value == nil or value == "createdAt" then return "createdAt" end
  if value == "relevance" then return "relevance" end
  invalid("sortBy must be createdAt or relevance")
end

-- How well a record matches the search, from 5 (best) to 1, as Certified ranks
-- results: the name equals the term (5), starts with it (4), has a word that
-- starts with it (3), or contains it (2); otherwise the record matched on
-- another field, such as its description (1). `term` is the lowered search
-- term in SQL; `names` are SQL text expressions, and the best one counts.
local function search_rank_sql(term, names)
  local cases = {}
  for _, name in ipairs(names) do
    local value = "lower(COALESCE(" .. name .. ", ''))"
    -- Check the boundary before any occurrence, keeping punctuation inside
    -- the term literal: "team/green.org" qualifies, "green-org" does not.
    local prefixes = {}
    for _, boundary in ipairs({ " ", "-", "_", ".", "@", "/" }) do
      prefixes[#prefixes + 1] = "strpos(" .. value .. ", '" .. boundary .. "' || " .. term .. ") > 0"
    end
    cases[#cases + 1] = "CASE WHEN btrim(" .. value .. ") = " .. term .. " THEN 5 " ..
      "WHEN strpos(btrim(" .. value .. "), " .. term .. ") = 1 THEN 4 " ..
      "WHEN strpos(" .. value .. ", " .. term .. ") = 0 THEN 1 " ..
      "WHEN " .. table.concat(prefixes, " OR ") .. " THEN 3 ELSE 2 END"
  end
  if #cases == 1 then return cases[1] end
  return "GREATEST(" .. table.concat(cases, ", ") .. ")"
end

-- The rank expression for a search: nil for createdAt order, a constant when
-- there is no term (blank search), otherwise search_rank_sql over `names`.
local function search_rank_for(sort_by, values, search, names)
  if sort_by ~= "relevance" then return nil end
  if search == nil then return "0" end
  values[#values + 1] = search
  return search_rank_sql("lower($" .. #values .. ")", names)
end

