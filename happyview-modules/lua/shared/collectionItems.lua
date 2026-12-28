local ITEM_COLLECTION = "org.hypercerts.collection"
local ITEM_ACTIVITY = "org.hypercerts.claim.activity"
local ITEM_FEATURE = "org.hypercerts.entity.feature"
local ITEM_NULL = json.decode("null")

local function collection_items_cursor_decode(token, collection_uri)
  if token == nil then return nil end
  local decoded = decode_hex_cursor_token(token)
  local ok, value = pcall(json.decode, decoded)
  if not ok or type(value) ~= "table" or value.v ~= 1 or value.u ~= collection_uri
    or type(value.i) ~= "number" or value.i < 1 or value.i % 1 ~= 0 then
    invalid("cursor is malformed or belongs to another collection")
  end
  for key in pairs(value) do
    if key ~= "v" and key ~= "u" and key ~= "i" then invalid("cursor is malformed") end
  end
  return value
end

local function collection_items_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

-- Match embedded item references by AT-URI: HappyView indexes only the current
-- version at each URI, while itemIdentifier retains the pinned CID.
local function collection_items_load_by_uri(collection, uris)
  local rows_by_uri = {}
  for first = 1, #uris, 300 do
    local values, placeholders = {}, {}
    local last = math.min(first + 299, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = collection_items_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function collection_items_feature_view(row)
  return feature_projection_view(row)
end

local function collection_items_hydrate_features(views)
  return feature_projection_hydrate(views)
end

local function collection_items_summary(row)
  local record = json.decode(row.record)
  local view = {
    ["$type"] = "org.hypercerts.collection.listCollectionItems#collectionSummaryView",
    uri = row.uri,
    cid = row.cid,
    did = row.did,
    title = record.title,
  }
  if record.type ~= nil then view.type = record.type end
  if record.shortDescription ~= nil then view.shortDescription = record.shortDescription end
  return view
end

local function collection_items_resolve(items)
  local uris = {
    [ITEM_ACTIVITY] = {},
    [ITEM_COLLECTION] = {},
    [ITEM_FEATURE] = {},
  }
  local seen = { [ITEM_ACTIVITY] = {}, [ITEM_COLLECTION] = {}, [ITEM_FEATURE] = {} }
  for _, item in ipairs(items) do
    local source = item.itemIdentifier
    if type(source) ~= "table" or type(source.uri) ~= "string" or type(source.cid) ~= "string" then
      error("CollectionQueryFailed: indexed collection item has an invalid strong reference", 0)
    end
    local valid, target_collection = valid_record_uri(source.uri)
    if valid and uris[target_collection] and not seen[target_collection][source.uri] then
      seen[target_collection][source.uri] = true
      uris[target_collection][#uris[target_collection] + 1] = source.uri
    end
  end

  local activity_rows = collection_items_load_by_uri(ITEM_ACTIVITY, uris[ITEM_ACTIVITY])
  local collection_rows = collection_items_load_by_uri(ITEM_COLLECTION, uris[ITEM_COLLECTION])
  local feature_rows = collection_items_load_by_uri(ITEM_FEATURE, uris[ITEM_FEATURE])

  local activities, activity_views = {}, {}
  for uri, row in pairs(activity_rows) do
    local view = activity_projection_view(row)
    activities[uri] = view
    activity_views[#activity_views + 1] = view
  end
  activity_projection_hydrate_views(activity_views)
  for _, view in ipairs(activity_views) do
    view["$type"] = "org.hypercerts.claim.getActivity#activityView"
  end

  local features, feature_views = {}, {}
  for uri, row in pairs(feature_rows) do
    local view = collection_items_feature_view(row)
    features[uri] = view
    feature_views[#feature_views + 1] = view
  end
  collection_items_hydrate_features(feature_views)

  local resolved = {}
  for uri, view in pairs(activities) do resolved[uri] = view end
  for uri, row in pairs(collection_rows) do resolved[uri] = collection_items_summary(row) end
  for uri, view in pairs(features) do resolved[uri] = view end
  return resolved
end

local function collection_items_response()
  keys_only(params, { collection = true, limit = true, cursor = true }, "unknown query parameter: ")
  local collection_uri = scalar(params, "collection")
  local valid, collection = valid_record_uri(collection_uri)
  if not collection_uri or not valid or collection ~= ITEM_COLLECTION then
    invalid("collection must be a full org.hypercerts.collection AT-URI with a DID authority")
  end
  local limit = parse_list_limit(params)
  local cursor = collection_items_cursor_decode(scalar(params, "cursor"), collection_uri)

  local collection_rows = collection_items_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(ITEM_COLLECTION) .. " AND uri = $1 LIMIT 1",
    { collection_uri })
  if #collection_rows == 0 then error("RecordNotFound: collection record is not indexed", 0) end

  local record = json.decode(collection_rows[1].record)
  local source_items = record.items
  if source_items == nil then source_items = {} end
  if source_items == ITEM_NULL or type(source_items) ~= "table" then
    error("CollectionQueryFailed: indexed collection items are not an array", 0)
  end

  local finish = cursor and cursor.i or 0
  local page, page_sources = {}, {}
  while finish < #source_items and #page < limit do
    finish = finish + 1
    local source = source_items[finish]
    local reference = type(source) == "table" and source.itemIdentifier
    local usable = type(reference) == "table" and type(reference.cid) == "string" and #reference.cid > 0
      and valid_record_uri(reference.uri)
    if usable then
      local item = {}
      for key, value in pairs(source) do item[key] = value end
      -- The source may name its own type (#item); this is a view of it.
      item["$type"] = nil
      page[#page + 1] = item
      page_sources[#page_sources + 1] = source
    end
  end

  local resolved = collection_items_resolve(page_sources)
  for index, source in ipairs(page_sources) do
    local reference = source.itemIdentifier
    page[index].record = resolved[reference.uri] or ITEM_NULL
  end

  local response = { items = toarray(page) }
  if finish < #source_items then
    response.cursor = cursor_encode({ v = 1, u = collection_uri, i = finish })
  end
  return response
end
