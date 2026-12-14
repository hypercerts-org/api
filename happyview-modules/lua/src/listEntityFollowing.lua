local function following_subject_filter(include_total)
  local supplied = query_string_values(params, "collectionTypes")
  if not supplied and not include_total then return nil end
  local types = supplied and unique_query_values(supplied, function(item)
    if #item == 0 or #item > 64 then invalid("collectionTypes entries must be 1–64 UTF-8 bytes") end
  end)
  return function(values)
    local where = { record_uri_predicate("subject_uri") }
    if types then
      values[#values + 1] = ENTITY_FOLLOW_COLLECTION
      local collection = "$" .. #values
      where[#where + 1] = "split_part(subject_uri, '/', 4) = " .. collection
      -- One current row per URI. Check only its type, not the follow's CID.
      local kind = "(SELECT target.record::jsonb->>'type' FROM " .. visible_records("target") ..
        " WHERE target.uri = subject_uri AND target.collection = " .. collection .. " LIMIT 1)"
      add_in(where, values, kind, types)
    end
    return table.concat(where, " AND ")
  end
end

local function list_entity_following_page(actor, limit, cursor, direction, include_total)
  local candidates, subjects_by_row = {}, {}
  local scan_cursor = cursor
  local scan_limit = limit + 1
  local subject_filter = following_subject_filter(include_total)
  local total_count

  while #candidates < limit + 1 do
    local batch, batch_cursor, count = entity_follow_query_page("following", actor, scan_limit, scan_cursor,
      direction, include_total and total_count == nil, subject_filter)
    total_count = total_count or count
    for _, row in ipairs(batch) do
      local uri, collection = entity_follow_subject_uri(row)
      if uri then
        candidates[#candidates + 1] = row
        subjects_by_row[row] = { uri = uri, collection = collection }
        if #candidates == limit + 1 then break end
      end
    end

    if #candidates == limit + 1 or not batch_cursor then break end
    scan_cursor = decode_record_cursor(batch_cursor, direction, ENTITY_FOLLOW)
  end

  local rows = {}
  for index = 1, math.min(limit, #candidates) do rows[index] = candidates[index] end

  local next_cursor
  if #candidates > limit then
    local last = rows[#rows]
    if not last or type(last.sort_timestamp) ~= "string" or type(last.uri) ~= "string" then
      error("EntityFollowQueryFailed: next-page cursor fields unavailable", 0)
    end
    next_cursor = cursor_encode({ v = 1, d = direction, t = last.sort_timestamp, u = last.uri })
  end
  return rows, next_cursor, subjects_by_row, total_count
end

local function list_entity_following()
  keys_only(params, { actor = true, sortDirection = true, limit = true, cursor = true,
    includeTotal = true, collectionTypes = true }, "unknown query parameter: ")
  local actor = scalar(params, "actor")
  if not actor or not valid_did(actor) then invalid("actor must be a valid DID") end

  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, ENTITY_FOLLOW)
  local rows, next_cursor, subjects_by_row, total_count = list_entity_following_page(actor, limit, cursor,
    direction, parse_include_total(params))
  local response = { entities = toarray(entity_follow_resolve_entities(rows, subjects_by_row)), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return list_entity_following()
end
