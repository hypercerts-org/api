local COLLECTION_PROJECTION_PROFILE = "app.certified.actor.profile"
local COLLECTION_PROJECTION_ORGANIZATION = "app.certified.actor.organization"
local COLLECTION_PROJECTION_LOCATION = "app.certified.location"
local COLLECTION_PROJECTION_TAG = "org.hypercerts.vocab.tag"
local COLLECTION_PROJECTION_NULL = json.decode("null")

local function collection_projection_query(sql, values)
  if db.backend() ~= "postgres" then
    error("CollectionQueryFailed: collection API requires PostgreSQL", 0)
  end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("CollectionQueryFailed: collection lookup failed", 0)
  end
  return result
end

local function collection_projection_add_unique(values, seen, value)
  if not seen[value] then
    seen[value] = true
    values[#values + 1] = value
  end
end

local function collection_projection_load_actor_records(collection, dids)
  if #dids == 0 then return {} end
  local values, placeholders = {}, {}
  for _, did in ipairs(dids) do
    values[#values + 1] = did
    placeholders[#placeholders + 1] = "$" .. #values
  end
  local rows = collection_projection_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(placeholders, ", ") .. ")",
    values)
  local by_did = {}
  for _, row in ipairs(rows) do by_did[row.did] = row end
  return by_did
end

-- Match location and tag references by AT-URI while preserving each reference's pinned CID.
local function collection_projection_load_by_uri(collection, uris)
  local rows_by_uri = {}
  for first = 1, #uris, 300 do
    local values, placeholders = {}, {}
    local last = math.min(first + 299, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = collection_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function collection_projection_reference(value, field, expected_collection, omit_invalid)
  if type(value) ~= "table" or type(value.uri) ~= "string" or type(value.cid) ~= "string" then
    if omit_invalid then return nil end
    error("CollectionQueryFailed: indexed collection has an invalid " .. field .. " reference", 0)
  end
  local valid, collection = valid_bounded_record_uri(value.uri)
  if not valid then
    if omit_invalid then return nil end
    error("CollectionQueryFailed: indexed collection has an invalid " .. field .. " reference", 0)
  end
  return {
    uri = value.uri,
    cid = value.cid,
    matches_collection = not expected_collection or collection == expected_collection,
  }
end

local function collection_projection_view(row)
  local record = json.decode(row.record)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and COLLECTION_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    author = { did = row.did },
    record = record,
  }
end

local function collection_projection_hydrate(views, omit_invalid)
  if #views == 0 then return end

  local author_dids, seen_authors = {}, {}
  local location_uris, seen_locations = {}, {}
  local tag_uris, seen_tags = {}, {}
  for _, view in ipairs(views) do
    collection_projection_add_unique(author_dids, seen_authors, view.did)
    if view.record.location ~= nil then
      local reference = collection_projection_reference(view.record.location, "location", COLLECTION_PROJECTION_LOCATION, omit_invalid)
      if reference and reference.matches_collection then
        collection_projection_add_unique(location_uris, seen_locations, reference.uri)
      end
    end
    if view.record.tags ~= nil then
      if type(view.record.tags) ~= "table" then
        error("CollectionQueryFailed: indexed collection tags are not an array", 0)
      end
      for _, source in ipairs(view.record.tags) do
        local reference = collection_projection_reference(source, "tag", COLLECTION_PROJECTION_TAG, omit_invalid)
        if reference and reference.matches_collection then
          collection_projection_add_unique(tag_uris, seen_tags, reference.uri)
        end
      end
    end
  end

  local profiles = collection_projection_load_actor_records(COLLECTION_PROJECTION_PROFILE, author_dids)
  local organizations = collection_projection_load_actor_records(COLLECTION_PROJECTION_ORGANIZATION, author_dids)
  local locations = collection_projection_load_by_uri(COLLECTION_PROJECTION_LOCATION, location_uris)
  local tags = collection_projection_load_by_uri(COLLECTION_PROJECTION_TAG, tag_uris)

  for _, view in ipairs(views) do
    view.author.profile = profiles[view.did] and record_view(profiles[view.did]) or COLLECTION_PROJECTION_NULL
    view.author.organization = organizations[view.did] and record_view(organizations[view.did]) or COLLECTION_PROJECTION_NULL

    local source_location = view.record.location ~= nil and
      collection_projection_reference(view.record.location, "location", COLLECTION_PROJECTION_LOCATION, omit_invalid) or nil
    if source_location ~= nil then
      local row = locations[source_location.uri]
      view.location = {
        uri = source_location.uri,
        cid = source_location.cid,
        record = row and record_view(row) or COLLECTION_PROJECTION_NULL,
      }
    end

    local source_tags = view.record.tags
    if source_tags ~= nil then
      local projected_tags = {}
      for _, source in ipairs(source_tags) do
        local reference = collection_projection_reference(source, "tag", COLLECTION_PROJECTION_TAG, omit_invalid)
        if reference then
          local row = tags[reference.uri]
          projected_tags[#projected_tags + 1] = {
            uri = reference.uri,
            cid = reference.cid,
            record = row and record_view(row) or COLLECTION_PROJECTION_NULL,
          }
        end
      end
      view.tags = toarray(projected_tags)
    end
  end
end
