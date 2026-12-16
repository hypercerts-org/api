local function get_profile()
  local did = actor_did()
  local rows = query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(PROFILE) .. " AND did = $1 AND rkey = 'self' LIMIT 1",
    { did })
  if #rows == 0 then error("RecordNotFound: profile is not indexed", 0) end
  return { profile = record_view(rows[1]) }
end
