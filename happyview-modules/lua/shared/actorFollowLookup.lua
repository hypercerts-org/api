local function query_follow(actor, subject)
  local rows = query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record FROM " .. visible_records() .. " CROSS JOIN LATERAL (SELECT " .. created_at_sort() .. " AS sort_at) sorted WHERE collection = " .. collection_literal(FOLLOW) .. " AND did = $1 AND record::jsonb->>'subject' = $2 AND " .. account_follow_filter_sql() .. " ORDER BY sorted.sort_at ASC, uri ASC LIMIT 1",
    { actor, subject })
  if #rows == 0 then return NULL end
  return record_view(rows[1])
end

local function get_follow()
  keys_only(params, { actor = true, subject = true })
  local actor = scalar(params, "actor")
  local subject = scalar(params, "subject")
  if not actor or not valid_did(actor) then invalid("actor must be a valid DID") end
  if not subject or not valid_did(subject) then invalid("subject must be a valid DID") end
  return { follow = query_follow(actor, subject) }
end
