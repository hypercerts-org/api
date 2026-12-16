function handle()
  local result = lookup_actors({ actor_did() }, query)[1]
  if result.organization == NULL then error("RecordNotFound: organization sidecar is not indexed", 0) end
  return { actor = result }
end
