-- Filters PostgreSQL has real statistics for: the collection, rkey, author DID
-- and record URI columns. With only these, a page may walk the sort index and
-- stop after limit + 1 rows. Any other filter (a JSON field, an EXISTS, a
-- text search) has a guessed selectivity, and a page that walked the sort
-- index testing it could read the whole collection to find a rare match; such
-- pages keep the parsed path, where the filter's own index narrows the rows
-- before they are sorted.
local SORT_INDEX_FILTERS = {
  "^collection = '[^']*'$",
  "^rkey = '[^']*'$",
  "^did IN %([%$%d, ]+%)$",
  "^uri IN %([%$%d, ]+%)$",
  "^FALSE$",
}

-- condition without its table alias ("award.did IN ($1)" -> "did IN ($1)").
local function sort_index_filter(condition)
  local column_condition = condition:gsub("^[%w_]+%.", "", 1)
  for _, pattern in ipairs(SORT_INDEX_FILTERS) do
    if column_condition:match(pattern) then return true end
  end
  return false
end

local function sort_index_filters(where)
  for _, condition in ipairs(where) do
    if not sort_index_filter(condition) then return false end
  end
  return true
end

-- LIMIT for a page that walks the sort index: limit + 1 (one row of lookahead)
-- written into the SQL rather than bound. A generic plan cannot see a bound
-- LIMIT and assumes a tenth of the rows, which can make a sort of the whole
-- collection look cheaper than the index. limit is a validated integer, 1 to 100.
local function sort_index_limit(limit)
  return "LIMIT " .. string.format("%d", limit + 1)
end
