local MINI_DOC_PATH = "/xrpc/blue.microcosm.identity.resolveMiniDoc?identifier="

-- One lookup that checks a handle both ways: the mini doc must name a valid
-- DID (the input DID, if given) and claim the same handle. A DID can stand
-- alone if resolution fails; a handle needs a matching mini doc before we can
-- query the index.
local function actor_mini_doc(did, handle)
  local base = resolver_base_url()
  if not base and handle then fail_resolver_config() end

  local resolved = base and fetch_resolver_json(base .. MINI_DOC_PATH .. encode_query_value(did or handle))
  if resolved and valid_did(resolved.did) and (not did or resolved.did == did) and valid_handle(resolved.handle)
    and not resolved.handle:find("[^A-Za-z0-9.%-]") and resolved.handle:match("%.[A-Za-z][^.]*$") then
    local canonical = resolved.handle:lower()
    if canonical ~= "handle.invalid" and (not handle or canonical == handle) then
      return resolved.did, canonical
    end
  end
  if handle then fail_resolution() end
  return did, nil
end
