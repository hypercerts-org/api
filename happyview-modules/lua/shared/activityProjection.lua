local ACTIVITY_PROJECTION_CONTRIBUTOR_INFORMATION = "org.hypercerts.claim.contributorInformation"
local ACTIVITY_PROJECTION_PROFILE = "app.certified.actor.profile"
local ACTIVITY_PROJECTION_ORGANIZATION = "app.certified.actor.organization"
local ACTIVITY_PROJECTION_NULL = json.decode("null")

local function activity_projection_query(sql, values)
  if db.backend() ~= "postgres" then error("ActivityQueryFailed: activity API requires PostgreSQL", 0) end
  local ok, result = pcall(db.raw, sql, values)
  if not ok or type(result) ~= "table" then
    error("ActivityQueryFailed: activity lookup failed", 0)
  end
  return result
end

local function activity_projection_record_view(row, nullable_indexed_at)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and nullable_indexed_at and ACTIVITY_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    record = json.decode(row.record),
  }
end

local function activity_projection_identity_did(identifier)
  if valid_did(identifier) then return identifier end
  local valid, _, authority = valid_record_uri(identifier)
  if valid then return authority end
  return nil
end

-- Match contributor-information strong references by AT-URI while preserving
-- contributorIdentity.cid on each projected contributor.
local function activity_projection_load_contributor_information(uris)
  local rows_by_uri = {}
  for first = 1, #uris, 500 do
    local values, placeholders = {}, {}
    local last = math.min(first + 499, #uris)
    for index = first, last do
      values[#values + 1] = uris[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = activity_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(ACTIVITY_PROJECTION_CONTRIBUTOR_INFORMATION) .. " AND uri IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do
      rows_by_uri[row.uri] = row
    end
  end
  return rows_by_uri
end

local function activity_projection_load_actor_records(collection, dids)
  local by_did = {}
  for first = 1, #dids, 500 do
    local values, placeholders = {}, {}
    local last = math.min(first + 499, #dids)
    for index = first, last do
      values[#values + 1] = dids[index]
      placeholders[#placeholders + 1] = "$" .. #values
    end
    local rows = activity_projection_query(
      "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
        "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(collection) .. " AND rkey = 'self' AND did IN (" .. table.concat(placeholders, ", ") .. ")",
      values)
    for _, row in ipairs(rows) do by_did[row.did] = row end
  end
  return by_did
end

local function activity_projection_add_unique(values, seen, value)
  if not seen[value] then
    seen[value] = true
    values[#values + 1] = value
  end
end

local function activity_projection_view(row)
  local record = json.decode(row.record)
  return {
    uri = row.uri,
    cid = row.cid,
    indexedAt = row.indexed_at == nil and ACTIVITY_PROJECTION_NULL or row.indexed_at,
    did = row.did,
    author = { did = row.did },
    record = record,
  }
end

local function activity_projection_hydrate_views(views)
  local information_uris, seen_information_uris = {}, {}
  local author_dids, seen_authors = {}, {}
  local profile_dids, seen_profiles = {}, {}
  local projected_contributors, contributor_resolutions = {}, {}

  for view_index, view in ipairs(views) do
    activity_projection_add_unique(author_dids, seen_authors, view.did)
    activity_projection_add_unique(profile_dids, seen_profiles, view.did)
    local source_contributors = view.record.contributors
    if source_contributors ~= nil then
      if type(source_contributors) ~= "table" then
        error("ActivityQueryFailed: activity contributors are not an array", 0)
      end
      local projections = {}
      for _, source in ipairs(source_contributors) do
        if type(source) ~= "string" then
          local projection = {}
          for key, value in pairs(source) do projection[key] = value end
          -- The source may name its own type (#contributor); this is a view of it.
          projection["$type"] = nil
          projection.contributorInformation = ACTIVITY_PROJECTION_NULL
          projection.actor = ACTIVITY_PROJECTION_NULL
          projections[#projections + 1] = projection

          local identity = source.contributorIdentity
          local resolution = { projection = projection }
          if type(identity) == "table" and type(identity.uri) == "string" and type(identity.cid) == "string" then
            resolution.information_uri = identity.uri
            activity_projection_add_unique(information_uris, seen_information_uris, identity.uri)
          elseif type(identity) == "table" then
            resolution.identifier = identity.identity
          end
          contributor_resolutions[#contributor_resolutions + 1] = resolution
        end
      end
      projected_contributors[view_index] = projections
    end
  end

  local contributor_information = activity_projection_load_contributor_information(information_uris)
  for _, resolution in ipairs(contributor_resolutions) do
    local projection = resolution.projection
    local identifier = resolution.identifier
    if resolution.information_uri then
      local row = contributor_information[resolution.information_uri]
      if row then
        local information = activity_projection_record_view(row, true)
        projection.contributorInformation = information
        identifier = information.record.identifier
      end
    end
    local did = activity_projection_identity_did(identifier)
    if did then
      projection.actor = { did = did }
      activity_projection_add_unique(profile_dids, seen_profiles, did)
    end
  end

  local profiles = activity_projection_load_actor_records(ACTIVITY_PROJECTION_PROFILE, profile_dids)
  local organizations = activity_projection_load_actor_records(ACTIVITY_PROJECTION_ORGANIZATION, author_dids)
  for _, view in ipairs(views) do
    local author = view.author
    author.profile = profiles[author.did] and activity_projection_record_view(profiles[author.did]) or ACTIVITY_PROJECTION_NULL
    author.organization = organizations[author.did] and activity_projection_record_view(organizations[author.did]) or ACTIVITY_PROJECTION_NULL
  end
  for _, projections in pairs(projected_contributors) do
    for _, projection in ipairs(projections) do
      local actor = projection.actor
      if actor ~= ACTIVITY_PROJECTION_NULL then
        actor.profile = profiles[actor.did] and activity_projection_record_view(profiles[actor.did]) or ACTIVITY_PROJECTION_NULL
      end
    end
  end

  for view_index, projections in pairs(projected_contributors) do
    views[view_index].contributors = toarray(projections)
  end
end
