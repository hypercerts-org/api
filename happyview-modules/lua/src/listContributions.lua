local function contribution_authors()
  local supplied = query_string_values(params, "authors")
  if not supplied then return nil end
  return unique_query_values(supplied, function(did)
    if not valid_did(did) then invalid("each authors value must be a valid DID; resolve handles to DIDs first") end
  end)
end

local function contribution_sort_key()
  local created = "contribution.record::jsonb->>'createdAt'"
  local zoned = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$"
  return "CASE WHEN jsonb_typeof(contribution.record::jsonb->'createdAt') = 'string' AND " .. created .. " ~ '" .. zoned
    .. "' AND " .. created .. " !~ '-00:00$' AND pg_input_is_valid(" .. created .. ", 'timestamptz') THEN (" .. created
    .. ")::timestamptz ELSE COALESCE(contribution.indexed_at::timestamptz, contribution.created_at::timestamptz, 'epoch'::timestamptz) END"
end

local function query_contributions(authors, limit, cursor, direction)
  local where, values = { "contribution.collection = " .. collection_literal(CONTRIBUTION) }, {}
  local uris = record_uri_values(params, CONTRIBUTION)
  if uris then add_in(where, values, "contribution.uri", uris) end
  if authors then add_in(where, values, "contribution.did", authors) end
  local rows, next_cursor, total_count = query_record_page({
    query = contribution_query, failure = "ContributionQueryFailed",
    alias = "contribution", sort_key = contribution_sort_key(), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })

  local contributions = {}
  for _, row in ipairs(rows) do contributions[#contributions + 1] = contribution_view(row) end
  return contributions, next_cursor, total_count
end

function handle()
  keys_only(params, { uris = true, authors = true, sortDirection = true, limit = true, includeTotal = true, cursor = true })
  local authors = contribution_authors()
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_contribution_uri)
  local contributions, next_cursor, total_count = query_contributions(authors, limit, cursor, direction)
  local response = { contributions = toarray(contributions), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end
