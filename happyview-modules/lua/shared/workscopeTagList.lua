local function workscope_tag_filter_values(key)
  local supplied = query_string_values(params, key)
  if not supplied then return nil end
  return unique_query_values(supplied, function(did)
    if not valid_did(did) then
      invalid("each " .. key .. " value must be a valid DID; resolve handles to DIDs first")
    end
  end)
end

local function workscope_tag_list()
  keys_only(params, { uris = true, authors = true, sortDirection = true, limit = true, includeTotal = true, cursor = true })
  local authors = workscope_tag_filter_values("authors")
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, WORKSCOPE_TAG)

  local where, values = { "workscope_tag.collection = " .. collection_literal(WORKSCOPE_TAG) }, {}
  local uris = record_uri_values(params, WORKSCOPE_TAG)
  if uris then add_in(where, values, "workscope_tag.uri", uris) end
  if authors then add_in(where, values, "workscope_tag.did", authors) end
  local created_at = "workscope_tag.record::jsonb->>'createdAt'"
  local valid_zoned_created_at = created_at .. " ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$' AND " ..
    created_at .. " !~ '-00:00$' AND pg_input_is_valid(" .. created_at .. ", 'timestamp with time zone')"
  local indexed_at = "workscope_tag.indexed_at"
  local row_created_at = "workscope_tag.created_at"
  local function timestamp_fallback(column)
    return "CASE WHEN pg_input_is_valid(" .. column .. ", 'timestamp with time zone') THEN " .. column .. "::timestamptz END"
  end
  local sort_at = "COALESCE(CASE WHEN " .. valid_zoned_created_at .. " THEN (" .. created_at ..
    ")::timestamptz END, " .. timestamp_fallback(indexed_at) .. ", " .. timestamp_fallback(row_created_at) .. ")"
  local rows, next_cursor, total_count = query_record_page({
    query = workscope_tag_query, failure = "WorkscopeTagQueryFailed",
    alias = "workscope_tag", sort_key = sort_at, where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })

  local views = {}
  local authors_to_hydrate = {}
  for _, row in ipairs(rows) do
    local view = workscope_tag_view(row)
    views[#views + 1] = view
    authors_to_hydrate[#authors_to_hydrate + 1] = view.author
  end
  hydrate_actor_views(authors_to_hydrate, workscope_tag_query, record_view_omitting_indexed_at)

  return views, next_cursor, total_count
end
