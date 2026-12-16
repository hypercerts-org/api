local function valid_cursor_timestamp(value)
  if type(value) ~= "string" or #value ~= 27
    or not value:match("^%d%d%d%d%-%d%d%-%d%dT%d%d:%d%d:%d%d%.%d%d%d%d%d%dZ$") then
    return false
  end
  return valid_datetime(value)
end

local function acknowledgement_filter_values(key, format)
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

local function acknowledgement_sort_expression()
  local created = "acknowledgement.record::jsonb->>'createdAt'"
  local pattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$"
  local record_timestamp = "CASE WHEN jsonb_typeof(acknowledgement.record::jsonb->'createdAt') = 'string' AND " .. created ..
    " ~ '" .. pattern .. "' AND " .. created .. " !~ '-00:00$' AND pg_input_is_valid(" .. created ..
    ", 'timestamptz') THEN (" .. created .. ")::timestamptz ELSE NULL END"
  return "COALESCE(" .. record_timestamp .. ", acknowledgement.indexed_at::timestamptz, " ..
    "acknowledgement.created_at::timestamptz)"
end

local function acknowledgement_list_query(authors, subjects, limit, cursor, direction)
  local where, values = { "acknowledgement.collection = " .. collection_literal(ACKNOWLEDGEMENT) }, {}
  local uris = record_uri_values(params, ACKNOWLEDGEMENT)
  if uris then add_in(where, values, "acknowledgement.uri", uris) end
  if authors then add_in(where, values, "acknowledgement.did", authors) end
  -- hc_acknowledgement_subject_uri indexes this expression; keep it identical.
  if subjects then add_in(where, values, "acknowledgement.record::jsonb->'subject'->>'uri'", subjects) end

  return query_record_page({
    query = acknowledgement_query, failure = "AcknowledgementQueryFailed",
    alias = "acknowledgement", sort_key = acknowledgement_sort_expression(), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })
end

local function list_acknowledgements()
  keys_only(params, {
    uris = true,
    authors = true,
    subjects = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })
  local authors = acknowledgement_filter_values("authors", "did")
  local subjects = acknowledgement_filter_values("subjects", "at-uri")
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, ACKNOWLEDGEMENT, valid_cursor_timestamp)
  local rows, next_cursor, total_count = acknowledgement_list_query(authors, subjects, limit, cursor, direction)
  local acknowledgements = {}
  for index = 1, #rows do
    acknowledgements[#acknowledgements + 1] = record_view(rows[index])
  end
  if #acknowledgements > 0 then hydrate_acknowledgement_authors(acknowledgements) end

  local response = { acknowledgements = toarray(acknowledgements), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
