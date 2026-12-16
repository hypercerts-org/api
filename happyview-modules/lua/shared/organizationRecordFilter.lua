local ORGANIZATION_RECORD_FILTER_ORGANIZATION = "app.certified.actor.organization"

-- Keeps rows whose DID has (true) or lacks (false) a visible organization
-- record; nil adds no filter. `did_column` names the row's DID column.
local function add_organization_record_filter(where, has_organization_record, did_column)
  if has_organization_record == nil then return end
  local predicate = has_organization_record and "EXISTS" or "NOT EXISTS"
  where[#where + 1] = predicate .. " (SELECT 1 FROM " .. visible_records("organization") .. " " ..
    "WHERE organization.collection = " .. collection_literal(ORGANIZATION_RECORD_FILTER_ORGANIZATION) .. " AND organization.rkey = 'self' " ..
    "AND organization.did = " .. did_column .. ")"
end
