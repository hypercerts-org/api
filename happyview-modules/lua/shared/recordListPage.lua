-- Standard record lists use the same (timestamp, URI) keyset. The caller
-- supplies its filters, timestamp fallback and error-mapping query function.
-- page.rank_sql, for searches sorted by relevance, puts a rank ahead of the
-- keyset (see rankedKeyset.lua); counted pages are never ranked.
local function record_page_rows(page)
  if page.include_total and page.rank_sql then
    error(page.failure .. ": a ranked page cannot be counted", 0)
  end
  local rank = page.rank_sql
  local source = visible_records(page.alias)
  local prefix = page.alias and page.alias .. "." or ""
  local filters = table.concat(page.where, " AND ")
  local values = page.values
  local uri = page.include_total and "uri" or prefix .. "uri"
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
    -- Parse record once per match for the timestamp and eligibility checks.
    -- OFFSET 0 prevents PostgreSQL from inlining the cast at every use.
    local candidates = "(SELECT uri, indexed_at, created_at, record::jsonb AS record FROM " ..
      source .. " WHERE " .. filters .. " OFFSET 0) AS " .. (page.alias or "candidate")
    sql = "WITH matching AS (SELECT uri, " .. page.sort_key .. " AS sort_at" .. eligibility ..
      " FROM " .. candidates .. "), " ..
      "total AS (SELECT COUNT(*)" .. count_filter .. " AS total_count FROM matching), " ..
      "page AS (SELECT * FROM matching AS sorted" .. (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order .. ") " ..
      "SELECT item.uri, item.did, item.cid, item.indexed_at::text AS indexed_at, item.record::text AS record, " ..
      timestamp .. ", total.total_count FROM total LEFT JOIN (page AS sorted " ..
      "CROSS JOIN LATERAL (SELECT uri, did, cid, indexed_at, record FROM " .. visible_records() ..
      " WHERE uri = sorted.uri LIMIT 1) AS item) ON TRUE " ..
      "ORDER BY sorted.sort_at " .. ordering .. ", sorted.uri " .. ordering
  else
    local columns = prefix .. "uri, " .. prefix .. "did, " .. prefix .. "cid, " ..
      prefix .. "indexed_at::text AS indexed_at, " .. prefix .. "record::text AS record, "
    sql = "SELECT " .. columns .. timestamp .. ranked_column(rank) .. " FROM " .. source .. " CROSS JOIN LATERAL (SELECT " ..
      page.sort_key .. " AS sort_at)" .. (page.alias and " AS sorted" or " sorted") .. ranked_join(rank) .. " WHERE " .. filters ..
      (cursor_sql and " AND " .. cursor_sql or "") .. page_order
  end
  local rows = page.query(sql, values)
  if not page.include_total then return rows end
  local count = rows[1] and tonumber(rows[1].total_count)
  if not count or count < 0 or count > 9007199254740991 or count % 1 ~= 0 then
    error(page.failure .. ": record count unavailable", 0)
  end
  if rows[1].uri == nil then rows = {} end
  return rows, count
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
