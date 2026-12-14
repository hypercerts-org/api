local function entity_follow_query_page(mode, identity, limit, cursor, direction, include_total, subject_filter)
  local filters, values = { "collection = " .. collection_literal(ENTITY_FOLLOW) }, { identity }
  if mode == "followers" then
    include_total = true
    filters[#filters + 1] = "record::jsonb->'subject'->>'uri' = $1"
  else
    filters[#filters + 1] = "did = $1"
  end

  local subject_uri = "record::jsonb->'subject'->>'uri'"
  local source = visible_records()
  local record, subject_column, eligibility = "record::text", "", ""
  if subject_filter then
    -- Parse each actor-scoped record once for ranking and subject validation.
    -- Keep the original text for the response and filter only representatives.
    source = "(SELECT uri, did, cid, indexed_at, created_at, record AS raw_record, record::jsonb AS record FROM " ..
      source .. " WHERE " .. table.concat(filters, " AND ") .. " OFFSET 0) AS candidates"
    filters = { "TRUE" }
    record = "raw_record"
    subject_column = subject_uri .. " AS subject_uri, "
    eligibility = " AND " .. subject_filter(values)
  end
  local cursor_filter = ""
  if cursor then
    values[#values + 1] = cursor.t
    local timestamp = "$" .. #values .. "::timestamptz"
    values[#values + 1] = cursor.u
    local uri = "$" .. #values
    local operator = direction == "asc" and ">" or "<"
    cursor_filter = " WHERE (sort_at, uri) " .. operator .. " (" .. timestamp .. ", " .. uri .. ")"
  end

  values[#values + 1] = limit + 1
  local ordering = direction == "asc" and "ASC" or "DESC"
  local ranked_follows = "ranked_follows AS (SELECT uri, did, cid, indexed_at::text AS indexed_at, " .. record ..
    " AS record, " .. subject_column .. "sorted.sort_at, ROW_NUMBER() OVER (PARTITION BY did, " .. subject_uri ..
    " ORDER BY sorted.sort_at ASC, uri ASC) AS relationship_rank FROM " .. source ..
    " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted WHERE " .. table.concat(filters, " AND ") .. ")"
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
    total_count = rows[1] and tonumber(rows[1].total_count)
    if not total_count or total_count < 0 or total_count > 9007199254740991 or total_count % 1 ~= 0 then
      error("EntityFollowQueryFailed: entity-follow count unavailable", 0)
    end
    if rows[1].uri == nil then rows = {} end
  end
  local more = #rows > limit
  if more then rows[#rows] = nil end

  local next_cursor
  if more then
    local last = rows[#rows]
    if not last or type(last.sort_timestamp) ~= "string" or type(last.uri) ~= "string" then
      error("EntityFollowQueryFailed: next-page cursor fields unavailable", 0)
    end
    next_cursor = cursor_encode({ v = 1, d = direction, t = last.sort_timestamp, u = last.uri })
  end
  return rows, next_cursor, total_count
end
