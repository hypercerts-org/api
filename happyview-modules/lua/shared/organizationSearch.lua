-- The organization text searchOrganizations and searchActors match, for
-- text_search_matcher. Migration 006's hc_organization_search_trgm indexes it.
local function organization_search_fields(record)
  return { record .. "->>'legalName'" }
end
