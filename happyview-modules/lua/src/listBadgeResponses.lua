local RESPONSE = "app.certified.badge.response"
local AWARD = "app.certified.badge.award"

local function valid_badge_response_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == RESPONSE
end

local function valid_badge_award_uri(value)
  local valid, collection = valid_record_uri(value)
  return valid and collection == AWARD
end

local function query(sql, values)
  if db.backend() ~= "postgres" then
    error("BadgeResponseQueryFailed: badge response API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("BadgeResponseQueryFailed: badge response query failed", 0) end
  return result
end

local function list_badge_responses(badge_award, limit, cursor, direction)
  -- Keep the fixed collection literal so generic plans can use its partial index.
  local where, values = { "response.collection = '" .. RESPONSE .. "'" }, {}
  local uris = record_uri_values(params, RESPONSE)
  if uris then add_in(where, values, "response.uri", uris) end
  if badge_award then
    values[#values + 1] = badge_award
    where[#where + 1] = "response.record::jsonb->'badgeAward'->>'uri' = $" .. #values
  end
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "BadgeResponseQueryFailed",
    alias = "response", sort_key = created_at_sort("response"), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = parse_include_total(params),
  })
  local views, authors = {}, {}
  for _, row in ipairs(rows) do
    local view = record_view(row)
    view.indexedAt = row.indexed_at or NULL
    view.author = { did = view.did }
    views[#views + 1] = view
    authors[#authors + 1] = view.author
  end
  hydrate_actor_views(authors, query)
  for _, author in ipairs(authors) do
    if author.profile ~= NULL then
      author.profile.indexedAt = author.profile.indexedAt or NULL
    end
    if author.organization ~= NULL then
      author.organization.indexedAt = author.organization.indexedAt or NULL
    end
  end
  return views, next_cursor, total_count
end

local function handle_list_badge_responses()
  keys_only(params, { uris = true, badgeAward = true, sortDirection = true, limit = true, includeTotal = true, cursor = true })
  local badge_award = scalar(params, "badgeAward")
  if badge_award and not valid_badge_award_uri(badge_award) then
    invalid("badgeAward must be a full app.certified.badge.award AT-URI with a DID authority")
  end
  local limit = parse_list_limit(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_record_cursor(scalar(params, "cursor"), direction, valid_badge_response_uri)
  local views, next_cursor, total_count = list_badge_responses(badge_award, limit, cursor, direction)
  local result = { badgeResponses = toarray(views), totalCount = total_count }
  if next_cursor then result.cursor = next_cursor end
  return result
end

function handle()
  return handle_list_badge_responses()
end
