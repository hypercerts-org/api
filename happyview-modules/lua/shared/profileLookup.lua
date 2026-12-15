local function resolve_handle(handle)
  local base = resolver_base_url()
  if not base then fail_resolver_config() end
  local url = base .. "/xrpc/com.atproto.identity.resolveHandle?handle=" .. encode_query_value(handle)
  local resolved = fetch_resolver_json(url)
  if not resolved or not valid_did(resolved.did) then fail_resolution() end
  return resolved.did
end

local function get_profile()
  local did, handle = actor_identifier()
  if handle then did = resolve_handle(handle) end

  local rows = query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(PROFILE) .. " AND did = $1 AND rkey = 'self' LIMIT 1",
    { did })
  if #rows == 0 then error("RecordNotFound: profile is not indexed", 0) end
  return { profile = record_view(rows[1]) }
end
