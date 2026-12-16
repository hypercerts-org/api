function handle()
  local did, handle = actor_identifier()
  if handle then did, handle = actor_mini_doc(nil, handle) end
  local actor = lookup_actors({ did })[1]
  if handle then
    actor.handle = handle
  else
    actor.did, actor.handle = actor_mini_doc(did, nil)
  end
  return { actor = actor }
end
