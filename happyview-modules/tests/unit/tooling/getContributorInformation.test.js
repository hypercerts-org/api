import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (relative) => readFile(path.resolve(root, relative), "utf8");

test("getContributorInformation preserves the exact record and hydrates its publisher sidecars", async () => {
  const sources = await Promise.all([
    read("lua/shared/query.lua"),
    read("lua/shared/recordVisibility.lua"),
    read("lua/shared/collectionLiteral.lua"),
    read("lua/shared/didValidation.lua"),
    read("lua/shared/recordIdentifier.lua"),
    read("lua/shared/contributorInformationValidation.lua"),
    read("lua/shared/recordView.lua"),
    read("lua/shared/actorView.lua"),
    read("lua/src/getContributorInformation.lua"),
  ]);
  const program = `JSON_NULL = {}
json = { decode = function(value)
  if value == "null" then return JSON_NULL end
  error("unexpected JSON decode before test fixtures")
end }
${sources.join("\n\n")}

local null = JSON_NULL
local decoded = {
  original = { ["$type"] = "org.hypercerts.claim.contributorInformation", identifier = "manual:ada", displayName = "Ada", image = { ref = "blob" }, extension = "preserved" },
  profile = { ["$type"] = "app.certified.actor.profile", displayName = "Publisher" },
}
json = { decode = function(value)
  if value == "null" then return null end
  assert(decoded[value], "unexpected JSON fixture: " .. tostring(value))
  return decoded[value]
end }

local uri = "at://did:plc:publisher/org.hypercerts.claim.contributorInformation/tid"
local recordRow = { uri = uri, did = "did:plc:publisher", cid = "bafyreirecord", indexed_at = "2026-01-02T03:04:05Z", record = "original" }
local profileRow = { uri = "at://did:plc:publisher/app.certified.actor.profile/self", did = "did:plc:publisher", cid = "bafyreiprofile", indexed_at = nil, record = "profile" }
local calls = {}
local record_missing = false
local fail_profile_lookup = false
db = {
  backend = function() return "postgres" end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    if sql:find("collection = 'org.hypercerts.claim.contributorInformation'", 1, true) then
      if record_missing then return {} end
      return { recordRow }
    end
    if sql:find("collection = 'app.certified.actor.profile'", 1, true) then
      if fail_profile_lookup then error("database unavailable") end
      return { profileRow }
    end
    if sql:find("collection = 'app.certified.actor.organization'", 1, true) then return {} end
    error("unexpected query: " .. sql)
  end,
}
params = { uri = uri }
local result = handle()
local view = result.contributorInformation
assert(view.uri == uri and view.cid == "bafyreirecord" and view.did == "did:plc:publisher")
assert(view.record["$type"] == "org.hypercerts.claim.contributorInformation")
assert(view.record.identifier == "manual:ada" and view.record.displayName == "Ada")
assert(view.record.image.ref == "blob" and view.record.extension == "preserved")
assert(view.author.did == "did:plc:publisher")
assert(view.author.profile.record.displayName == "Publisher")
assert(view.author.profile.indexedAt == JSON_NULL, "a missing profile indexed_at must serialize as JSON null")
assert(view.author.organization == null)
assert(#calls == 3)
assert(calls[1].sql:find("collection = 'org.hypercerts.claim.contributorInformation' AND uri = $1", 1, true) ~= nil)
assert(calls[1].values[1] == uri)
record_missing = true
local broad_uri = "at://did:plc:publisher%GG/org.hypercerts.claim.contributorInformation/tid"
params = { uri = broad_uri }
local broad_ok, broad_error = pcall(handle)
assert(not broad_ok and tostring(broad_error):find("RecordNotFound:", 1, true) ~= nil)
assert(#calls == 4 and calls[4].values[1] == broad_uri, "broad DID syntax must reach exact lookup unchanged")
record_missing = false
local bad_uri_ok, bad_uri_error = pcall(function()
  params = { uri = "at://did:plc:publisher%/org.hypercerts.claim.contributorInformation/tid" }
  return handle()
end)
assert(not bad_uri_ok and tostring(bad_uri_error):find("InvalidRequest:", 1, true) ~= nil)
assert(#calls == 4, "trailing percent must remain an invalid DID boundary")
local wrong_collection_ok, wrong_collection_error = pcall(function()
  params = { uri = "at://did:plc:publisher/org.hypercerts.claim.activity/tid" }
  return handle()
end)
assert(not wrong_collection_ok and tostring(wrong_collection_error) == "InvalidRequest: uri must be a full org.hypercerts.claim.contributorInformation AT-URI with a DID authority")
assert(#calls == 4, "a different collection must be rejected before querying")
local unknown_parameter_ok, unknown_parameter_error = pcall(function()
  params = { uri = uri, extra = "unsupported" }
  return handle()
end)
assert(not unknown_parameter_ok and tostring(unknown_parameter_error) == "InvalidRequest: unknown query parameter")
local repeated_uri_ok, repeated_uri_error = pcall(function()
  params = { uri = { uri, uri } }
  return handle()
end)
assert(not repeated_uri_ok and tostring(repeated_uri_error) == "InvalidRequest: uri must occur once")
assert(#calls == 4, "invalid query parameters must be rejected before querying")
recordRow.indexed_at = nil
params = { uri = uri }
local null_timestamp = handle().contributorInformation.indexedAt
assert(null_timestamp == JSON_NULL, "a missing indexed_at must serialize as JSON null")
record_missing = true
local missing_ok, missing_error = pcall(function() return handle() end)
assert(not missing_ok and tostring(missing_error):find("RecordNotFound:", 1, true) ~= nil)
record_missing = false
fail_profile_lookup = true
local lookup_ok, lookup_error = pcall(function() return handle() end)
assert(not lookup_ok and tostring(lookup_error):find("ContributorInformationQueryFailed:", 1, true) ~= nil)
`;
  const result = spawnSync("lua", ["-e", program], { encoding: "utf8" });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
