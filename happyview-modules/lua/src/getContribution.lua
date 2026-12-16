function handle()
  keys_only(params, { uri = true })
  local uri = scalar(params, "uri")
  if not valid_contribution_uri(uri) then
    invalid("uri must be a full org.hypercerts.claim.contribution AT-URI with a DID authority")
  end

  local rows = contribution_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(CONTRIBUTION) .. " AND uri = $1 LIMIT 1",
    { uri })
  if #rows == 0 then error("RecordNotFound: contribution record is not indexed", 0) end

  return { contribution = contribution_view(rows[1]) }
end
