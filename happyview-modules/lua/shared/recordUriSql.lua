-- SQL counterpart of valid_record_uri for counts that must exclude malformed
-- subjects before pagination. Keep the collection segment open: unsupported
-- collections still identify relationships. The column is a trusted SQL name.
local function record_uri_predicate(column)
  local key = "split_part(" .. column .. ", '/', 5)"
  return column .. [[ COLLATE "C" ~ '^at://did:[a-z]+:[A-Za-z0-9._:%-]*[A-Za-z0-9._-]/[^/?#]+/[A-Za-z0-9_~.:-]+$']] ..
    " AND octet_length(split_part(" .. column .. ", '/', 3)) <= 2048" ..
    " AND octet_length(" .. key .. ") <= 512 AND " .. key .. " NOT IN ('.', '..')"
end
