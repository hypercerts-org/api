local function attachment_filter_values(params, key, validate, description)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if validate and not validate(item) then invalid("each " .. key .. " value must be " .. description) end
  end)
end

local function query_attachments(filters, limit, cursor, direction)
  local where, values = { "attachment.collection = " .. collection_literal(ATTACHMENT_COLLECTION) }, {}
  if filters.authors then add_in(where, values, "attachment.did", filters.authors) end
  if filters.uris then add_in(where, values, "attachment.uri", filters.uris) end
  if filters.subjects then
    -- hc_attachment_subjects indexes this array expression; keep it identical.
    add_array_contains_any(where, values, "attachment.record::jsonb->'subjects'", { "uri" }, filters.subjects)
  end
  if filters.content_types then
    add_in(where, values, "attachment.record::jsonb->>'contentType'", filters.content_types)
  end

  local rows, next_cursor, total_count = query_record_page({
    query = attachment_query, failure = "AttachmentQueryFailed",
    alias = "attachment", sort_key = created_at_sort("attachment"), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })

  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = attachment_view(row) end
  hydrate_attachment_views(views)

  return views, next_cursor, total_count
end

local function list_attachments()
  keys_only(params, {
    authors = true,
    uris = true,
    subjects = true,
    contentTypes = true,
    sortDirection = true,
    limit = true,
    includeTotal = true,
    cursor = true,
  })
  local authors = attachment_filter_values(params, "authors", valid_did, "valid DIDs")
  local uris = record_uri_values(params, ATTACHMENT_COLLECTION)
  local subjects = attachment_filter_values(params, "subjects", function(value)
    return valid_record_uri(value)
  end, "full AT-URIs with DID authorities")
  local content_types = attachment_filter_values(params, "contentTypes")
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_attachment_uri)
  local attachments, next_cursor, total_count = query_attachments({
    authors = authors,
    uris = uris,
    subjects = subjects,
    content_types = content_types,
  }, limit, cursor, direction)
  local response = { attachments = toarray(attachments), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
