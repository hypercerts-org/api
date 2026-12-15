local function evaluation_filter_values(key, format)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if format == "did" and not valid_did(item) then
      invalid("each " .. key .. " value must be a valid DID; resolve handles to DIDs first")
    elseif format == "at-uri" then
      local valid, collection = valid_record_uri(item)
      if not valid or not valid_nsid(collection) then
        invalid("each " .. key .. " value must be a full AT-URI with a DID authority and valid collection NSID")
      end
    end
  end)
end

local function bind_evaluation_values(values, items)
  local placeholders = {}
  for _, item in ipairs(items) do
    values[#values + 1] = item
    placeholders[#placeholders + 1] = "$" .. #values
  end
  return placeholders
end

local function evaluation_evaluator_match(values, dids)
  local marks = bind_evaluation_values(values, dids)
  local source = "CASE WHEN jsonb_typeof(evaluation.record::jsonb->'evaluators') = 'array' " ..
    "THEN evaluation.record::jsonb->'evaluators' ELSE '[]'::jsonb END"
  return "EXISTS (SELECT 1 FROM jsonb_array_elements(" .. source .. ") AS evaluator(value) " ..
    "WHERE evaluator.value->>'did' IN (" .. table.concat(marks, ", ") .. "))"
end

local function evaluation_list_filters(authors, evaluators, subjects)
  local where, values = { "evaluation.collection = " .. collection_literal(EVALUATION) }, {}
  local uris = record_uri_values(params, EVALUATION)
  if uris then add_in(where, values, "evaluation.uri", uris) end
  if authors then add_in(where, values, "evaluation.did", authors) end
  if evaluators then
    if #evaluators == 0 then
      where[#where + 1] = "FALSE"
    else
      where[#where + 1] = evaluation_evaluator_match(values, evaluators)
    end
  end
  -- hc_evaluation_subject_uri indexes this expression; keep it identical.
  if subjects then add_in(where, values, "evaluation.record::jsonb->'subject'->>'uri'", subjects) end
  return where, values
end

local function evaluation_list_scan_batch(rows, views, limit)
  local last_scanned, has_unscanned = nil, false
  for index = 1, math.min(#rows, limit) do
    local row = rows[index]
    last_scanned = row
    local view = evaluation_view(row, true)
    if view then views[#views + 1] = view end
    if #views == limit then
      has_unscanned = index < #rows
      break
    end
  end
  return last_scanned, #views == limit, has_unscanned
end

local function evaluation_list_query(authors, evaluators, subjects, limit, cursor, direction, include_total)
  local where, values = evaluation_list_filters(authors, evaluators, subjects)
  local views, next_cursor, total_count = {}, nil, nil
  -- Mirror evaluation_view's skip rules in the count only. Keep the scan
  -- and cursor positions identical whether or not a total was requested.
  local count_if = "jsonb_typeof(evaluation.record::jsonb) IN ('object', 'array') AND " ..
    "CASE WHEN jsonb_typeof(evaluation.record::jsonb->'evaluators') = 'array' THEN " ..
    "jsonb_array_length(evaluation.record::jsonb->'evaluators') <= " .. EVALUATOR_ARRAY_LIMIT .. " ELSE TRUE END"
  -- Bound work when many indexed rows are unrepresentable; the cursor lets callers continue.
  for batch = 1, 10 do
    local page_values = {}
    for i, value in ipairs(values) do page_values[i] = value end
    local rows, continuation, count = query_record_page({
      query = evaluation_query, failure = "EvaluationQueryFailed",
      alias = "evaluation", sort_key = created_at_sort("evaluation"), where = where, values = page_values,
      limit = limit, cursor = cursor, direction = direction, include_total = include_total and batch == 1,
      count_if = count_if,
    })
    if batch == 1 then total_count = count end
    local last_scanned, limit_reached, has_unscanned = evaluation_list_scan_batch(rows, views, limit)
    if not last_scanned then break end
    cursor = { t = last_scanned.sort_timestamp, u = last_scanned.uri }
    if limit_reached then
      if continuation or has_unscanned then
        next_cursor = cursor_encode({ v = 1, d = direction, t = cursor.t, u = cursor.u })
      end
      break
    end
    if not continuation then break end
    if batch == 10 then next_cursor = continuation end
  end
  hydrate_evaluation_views(views)
  return views, next_cursor, total_count
end

local function list_evaluations()
  keys_only(params, {
    uris = true,
    authors = true,
    evaluators = true,
    subjects = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })

  local authors = evaluation_filter_values("authors", "did")
  local evaluators = evaluation_filter_values("evaluators", "did")
  local subjects = evaluation_filter_values("subjects", "at-uri")
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local include_total = parse_include_total(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, EVALUATION)
  local evaluations, next_cursor, total_count = evaluation_list_query(
    authors, evaluators, subjects, limit, cursor, direction, include_total)

  local response = { evaluations = toarray(evaluations), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
