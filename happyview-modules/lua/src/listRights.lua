local RIGHTS = "org.hypercerts.claim.rights"

local function rights_list_run_query(sql, values)
  if db.backend() ~= "postgres" then error("RightsQueryFailed: rights API requires PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then error("RightsQueryFailed: rights lookup failed", 0) end
  return result
end

local function rights_list_query(authors, limit, cursor, direction)
  local where, values = { "rights.collection = " .. collection_literal(RIGHTS) }, {}
  local uris = record_uri_values(params, RIGHTS)
  if uris then add_in(where, values, "rights.uri", uris) end

  if authors then add_in(where, values, "rights.did", authors) end

  local rows, next_cursor, total_count = query_record_page({
    query = rights_list_run_query, failure = "RightsQueryFailed",
    alias = "rights", sort_key = created_at_sort("rights"), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })

  local views, authors_to_hydrate = {}, {}
  for _, row in ipairs(rows) do
    local view = record_view(row)
    view.author = { did = view.did }
    views[#views + 1] = view
    authors_to_hydrate[#authors_to_hydrate + 1] = view.author
  end
  hydrate_actor_views(authors_to_hydrate, rights_list_run_query)

  return views, next_cursor, total_count
end

local function rights_list_response()
  keys_only(params, { uris = true, authors = true, sortDirection = true, limit = true, includeTotal = true, cursor = true })
  local authors = query_string_values(params, "authors")
  authors = authors and unique_query_values(authors, function(did)
    if not valid_did(did) then invalid("each authors value must be a valid DID") end
  end)
  local direction = parse_sort_direction(params)
  local limit = parse_list_limit(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, RIGHTS)
  local rights, next_cursor, total_count = rights_list_query(authors, limit, cursor, direction)
  local response = { rights = toarray(rights), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return rights_list_response()
end
