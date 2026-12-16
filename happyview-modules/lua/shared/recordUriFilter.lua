-- Match the listed record itself, independently of any referenced records.
local function record_uri_values(params, collection)
  local supplied = query_string_values(params, "uris")
  if not supplied then return nil end
  return unique_query_values(supplied, function(uri)
    local valid, nsid = valid_bounded_record_uri(uri)
    if not valid or nsid ~= collection then
      invalid("each uris value must be a full " .. collection .. " AT-URI with a DID authority")
    end
  end)
end
