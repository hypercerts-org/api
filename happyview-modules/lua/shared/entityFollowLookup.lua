local function entity_follow_lookup(actor, entity_uri)
  local rows = entity_follow_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted WHERE collection = " .. collection_literal(ENTITY_FOLLOW) .. " AND did = $1 AND record::jsonb->'subject'->>'uri' = $2 ORDER BY sorted.sort_at ASC, uri ASC LIMIT 1",
    { actor, entity_uri })
  if #rows == 0 then return ENTITY_FOLLOW_NULL end
  return entity_follow_typed_view(rows[1])
end
