-- The profile text searchProfiles and searchOrganizations match, for
-- text_search_matcher. Migration 006's hc_profile_search_trgm indexes it.
local function profile_search_fields(record)
  return { record .. "->>'displayName'", record .. "->>'description'" }
end
