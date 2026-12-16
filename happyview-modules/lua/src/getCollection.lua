function handle()
  keys_only(params, { uri = true }, "unknown query parameter: ")
  local uri = scalar(params, "uri")
  local valid, collection = valid_bounded_record_uri(uri)
  if not uri or not valid or collection ~= COLLECTION then
    invalid("uri must be a full org.hypercerts.collection AT-URI with a DID authority")
  end

  local rows = collection_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(COLLECTION) .. " AND uri = $1 LIMIT 1",
    { uri })
  if #rows == 0 then error("RecordNotFound: collection record is not indexed", 0) end

  local view = collection_view(rows[1])
  collection_hydrate({ view })
  return { collection = view }
end
