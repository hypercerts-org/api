local function collection_filter_values(key, kind)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(item)
    if kind == "did" and not valid_did(item) then
      invalid("each authors value must be a valid DID; resolve handles to DIDs first")
    elseif kind == "recordUri" then
      if not valid_bounded_record_uri(item) then
        invalid("each " .. key .. " value must be a full AT-URI with a DID authority")
      end
    elseif kind == "tagUri" then
      local valid, collection = valid_bounded_record_uri(item)
      if not valid or collection ~= "org.hypercerts.vocab.tag" then
        invalid("each tagUris value must be a full org.hypercerts.vocab.tag AT-URI with a DID authority")
      end
    elseif kind == "type" and #item > 64 then
      invalid("types entries must be at most 64 UTF-8 bytes")
    end
  end)
end

local function collection_bind_values(values, items)
  local placeholders = {}
  for _, item in ipairs(items) do
    values[#values + 1] = item
    placeholders[#placeholders + 1] = "$" .. #values
  end
  return placeholders
end

local function collection_list_filters(filters, search)
  local where, values = { "collection.collection = " .. collection_literal(COLLECTION) }, {}

  if filters.authors then add_in(where, values, "collection.did", filters.authors) end
  add_organization_record_filter(where, filters.hasOrganizationRecord, "collection.did")
  if filters.types then add_in(where, values, "collection.record::jsonb->>'type'", filters.types) end
  if filters.uris then add_in(where, values, "collection.uri", filters.uris) end
  if filters.itemUris then
    if #filters.itemUris == 0 then
      where[#where + 1] = "FALSE"
    else
      local item_marks = collection_bind_values(values, filters.itemUris)
      where[#where + 1] = "EXISTS (SELECT 1 FROM jsonb_array_elements(" ..
        "CASE WHEN jsonb_typeof(collection.record::jsonb->'items') = 'array' " ..
        "THEN collection.record::jsonb->'items' ELSE '[]'::jsonb END) AS item(value) " ..
        "WHERE item.value->'itemIdentifier'->>'uri' IN (" .. table.concat(item_marks, ", ") .. "))"
    end
  end
  if filters.tagUris then
    for _, tag_uri in ipairs(filters.tagUris) do
      values[#values + 1] = tag_uri
      local tag_parameter = "$" .. #values
      where[#where + 1] = "EXISTS (SELECT 1 FROM jsonb_array_elements(" ..
        "CASE WHEN jsonb_typeof(collection.record::jsonb->'tags') = 'array' " ..
        "THEN collection.record::jsonb->'tags' ELSE '[]'::jsonb END) AS tag(value) " ..
        "WHERE tag.value->>'uri' = " .. tag_parameter .. ")"
    end
  end
  add_record_text_search(where, values, "collection", search)
  return where, values
end

local function collection_list_query(filters, search, limit, cursor, direction, include_total)
  local where, values = collection_list_filters(filters, search)
  local rank_sql = search_rank_for(filters.sortBy, values, search, { "collection.record::jsonb->>'title'" })
  local rows, next_cursor, total_count = query_record_page({
    query = collection_query, failure = "CollectionQueryFailed", record_name = "collection", alias = "collection",
    sort_key = created_at_sort("collection"), rank_sql = rank_sql, where = where, values = values, limit = limit,
    cursor = cursor, direction = direction, include_total = include_total,
  })
  local views = {}
  for _, row in ipairs(rows) do views[#views + 1] = collection_view(row) end
  -- A malformed sidecar reference must not discard a collection page or its cursor.
  collection_hydrate(views, true)
  return views, next_cursor, total_count
end

local function collection_list_response(search_enabled)
  local allowed = {
    authors = true,
    hasOrganizationRecord = true,
    types = true,
    uris = true,
    itemUris = true,
    tagUris = true,
    sortDirection = true,
    limit = true,
    cursor = true,
  }
  if search_enabled then
    allowed.search = true
    allowed.sortBy = true
  else
    allowed.includeTotal = true
  end
  keys_only(params, allowed, "unknown query parameter: ")

  local authors = collection_filter_values("authors", "did")
  local has_organization_record = parse_optional_flag(params, "hasOrganizationRecord")
  local types = collection_filter_values("types", "type")
  local uris = record_uri_values(params, COLLECTION)
  local item_uris = collection_filter_values("itemUris", "recordUri")
  local tag_uris = collection_filter_values("tagUris", "tagUri")
  local search
  if search_enabled then
    search = scalar(params, "search")
    if search == nil then invalid("search is required") end
    search = search:match("^%s*(.-)%s*$")
    if search == "" then search = nil end
  end
  local include_total = false
  if not search_enabled then include_total = parse_include_total(params) end
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local sort_by = search_enabled and parse_search_sort(params) or "createdAt"
  local cursor = decode_keyset_cursor(scalar(params, "cursor"), direction, sort_by == "relevance", COLLECTION)
  local collections, next_cursor, total_count = collection_list_query({
    authors = authors,
    hasOrganizationRecord = has_organization_record,
    types = types,
    uris = uris,
    itemUris = item_uris,
    tagUris = tag_uris,
    sortBy = sort_by,
  }, search, limit, cursor, direction, include_total)
  local response = { collections = toarray(collections) }
  if next_cursor then response.cursor = next_cursor end
  if include_total then response.totalCount = total_count end
  return response
end
