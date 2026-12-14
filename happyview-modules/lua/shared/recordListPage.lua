-- Profiles and organizations page by the same (createdAt, URI) tuple.
-- Leave projection and hydration to the caller, after removing the lookahead.
local function query_record_page(alias, where, values, limit, cursor, direction, include_total, count_error)
  local source = visible_records(alias)
  local sort_key = created_at_sort(alias)
  local filters = table.concat(where, " AND ")
  local cursor_sql
  if cursor then
    local marks = bind_values(values, { cursor.t, cursor.u })
    local operator = direction == "asc" and ">" or "<"
    cursor_sql = "(sorted.sort_at, uri) " .. operator .. " ((" .. marks[1] .. ")::timestamptz, " .. marks[2] .. ")"
  end
  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local page_order = " ORDER BY sorted.sort_at " .. ordering .. ", uri " .. ordering .. " LIMIT $" .. #values
  local timestamp = "to_char(sorted.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp"
  local sql
  if include_total then
    -- Share only keys between count and page, fetching records after LIMIT.
    -- Bound each URI lookup even when a generic plan overestimates the page.
    -- The left join preserves the count even past the last record.
    sql = "WITH matching AS (SELECT uri, " .. sort_key .. " AS sort_at FROM " .. source .. " WHERE " .. filters .. "), " ..
      "total AS (SELECT COUNT(*) AS total_count FROM matching), " ..
      "page AS (SELECT * FROM matching AS sorted" .. (cursor_sql and " WHERE " .. cursor_sql or "") .. page_order .. ") " ..
      "SELECT item.uri, item.did, item.cid, item.indexed_at::text AS indexed_at, item.record::text AS record, " ..
      timestamp .. ", total.total_count FROM total LEFT JOIN (page AS sorted " ..
      "CROSS JOIN LATERAL (SELECT uri, did, cid, indexed_at, record FROM " .. visible_records() ..
      " WHERE uri = sorted.uri LIMIT 1) AS item) ON TRUE " ..
      "ORDER BY sorted.sort_at " .. ordering .. ", sorted.uri " .. ordering
  else
    local prefix = alias and alias .. "." or ""
    local columns = prefix .. "uri, " .. prefix .. "did, " .. prefix .. "cid, " ..
      prefix .. "indexed_at::text AS indexed_at, " .. prefix .. "record::text AS record, "
    sql = "SELECT " .. columns .. timestamp .. " FROM " .. source .. " CROSS JOIN LATERAL (SELECT " ..
      sort_key .. " AS sort_at)" .. (alias and " AS sorted" or " sorted") .. " WHERE " .. filters ..
      (cursor_sql and " AND " .. cursor_sql or "") .. page_order
  end
  local rows = query(sql, values)
  local count
  if include_total then
    count = rows[1] and tonumber(rows[1].total_count)
    if not count or count < 0 or count > 9007199254740991 or count % 1 ~= 0 then
      error(count_error, 0)
    end
    if rows[1].uri == nil then rows = {} end
  end
  local next_cursor
  if #rows > limit then
    rows[#rows] = nil
    local last = rows[#rows]
    next_cursor = cursor_encode({ v = 1, d = direction, t = last.sort_timestamp, u = last.uri })
  end
  return rows, next_cursor, count
end
