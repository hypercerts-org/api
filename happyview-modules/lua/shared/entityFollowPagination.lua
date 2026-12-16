local function entity_follow_query_page(mode, identity, limit, cursor, direction, include_total, subject_filter)
  local filters, values = { "collection = " .. collection_literal(ENTITY_FOLLOW) }, { identity }
  if mode == "followers" then
    include_total = true
    filters[#filters + 1] = "record::jsonb->'subject'->>'uri' = $1"
  else
    filters[#filters + 1] = "did = $1"
  end

  local subject_uri = "record::jsonb->'subject'->>'uri'"
  local source = parsed_records(visible_records(), table.concat(filters, " AND "), "candidates")
  local subject_column, eligibility = "", ""
  if subject_filter then
    -- Filter only representatives on their parsed subject.
    subject_column = subject_uri .. " AS subject_uri, "
    eligibility = " AND " .. subject_filter(values)
  end
  local after = keyset_after_sql(values, cursor, direction)
  local cursor_filter = after and " WHERE " .. after or ""

  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local ranked_follows = "ranked_follows AS (SELECT uri, did, cid, indexed_at::text AS indexed_at, raw_record AS record, " ..
    subject_column .. "sorted.sort_at, ROW_NUMBER() OVER (PARTITION BY did, " .. subject_uri ..
    " ORDER BY sorted.sort_at ASC, uri ASC) AS relationship_rank FROM " .. source ..
    " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted)"
  local representatives = "representatives AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM ranked_follows WHERE relationship_rank = 1" .. eligibility .. ")"
  local page = "page AS (SELECT uri, did, cid, indexed_at, record, sort_at FROM representatives" .. cursor_filter .. " ORDER BY sort_at " .. ordering .. ", uri " .. ordering .. " LIMIT $" .. #values .. ")"
  local sql
  if include_total then
    sql = "WITH " .. ranked_follows .. ", " .. representatives .. ", total AS (SELECT COUNT(*) AS total_count FROM representatives), " .. page .. " " ..
      "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, total.total_count, to_char(page.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp FROM total LEFT JOIN page ON TRUE ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  else
    sql = "WITH " .. ranked_follows .. ", " .. representatives .. ", " .. page .. " " ..
      "SELECT page.uri, page.did, page.cid, page.indexed_at, page.record, to_char(page.sort_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS sort_timestamp FROM page ORDER BY page.sort_at " .. ordering .. ", page.uri " .. ordering
  end
  local rows = entity_follow_query(sql, values)
  local total_count
  if include_total then
    rows, total_count = counted_page_rows(rows, "EntityFollowQueryFailed: entity-follow count unavailable")
  end
  local more = #rows > limit
  if more then rows[#rows] = nil end

  local next_cursor
  if more then next_cursor = next_page_cursor(direction, rows[#rows], "EntityFollowQueryFailed") end
  return rows, next_cursor, total_count
end
