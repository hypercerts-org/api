-- A handler's fixed collection name as an SQL string literal. PostgreSQL can
-- only use a partial index (`WHERE collection = '...'`) when the query shows
-- the name: behind a bound parameter, a reused generic plan cannot prove the
-- index applies and silently skips it. Pass only constants from handler code,
-- never request input, which stays bound. The name may contain only NSID
-- characters, so it can never end the quoted literal.
local function collection_literal(collection)
  if type(collection) ~= "string" or not collection:match("^%a[%w%.%-]*$") then
    error("collection_literal: not a fixed collection name", 0)
  end
  return "'" .. collection .. "'"
end
