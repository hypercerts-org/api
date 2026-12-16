-- An optional rank in front of a list's (timestamp, URI) keyset: rows order by
-- ranked.search_rank (highest first), then by the usual keyset. rank_sql is an
-- SQL expression over the list's row, or nil for the plain keyset.

-- Joins the rank as ranked.search_rank after the row and its sort timestamp.
local function ranked_join(rank_sql)
  if not rank_sql then return "" end
  return " CROSS JOIN LATERAL (SELECT " .. rank_sql .. " AS search_rank) AS ranked"
end

-- Selects the rank for the next-page cursor.
local function ranked_column(rank_sql)
  return rank_sql and ", ranked.search_rank AS search_rank" or ""
end

-- Puts the rank ahead of the keyset in ORDER BY.
local function ranked_order(rank_sql)
  return rank_sql and "ranked.search_rank DESC, " or ""
end

-- Continues after the cursor's rank: lower ranks, or the same rank past the
-- cursor's keyset. Without a ranked cursor the keyset condition is unchanged.
local function ranked_cursor_sql(values, cursor, keyset_sql)
  if cursor == nil or cursor.r == nil then return keyset_sql end
  values[#values + 1] = cursor.r
  local rank = "$" .. #values
  return "(ranked.search_rank < " .. rank .. " OR (ranked.search_rank = " .. rank .. " AND " .. keyset_sql .. "))"
end

