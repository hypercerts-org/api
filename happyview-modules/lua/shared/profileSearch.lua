-- luacheck: push ignore 211
-- A handler may bundle this file for either helper alone.
-- The profile name searchActors matches, for text_search_matcher. Migration
-- 006's hc_profile_search_trgm indexes it as its first column.
local function profile_name_fields(record)
  return { record .. "->>'displayName'" }
end

-- The profile text searchProfiles and searchOrganizations match, for
-- text_search_matcher. Migration 006's hc_profile_search_trgm indexes it.
local function profile_search_fields(record)
  local fields = profile_name_fields(record)
  fields[#fields + 1] = record .. "->>'description'"
  return fields
end
-- luacheck: pop
