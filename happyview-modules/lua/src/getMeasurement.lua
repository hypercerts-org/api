function handle()
  keys_only(params, { uri = true })
  local uri = scalar(params, "uri")
  local valid, collection = valid_record_uri(uri)
  if not uri or not valid or collection ~= MEASUREMENT then
    invalid("uri must be a full " .. MEASUREMENT .. " AT-URI with a DID authority")
  end

  local rows = measurement_query(
    "SELECT uri, did, cid, indexed_at::text AS indexed_at, record::text AS record " ..
      "FROM " .. visible_records() .. " WHERE collection = " .. collection_literal(MEASUREMENT) .. " AND uri = $1 LIMIT 1",
    { uri })
  if #rows == 0 then error("RecordNotFound: measurement record is not indexed", 0) end

  local view = measurement_view(rows[1])
  hydrate_measurement_views({ view })
  return { measurement = view }
end
