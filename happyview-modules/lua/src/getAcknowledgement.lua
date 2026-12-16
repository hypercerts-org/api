function handle()
  keys_only(params, { uri = true })
  local uri = scalar(params, "uri")
  local valid, collection = valid_record_uri(uri)
  if not uri or not valid or collection ~= ACKNOWLEDGEMENT then
    invalid("uri must be a full org.hypercerts.context.acknowledgement AT-URI with a DID authority")
  end

  local rows = acknowledgement_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(ACKNOWLEDGEMENT) .. " AND uri = $1 LIMIT 1",
    { uri })
  if #rows == 0 then error("RecordNotFound: acknowledgement record is not indexed", 0) end

  local acknowledgement = record_view(rows[1])
  hydrate_acknowledgement_authors({ acknowledgement })
  return { acknowledgement = acknowledgement }
end
