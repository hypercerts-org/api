-- The DID the actor parameter names, for the account view getters
-- (getProfile, getOrganization). A handle costs one actor_mini_doc lookup;
-- a DID makes no resolver call.
local function actor_did()
  local did, handle = actor_identifier()
  if handle then did = actor_mini_doc(nil, handle) end
  return did
end
