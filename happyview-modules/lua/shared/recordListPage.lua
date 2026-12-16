-- Standard record lists use the same (timestamp, URI) keyset. The caller
-- supplies its filters, timestamp fallback and error-mapping query function.
-- page.rank_sql, for searches sorted by relevance, puts a rank ahead of the
-- keyset (see rankedKeyset.lua), on counted pages too.
-- page.record_name names the records in a count error ("record" by default).
local function record_page_rows(page)
  local rank = page.rank_sql
  local alias = page.alias or "candidate"
  -- Filters read the stored row; the sort key and rank read the parsed record.
  local candidates = parsed_records(visible_records(page.alias), table.concat(page.where, " AND "), alias)
  local values = page.values
  local uri = page.include_total and "uri" or alias .. ".uri"
  local cursor_sql
  if page.cursor then
    local timestamp, key = #values + 1, #values + 2
    values[timestamp], values[key] = page.cursor.t, page.cursor.u
    local operator = page.direction == "asc" and ">" or "<"
    cursor_sql = ranked_cursor_sql(values, page.cursor,
      "(sorted.sort_at, " .. uri .. ") " .. operator .. " (($" .. timestamp .. ")::timestamptz, $" .. key .. ")")
  end
  values[#values + 1] = page.limit + 1
  local ordering = page.direction == "asc" and "ASC" or "DESC"
  local page_order = " ORDER BY " .. ranked_order(rank) .. "sorted.sort_at " .. ordering .. ", " .. uri .. " " ..
    ordering .. " LIMIT $" .. #values
  local timestamp = "to_char(sorted.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp"
  local sql
  if page.include_total then
    -- Share only keys between count and page, fetching records after LIMIT.
    -- Bound each URI lookup even when a generic plan overestimates the page.
    -- The left join preserves the count even past the last record.
    local eligibility = page.count_if and ", " .. page.count_if .. " AS eligible" or ""
    local count_filter = page.count_if and " FILTER (WHERE eligible)" or ""
    -- A ranked page keeps each match's rank, joined as ranked.search_rank again
    -- for the shared order and cursor conditions.
    local rank_column = rank and ", " .. rank .. " AS search_rank" or ""
    local page_rows = rank and "sorted.*" or "*"
    local page_rank = rank and ", sorted.search_rank" or ""
    sql = "WITH matching AS (SELECT uri, " .. page.sort_key .. " AS sort_at" .. rank_column .. eligibility ..
      " FROM " .. candidates .. "), " ..
      "total AS (SELECT COUNT(*)" .. count_filter .. " AS total_count FROM matching), " ..
      "page AS (SELECT " .. page_rows .. " FROM matching AS sorted" .. ranked_join(rank and "sorted.search_rank") ..
      (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order .. ") " ..
      "SELECT item.uri, item.did, item.cid, item.indexed_at::text AS indexed_at, item.record::text AS record, " ..
      timestamp .. page_rank .. ", total.total_count FROM total LEFT JOIN (page AS sorted " ..
      "CROSS JOIN LATERAL (SELECT uri, did, cid, indexed_at, record FROM " .. visible_records() ..
      " WHERE uri = sorted.uri LIMIT 1) AS item) ON TRUE " ..
      "ORDER BY " .. (rank and "sorted.search_rank DESC, " or "") .. "sorted.sort_at " .. ordering .. ", sorted.uri " ..
      ordering
  else
    -- A top-N sort keeps only the page's rows, so carry the stored text along.
    sql = "SELECT " .. uri .. ", " .. alias .. ".did, " .. alias .. ".cid, " .. alias .. ".indexed_at::text AS indexed_at, " ..
      alias .. ".raw_record AS record, " .. timestamp .. ranked_column(rank) .. " FROM " .. candidates ..
      " CROSS JOIN LATERAL (SELECT " .. page.sort_key .. " AS sort_at) AS sorted" ..
      ranked_join(rank) .. (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order
  end
  local rows = page.query(sql, values)
  if not page.include_total then return rows end
  return counted_page_rows(rows, page.failure .. ": " .. (page.record_name or "record") .. " count unavailable")
end

-- Only project and hydrate rows after removing the lookahead.
local function query_record_page(page)
  local rows, count = record_page_rows(page)
  local next_cursor
  if #rows > page.limit then
    rows[#rows] = nil
    local last = rows[#rows]
    next_cursor = keyset_cursor_encode(page.direction, last, page.rank_sql ~= nil, page.signature)
  end
  return rows, next_cursor, count
end
