local COLLECTION = VOCAB_TAG

local function query(sql, values)
  local ok, result = pcall(db.raw, sql, values)
  if not ok then error("VocabTagQueryFailed: vocabulary tag or publisher query failed", 0) end
  return result
end

-- Not query_string_values: its shape error is "authors must be repeated string values"
-- (the shared parser says "must use repeated query values"), and the result is sorted
-- because the author list is part of the cursor signature.
local function parse_authors(value)
  if value == nil then return nil end
  local supplied = {}
  if type(value) == "string" then
    supplied[1] = value
  elseif type(value) == "table" then
    local count = 0
    for key in pairs(value) do
      if type(key) ~= "number" or key < 1 or key % 1 ~= 0 then
        invalid("authors must be repeated string values")
      end
      count = count + 1
    end
    if count ~= #value then invalid("authors must be repeated string values") end
    for i = 1, #value do
      if type(value[i]) ~= "string" then invalid("authors entries must be strings") end
      supplied[#supplied + 1] = value[i]
    end
  else
    invalid("authors must be a string or repeated string parameter")
  end
  if #supplied > 100 then invalid("authors accepts at most 100 values") end

  local unique, seen = {}, {}
  for _, author in ipairs(supplied) do
    if not valid_did(author) then invalid("each authors value must be a valid DID") end
    if not seen[author] then
      seen[author] = true
      unique[#unique + 1] = author
    end
  end
  if #unique == 0 then return nil end
  table.sort(unique)
  return unique
end

local function add_authors_filter(where, values, authors)
  if not authors then return end
  local placeholders = {}
  for _, author in ipairs(authors) do
    values[#values + 1] = author
    placeholders[#placeholders + 1] = "$" .. #values
  end
  where[#where + 1] = "did IN (" .. table.concat(placeholders, ",") .. ")"
end

local function filter_signature(authors, uris)
  local signature = table.concat(authors or {}, ",")
  if not uris then return signature end
  -- Keep old cursors intact and avoid echoing up to 100 URIs in the URL.
  -- FNV-1a detects accidental filter changes; it is not an authorization check.
  table.sort(uris)
  local keys = table.concat(uris, ",")
  local hash = 0xcbf29ce484222325
  for i = 1, #keys do hash = (hash ~ keys:byte(i)) * 0x100000001b3 end
  return signature .. "|" .. string.format("%016x", hash)
end

local function decode_vocab_tag_cursor(token, direction, signature)
  if not token then return nil end
  if #token % 2 ~= 0 or token:find("[^0-9a-f]") then invalid("cursor is malformed") end
  local decoded = token:gsub("..", function(pair) return string.char(tonumber(pair, 16)) end)
  local ok, value = pcall(json.decode, decoded)
  if not ok or type(value) ~= "table" or value.v ~= 1 or value.d ~= direction
    or type(value.f) ~= "string" or value.f ~= signature
    or type(value.t) ~= "string" or type(value.u) ~= "string" then
    invalid("cursor is malformed or belongs to different query parameters")
  end
  for key in pairs(value) do
    if key ~= "v" and key ~= "d" and key ~= "f" and key ~= "t" and key ~= "u" then
      invalid("cursor is malformed")
    end
  end
  if not valid_datetime(value.t) then invalid("cursor is malformed") end
  if not valid_vocab_tag_uri(value.u) then invalid("cursor is malformed") end
  return value
end

local function list_vocab_tags(authors, uris, limit, cursor, direction, include_total, signature)
  if db.backend() ~= "postgres" then
    error("VocabTagQueryFailed: vocabulary tag API requires PostgreSQL", 0)
  end

  local where, values = { "collection = " .. collection_literal(COLLECTION) }, {}
  if uris then add_in(where, values, "uri", uris) end
  add_authors_filter(where, values, authors)
  local rows, next_cursor, total_count = query_record_page({
    query = query, failure = "VocabTagQueryFailed",
    sort_key = created_at_sort(), where = where, values = values,
    limit = limit, cursor = cursor, direction = direction, include_total = include_total,
    signature = signature,
  })

  local views, authors_to_hydrate = {}, {}
  for _, row in ipairs(rows) do
    local view = record_view(row)
    if row.indexed_at == nil then view.indexedAt = json.decode("null") end
    view.author = { did = view.did }
    views[#views + 1] = view
    authors_to_hydrate[#authors_to_hydrate + 1] = view.author
  end
  hydrate_actor_views(authors_to_hydrate, query, record_view_omitting_indexed_at)

  return views, next_cursor, total_count
end

local function handle_list_vocab_tags()
  keys_only(params, { uris = true, authors = true, sortDirection = true, limit = true, includeTotal = true, cursor = true })
  local authors = parse_authors(params.authors)
  local uris = record_uri_values(params, COLLECTION)
  local signature = filter_signature(authors, uris)
  local limit = parse_list_limit(params)
  local include_total = parse_include_total(params)
  local direction = parse_sort_direction(params)
  local cursor = decode_vocab_tag_cursor(scalar(params, "cursor"), direction, signature)
  local views, next_cursor, total_count = list_vocab_tags(authors, uris, limit, cursor, direction, include_total, signature)
  local response = { vocabTags = toarray(views), totalCount = total_count }
  if next_cursor then response.cursor = next_cursor end
  return response
end

function handle()
  return handle_list_vocab_tags()
end
