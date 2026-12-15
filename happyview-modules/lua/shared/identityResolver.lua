local function valid_handle(value)
  if type(value) ~= "string" or #value > 253 or value:find("[^%w%.%-]")
    or value:find("%.%.") or value:sub(1, 1) == "." or value:sub(-1) == "." then
    return false
  end
  local labels = 0
  for label in value:gmatch("[^%.]+") do
    labels = labels + 1
    if #label > 63 or label:sub(1, 1) == "-" or label:sub(-1) == "-" then return false end
  end
  return labels >= 2
end

-- Parses the actor parameter as a DID or a lower-cased handle. getActor,
-- getProfile and getOrganization share this input and resolve a handle with
-- actor_mini_doc (actorHandle.lua), which checks it both ways.
local function actor_identifier()
  keys_only(params, { actor = true })
  local actor = scalar(params, "actor")
  if not actor then invalid("actor must be a DID or handle") end
  if actor:sub(1, 4) == "did:" then
    if not valid_did(actor) then invalid("actor must be a valid DID or handle") end
    return actor, nil
  end
  local handle = actor:lower()
  if not valid_handle(handle) then invalid("actor must be a valid DID or handle") end
  return nil, handle
end

local function fail_resolution()
  error("HandleResolutionFailed: handle could not be resolved", 0)
end

local function fail_resolver_config()
  error("HandleResolverConfigError: HYPERCERTS_HANDLE_RESOLVER_URL must be an HTTPS resolver base URL with no credentials, path, query, or fragment; fix or remove this HappyView script variable (unset uses the default resolver)", 0)
end

local function encode_query_value(value)
  return (value:gsub("([^%w%.%-_~])", function(char)
    return string.format("%%%02X", string.byte(char))
  end))
end

local function fetch_resolver_json(url)
  if type(http) ~= "table" or type(http.get) ~= "function" then return nil end
  local ok, response = pcall(http.get, url)
  if not ok or type(response) ~= "table" or type(response.status) ~= "number"
    or response.status < 200 or response.status >= 300 or type(response.body) ~= "string" then
    return nil
  end
  local decoded, value = pcall(json.decode, response.body)
  if not decoded or type(value) ~= "table" then return nil end
  return value
end

local DEFAULT_RESOLVER_URL = "https://slingshot.microcosm.blue"

local function resolver_base_url()
  local configured = type(env) == "table" and env.HYPERCERTS_HANDLE_RESOLVER_URL or nil
  -- Only an absent setting selects the default; a present but invalid value must still fail.
  if configured == nil then return DEFAULT_RESOLVER_URL end
  if type(configured) ~= "string" or #configured > 2048
    or configured:find("[%c%s]") or configured:find("\\", 1, true) or configured:find("%", 1, true) then
    return nil
  end

  local scheme, authority, suffix = configured:match("^([%a]+)://([^/?#]+)(.*)$")
  if not scheme or scheme:lower() ~= "https" or (suffix ~= "" and suffix ~= "/")
    or authority:find("@", 1, true) then
    return nil
  end
  return "https://" .. authority
end
