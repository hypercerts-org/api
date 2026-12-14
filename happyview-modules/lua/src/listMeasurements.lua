local function measurement_filter_values(key, format)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if format == "did" and not valid_did(item) then
      invalid("each " .. key .. " value must be a valid DID")
    elseif format == "at-uri" then
      local valid, collection = valid_record_uri(item)
      if not valid or not valid_nsid(collection) then
        invalid("each " .. key .. " value must be a full AT-URI with a DID authority and valid collection NSID")
      end
    end
  end)
end

local function measurement_list_query(authors, subjects, limit, cursor, direction)
  local where, values = { "measurement.collection = " .. collection_literal(MEASUREMENT) }, {}
  local uris = record_uri_values(params, MEASUREMENT)
  if uris then add_in(where, values, "measurement.uri", uris) end
  if authors then add_in(where, values, "measurement.did", authors) end
  if subjects then
    if #subjects == 0 then
      where[#where + 1] = "FALSE"
    else
      local source = "CASE WHEN jsonb_typeof(measurement.record::jsonb->'subjects') = 'array' " ..
        "THEN measurement.record::jsonb->'subjects' ELSE '[]'::jsonb END"
      local placeholders = bind_values(values, subjects)
      where[#where + 1] = "EXISTS (SELECT 1 FROM jsonb_array_elements(" .. source .. ") AS subject(value) " ..
        "WHERE subject.value->>'uri' IN (" .. table.concat(placeholders, ", ") .. "))"
    end
  end

  local rows, next_cursor, total_count = query_record_page({
    query = measurement_query, failure = "MeasurementQueryFailed",
    alias = "measurement", sort_key = created_at_sort("measurement"), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })

  local measurements = {}
  for _, row in ipairs(rows) do measurements[#measurements + 1] = measurement_view(row) end

  hydrate_measurement_views(measurements)
  return measurements, next_cursor, total_count
end

function handle()
  keys_only(params, {
    uris = true,
    authors = true,
    subjects = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })

  local authors = measurement_filter_values("authors", "did")
  local subjects = measurement_filter_values("subjects", "at-uri")
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, MEASUREMENT)
  local measurements, next_cursor, total_count = measurement_list_query(authors, subjects, limit, cursor, direction)

  local response = { measurements = toarray(measurements), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
