import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lua } from "../helpers/lua.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const actor = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const author = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const entityUri = `at://${author}/org.hypercerts.entity.feature/feature-one`;
const nextEntityUri = `at://${author}/org.hypercerts.entity.feature/feature-next`;
const entityFollow = "app.certified.graph.entityFollow";
const featureCollection = "org.hypercerts.entity.feature";
const profileCollection = "app.certified.actor.profile";
const organizationCollection = "app.certified.actor.organization";

function runLua(endpoint, source) {
  const endpointPath = `${root}/lua/endpoints/${endpoint}.lua`;
  assert.ok(
    existsSync(endpointPath),
    `generate the standalone Lua handler before exercising ${endpoint}`,
  );
  const result = spawnSync("lua5.4", ["-e", source], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
}

test("listEntityFollowing keeps the URI-only target and follow, hydrates only the returned feature page, and emits a nullable indexedAt", () => {
  const follows = [
    {
      uri: `at://${actor}/${entityFollow}/follow-one`,
      did: actor,
      cid: "bafy-follow-one",
      indexed_at: null,
      record: "follow-one",
      sort_timestamp: "2025-01-03T00:00:00.000000Z",
      follow_record: {
        $type: entityFollow,
        subject: { uri: entityUri },
        createdAt: "2025-01-03T00:00:00Z",
      },
    },
    {
      uri: `at://${actor}/${entityFollow}/follow-next`,
      did: actor,
      cid: "bafy-follow-next",
      indexed_at: "2025-01-02T00:00:00Z",
      record: "follow-next",
      sort_timestamp: "2025-01-02T00:00:00.000000Z",
      follow_record: {
        $type: entityFollow,
        subject: { uri: nextEntityUri },
        createdAt: "2025-01-02T00:00:00Z",
      },
    },
  ];
  const featureRecord = {
    $type: featureCollection,
    title: "Protected forest",
    createdAt: "2025-01-01T00:00:00Z",
    locations: [
      {
        uri: "at://did:plc:cccccccccccccccccccccccc/app.certified.location/zone",
        cid: "bafylocation",
      },
    ],
    tags: [
      {
        uri: "at://did:plc:cccccccccccccccccccccccc/org.hypercerts.vocab.tag/forest",
        cid: "bafytag",
      },
    ],
    sameAs: ["https://example.test/forest/one"],
  };
  const feature = {
    uri: entityUri,
    did: author,
    cid: "bafy-feature-one",
    indexed_at: null,
    record: "feature-one",
    feature_record: featureRecord,
  };
  const profile = {
    uri: `at://${author}/${profileCollection}/self`,
    did: author,
    cid: "bafy-profile",
    indexed_at: null,
    record: "profile-author",
    profile_record: { $type: profileCollection, displayName: "Feature author" },
  };
  const records = Object.fromEntries([
    ...follows.map(({ record, follow_record }) => [record, follow_record]),
    [feature.record, feature.feature_record],
    [profile.record, profile.profile_record],
  ]);
  const expected = {
    actor,
    author,
    entityFollow,
    featureCollection,
    profileCollection,
    organizationCollection,
    entityUri,
    nextEntityUri,
    follows,
    feature,
    profile,
    records,
  };
  const source = `
local NULL_VALUE = {}
local FIXTURE = ${lua(expected)}
local calls = {}
local function decode_cursor(value)
  local version = tonumber(value:match('"v":(%d+)'))
  local direction = value:match('"d":"([^"]*)"')
  local timestamp = value:match('"t":"([^"]*)"')
  local uri = value:match('"u":"([^"]*)"')
  if not version or not direction or not timestamp or not uri then error('invalid cursor JSON') end
  return { v = version, d = direction, t = timestamp, u = uri }
end
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    local decoded = value:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
    return decode_cursor(decoded)
  end,
  encode = function(value)
    return string.format('{"v":%d,"d":"%s","t":"%s","u":"%s"}', value.v, value.d, value.t, value.u)
  end,
}
toarray = function(value) return value end
params = { actor = FIXTURE.actor, limit = '1', sortDirection = 'desc' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then return FIXTURE.follows end
    if collection == FIXTURE.featureCollection then return { FIXTURE.feature } end
    if collection == FIXTURE.profileCollection then return { FIXTURE.profile } end
    if collection == FIXTURE.organizationCollection then return {} end
    error('unexpected query collection ' .. tostring(collection))
  end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.entities == 1 and result.cursor ~= nil and result.totalCount == nil)
local item = result.entities[1]
assert(item.uri == FIXTURE.entityUri)
assert(item.follow.uri == FIXTURE.follows[1].uri and item.follow.did == FIXTURE.actor)
assert(item['$type'] == 'app.certified.graph.listEntityFollowing#entityFollowingItem')
assert(item.follow['$type'] == 'app.certified.graph.getEntityFollow#entityFollowRecordView')
assert(item.follow.indexedAt == NULL_VALUE, 'a nullable follow indexedAt must remain explicit null')
assert(item.entity['$type'] == 'org.hypercerts.collection.listCollectionItems#featureView')
assert(item.entity.uri == FIXTURE.entityUri and item.entity.indexedAt == NULL_VALUE)
assert(item.entity.author.did == FIXTURE.author)
assert(item.entity.author.profile.record.displayName == 'Feature author')
assert(item.entity.author.profile.indexedAt == NULL_VALUE and item.entity.author.organization == NULL_VALUE)
assert(item.entity.record.title == 'Protected forest')
assert(item.entity.record.locations[1].uri == FIXTURE.feature.feature_record.locations[1].uri)
assert(item.entity.record.tags[1].uri == FIXTURE.feature.feature_record.tags[1].uri)
assert(item.entity.record.sameAs[1] == FIXTURE.feature.feature_record.sameAs[1])
assert(item.entity.location == nil and item.entity.tags == nil, 'feature references remain unexpanded')
assert(#calls == 4, 'only the page target and its two author sidecars should be hydrated')
assert(calls[1].sql:find("collection = '" .. FIXTURE.entityFollow .. "'", 1, true) and calls[1].values[1] == FIXTURE.actor, 'query targets the entity-follow collection and actor')
assert(calls[1].sql:find('did = $1', 1, true), 'actor filter is bound in SQL')
assert(calls[2].sql:find("collection = '" .. FIXTURE.featureCollection .. "'", 1, true) and calls[2].values[1] == FIXTURE.entityUri)
assert(calls[2].values[1] ~= FIXTURE.nextEntityUri, 'lookahead targets must not be hydrated')
assert(calls[3].sql:find("collection = '" .. FIXTURE.profileCollection .. "'", 1, true) and calls[3].values[1] == FIXTURE.author)
assert(calls[4].sql:find("collection = '" .. FIXTURE.organizationCollection .. "'", 1, true) and calls[4].values[1] == FIXTURE.author)
local token_json = result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
local token = decode_cursor(token_json)
assert(token.v == 1 and token.d == 'desc' and token.t == '2025-01-03T00:00:00.000000Z')
assert(token.u == FIXTURE.follows[1].uri)
`;
  runLua("listEntityFollowing", source);
});

test("listEntityFollowing skips malformed subjects and refills descending pages without skipping the lookahead", () => {
  const unsupportedCollection = "org.example.unsupported";
  const follows = [
    {
      key: "valid-1",
      timestamp: "2025-01-06T00:00:00.000000Z",
      subject: { uri: `at://${author}/${unsupportedCollection}/entity-1` },
    },
    {
      key: "malformed-1",
      timestamp: "2025-01-05T00:00:00.000000Z",
      subject: { uri: "not-an-at-uri" },
    },
    {
      key: "valid-2",
      timestamp: "2025-01-04T00:00:00.000000Z",
      subject: { uri: `at://${author}/${unsupportedCollection}/entity-2` },
    },
    { key: "malformed-non-string", timestamp: "2025-01-03T12:00:00.000000Z", subject: { uri: 17 } },
    { key: "malformed-2", timestamp: "2025-01-03T00:00:00.000000Z", subject: {} },
    {
      key: "valid-3",
      timestamp: "2025-01-02T00:00:00.000000Z",
      subject: { uri: `at://${author}/${unsupportedCollection}/entity-3` },
    },
    {
      key: "valid-4",
      timestamp: "2025-01-01T00:00:00.000000Z",
      subject: { uri: `at://${author}/${unsupportedCollection}/entity-4` },
    },
  ].map(({ key, timestamp, subject }) => ({
    uri: `at://${actor}/${entityFollow}/${key}`,
    did: actor,
    cid: `bafy-${key}`,
    indexed_at: null,
    record: `record-${key}`,
    sort_timestamp: timestamp,
    follow_record: { $type: entityFollow, subject, createdAt: timestamp },
  }));
  const records = Object.fromEntries(
    follows.map(({ record, follow_record }) => [record, follow_record]),
  );
  const source = `
local FIXTURE = ${lua({ actor, author, entityFollow, follows, records })}
local NULL_VALUE, calls = {}, {}
local function decode_cursor(value)
  local version = tonumber(value:match('"v":(%d+)'))
  local direction = value:match('"d":"([^"]*)"')
  local timestamp = value:match('"t":"([^"]*)"')
  local uri = value:match('"u":"([^"]*)"')
  if not version or not direction or not timestamp or not uri then error('invalid cursor JSON') end
  return { v = version, d = direction, t = timestamp, u = uri }
end
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    if value:sub(1, 1) == '{' then return decode_cursor(value) end
    local decoded = value:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
    return decode_cursor(decoded)
  end,
  encode = function(value)
    return string.format('{"v":%d,"d":"%s","t":"%s","u":"%s"}', value.v, value.d, value.t, value.u)
  end,
}
toarray = function(value) return value end
params = { actor = FIXTURE.actor, limit = '2', sortDirection = 'desc' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection ~= FIXTURE.entityFollow then error('unexpected query collection ' .. tostring(collection)) end

    local cursor_timestamp = #values >= 4 and values[2] or nil
    local cursor_uri = #values >= 4 and values[3] or nil
    local query_limit = values[#values]
    local rows = {}
    for _, row in ipairs(FIXTURE.follows) do
      local after_cursor = not cursor_timestamp
        or row.sort_timestamp < cursor_timestamp
        or (row.sort_timestamp == cursor_timestamp and row.uri < cursor_uri)
      if after_cursor then
        rows[#rows + 1] = row
        if #rows == query_limit then break end
      end
    end
    return rows
  end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
local ok, first_page = pcall(handle)
assert(ok, tostring(first_page))
assert(#first_page.entities == 2 and first_page.cursor ~= nil)
assert(first_page.entities[1].follow.uri == FIXTURE.follows[1].uri)
assert(first_page.entities[2].follow.uri == FIXTURE.follows[3].uri)
assert(first_page.entities[1].uri == FIXTURE.follows[1].follow_record.subject.uri)
assert(first_page.entities[2].uri == FIXTURE.follows[3].follow_record.subject.uri)
assert(first_page.entities[1].entity == NULL_VALUE and first_page.entities[2].entity == NULL_VALUE)
local first_cursor_json = first_page.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
local first_cursor = decode_cursor(first_cursor_json)
assert(first_cursor.v == 1 and first_cursor.d == 'desc')
assert(first_cursor.t == FIXTURE.follows[3].sort_timestamp and first_cursor.u == FIXTURE.follows[3].uri)

params.cursor = first_page.cursor
calls = {}
local next_ok, second_page = pcall(handle)
assert(next_ok, tostring(second_page))
assert(#second_page.entities == 2 and second_page.cursor == nil)
assert(second_page.entities[1].follow.uri == FIXTURE.follows[6].uri)
assert(second_page.entities[2].follow.uri == FIXTURE.follows[7].uri)
assert(second_page.entities[1].uri == FIXTURE.follows[6].follow_record.subject.uri)
assert(second_page.entities[2].uri == FIXTURE.follows[7].follow_record.subject.uri)
`;
  runLua("listEntityFollowing", source);
});

test("entity-follow listing selects earliest representatives before direction-bound cursor pagination", () => {
  const followerA = "did:plc:cccccccccccccccccccccccc";
  const followerB = "did:plc:dddddddddddddddddddddddd";
  const followedEntity =
    "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.entity.feature/target";
  const cases = [
    {
      direction: "desc",
      operator: "<",
      ordering: "DESC",
      cursorAt: "2025-01-04T00:00:00.000000Z",
      cursorUri: `at://${actor}/${entityFollow}/cursor-desc`,
      rows: [
        {
          did: followerA,
          key: "earliest",
          createdAt: "2025-01-03T00:00:00Z",
          timestamp: "2025-01-03T00:00:00.000000Z",
        },
        {
          did: followerB,
          key: "desc-next",
          createdAt: "2025-01-02T00:00:00Z",
          timestamp: "2025-01-02T00:00:00.000000Z",
        },
      ],
    },
    {
      direction: "asc",
      operator: ">",
      ordering: "ASC",
      cursorAt: "2024-12-31T00:00:00.000000Z",
      cursorUri: `at://${actor}/${entityFollow}/cursor-asc`,
      rows: [
        {
          did: followerB,
          key: "asc-first",
          createdAt: "2025-01-01T00:00:00Z",
          timestamp: "2025-01-01T00:00:00.000000Z",
        },
        {
          did: followerA,
          key: "asc-next",
          createdAt: "2025-01-02T00:00:00Z",
          timestamp: "2025-01-02T00:00:00.000000Z",
        },
      ],
    },
  ];

  for (const scenario of cases) {
    const follows = scenario.rows.map(({ did, key, createdAt, timestamp }) => ({
      uri: `at://${did}/${entityFollow}/${key}`,
      did,
      cid: `bafy-${key}`,
      indexed_at: "2025-01-05T00:00:00Z",
      record: key,
      sort_timestamp: timestamp,
      total_count: 4,
      follow_record: { $type: entityFollow, subject: { uri: followedEntity }, createdAt },
    }));
    const records = Object.fromEntries(
      follows.map(({ record, follow_record }) => [record, follow_record]),
    );
    const encodedCursor = Buffer.from(
      JSON.stringify({ v: 1, d: scenario.direction, t: scenario.cursorAt, u: scenario.cursorUri }),
      "utf8",
    ).toString("hex");
    const source = `
local FIXTURE = ${lua({ entityFollow, profileCollection, organizationCollection, followedEntity, follows, records })}
local NULL_VALUE = {}
local calls = {}
local function decode_cursor(value)
  local version = tonumber(value:match('"v":(%d+)'))
  local direction = value:match('"d":"([^"]*)"')
  local timestamp = value:match('"t":"([^"]*)"')
  local uri = value:match('"u":"([^"]*)"')
  if not version or not direction or not timestamp or not uri then error('invalid cursor JSON') end
  return { v = version, d = direction, t = timestamp, u = uri }
end
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    if value:sub(1, 1) == '{' then return decode_cursor(value) end
    local decoded = value:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
    return decode_cursor(decoded)
  end,
  encode = function(value)
    return string.format('{"v":%d,"d":"%s","t":"%s","u":"%s"}', value.v, value.d, value.t, value.u)
  end,
}
toarray = function(value) return value end
params = { entity = FIXTURE.followedEntity, limit = '1', sortDirection = '${scenario.direction}', cursor = '${encodedCursor}' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then return FIXTURE.follows end
    if collection == FIXTURE.profileCollection or collection == FIXTURE.organizationCollection then return {} end
    error('unexpected query collection ' .. tostring(collection))
  end,
}
dofile('lua/endpoints/listEntityFollowers.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.followers == 1 and result.cursor ~= nil and result.totalCount == 4)
assert(result.followers[1].did == '${scenario.rows[0].did}')
assert(result.followers[1].follow.record.createdAt == '${scenario.rows[0].createdAt}')
local sql = calls[1].sql
assert(sql:find("collection = '" .. FIXTURE.entityFollow .. "'", 1, true) and calls[1].values[1] == FIXTURE.followedEntity)
assert(calls[1].values[2] == '${scenario.cursorAt}' and calls[1].values[3] == '${scenario.cursorUri}' and calls[1].values[4] == 2)
assert(sql:find("record::jsonb->'subject'->>'uri' = $1", 1, true), 'filter by the bound entity URI')
assert(sql:find("PARTITION BY did, record::jsonb->'subject'->>'uri'", 1, true))
assert(sql:find('ROW_NUMBER() OVER', 1, true))
assert(sql:find('ORDER BY sorted.sort_at ASC, uri ASC', 1, true), 'choose the earliest duplicate independently of result direction')
assert(sql:find("jsonb_typeof(record::jsonb->'createdAt') = 'string'", 1, true))
assert(sql:find('ELSE COALESCE(indexed_at::timestamptz, created_at::timestamptz) END', 1, true))
local representative = assert(sql:find('relationship_rank = 1', 1, true))
local total_cte = assert(sql:find('total AS (SELECT COUNT(*) AS total_count FROM representatives)', 1, true))
local page_cte = assert(sql:find('page AS (SELECT', 1, true))
local cursor_filter = assert(sql:find('(sort_at, uri) ${scenario.operator}', 1, true))
assert(representative < total_cte and total_cte < page_cte and page_cte < cursor_filter,
  'count deduplicated relationships before cursor-filtered page selection')
assert(sql:find('ORDER BY sort_at ${scenario.ordering}, uri ${scenario.ordering}', 1, true))
local token_json = result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
local token = decode_cursor(token_json)
assert(token.v == 1 and token.d == '${scenario.direction}' and token.t == '${scenario.rows[0].timestamp}')
assert(token.u == 'at://${scenario.rows[0].did}/${entityFollow}/${scenario.rows[0].key}')
`;
    runLua("listEntityFollowers", source);
  }
});

test("entity-follow cursors reject a different direction, another collection, and invalid timestamps before querying", () => {
  const source = `
local NULL_VALUE, active_cursor, calls = {}, nil, 0
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    return active_cursor
  end,
}
toarray = function(value) return value end
db = {
  backend = function() return 'postgres' end,
  raw = function() calls = calls + 1; return {} end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
for _, invalid_cursor in ipairs({
  { v = 1, d = 'asc', t = '2025-01-01T00:00:00Z', u = 'at://${actor}/${entityFollow}/cursor' },
  { v = 1, d = 'desc', t = '2025-01-01T00:00:00Z', u = 'at://${actor}/app.certified.graph.follow/cursor' },
  { v = 1, d = 'desc', t = 'not-a-datetime', u = 'at://${actor}/${entityFollow}/cursor' },
}) do
  active_cursor = invalid_cursor
  params = { actor = '${actor}', sortDirection = 'desc', cursor = '00' }
  local ok, result = pcall(handle)
  assert(not ok and tostring(result):find('InvalidRequest:', 1, true), tostring(result))
end
assert(calls == 0, 'invalid cursors are rejected before database access')
`;
  runLua("listEntityFollowing", source);
});

test("getEntityFollow returns the earliest raw relationship or explicit null without hydrating its target", () => {
  const entity = "at://did:plc:cccccccccccccccccccccccc/org.example.unsupported/key";
  const row = {
    uri: `at://${actor}/${entityFollow}/earliest`,
    did: actor,
    cid: "bafy-earliest",
    indexed_at: null,
    record: "raw-follow",
    follow_record: {
      $type: entityFollow,
      subject: { uri: entity },
      createdAt: "2025-01-01T00:00:00Z",
    },
  };
  const source = `
local NULL_VALUE = {}
local follow = ${lua(row)}
local calls, found = {}, true
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if value == 'raw-follow' then return follow.follow_record end
    error('unexpected JSON decode input ' .. tostring(value))
  end,
}
params = { actor = '${actor}', entity = '${entity}' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if found then return { follow } end
    return {}
  end,
}
dofile('lua/endpoints/getEntityFollow.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(result.follow.uri == follow.uri and result.follow.did == '${actor}')
assert(result.follow['$type'] == 'app.certified.graph.getEntityFollow#entityFollowRecordView')
assert(result.follow.indexedAt == NULL_VALUE and result.follow.record.subject.uri == '${entity}')
assert(#calls == 1 and calls[1].sql:find("collection = '${entityFollow}'", 1, true))
assert(calls[1].values[1] == '${actor}' and calls[1].values[2] == '${entity}')
assert(calls[1].sql:find("record::jsonb->'subject'->>'uri' = $2", 1, true))
assert(calls[1].sql:find('ORDER BY sorted.sort_at ASC, uri ASC LIMIT 1', 1, true))
found = false
ok, result = pcall(handle)
assert(ok and result.follow == NULL_VALUE, tostring(result))
assert(#calls == 2, 'singular lookup returns the raw relationship without target or actor hydration')
`;
  runLua("getEntityFollow", source);
});

test("listEntityFollowers preserves follower identity and hydrates profiles and organization sidecars for the page only", () => {
  const follower = "did:plc:cccccccccccccccccccccccc";
  const lookahead = "did:plc:dddddddddddddddddddddddd";
  const entity = "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.entity.feature/target";
  const follows = [
    {
      uri: `at://${follower}/${entityFollow}/incoming`,
      did: follower,
      cid: "bafy-incoming",
      indexed_at: null,
      record: "follow-incoming",
      sort_timestamp: "2025-01-03T00:00:00.000000Z",
      total_count: 5,
      follow_record: {
        $type: entityFollow,
        subject: { uri: entity },
        createdAt: "2025-01-03T00:00:00Z",
      },
    },
    {
      uri: `at://${lookahead}/${entityFollow}/lookahead`,
      did: lookahead,
      cid: "bafy-lookahead",
      indexed_at: "2025-01-02T00:00:00Z",
      record: "follow-lookahead",
      sort_timestamp: "2025-01-02T00:00:00.000000Z",
      total_count: 5,
      follow_record: {
        $type: entityFollow,
        subject: { uri: entity },
        createdAt: "2025-01-02T00:00:00Z",
      },
    },
  ];
  const profile = {
    uri: `at://${follower}/${profileCollection}/self`,
    did: follower,
    cid: "bafy-incoming-profile",
    indexed_at: "2025-01-01T00:00:00Z",
    record: "incoming-profile",
    sidecar_record: { $type: profileCollection, displayName: "Incoming follower" },
  };
  const organization = {
    uri: `at://${follower}/${organizationCollection}/self`,
    did: follower,
    cid: "bafy-incoming-org",
    indexed_at: "2025-01-01T00:00:00Z",
    record: "incoming-org",
    sidecar_record: { $type: organizationCollection, organizationType: ["nonprofit"] },
  };
  const records = Object.fromEntries([
    ...follows.map(({ record, follow_record }) => [record, follow_record]),
    [profile.record, profile.sidecar_record],
    [organization.record, organization.sidecar_record],
  ]);
  const source = `
local FIXTURE = ${lua({ entityFollow, profileCollection, organizationCollection, entity, follows, profile, organization, records })}
local NULL_VALUE = {}
local calls = {}
local function decode_cursor(value)
  local version = tonumber(value:match('"v":(%d+)'))
  local direction = value:match('"d":"([^"]*)"')
  local timestamp = value:match('"t":"([^"]*)"')
  local uri = value:match('"u":"([^"]*)"')
  if not version or not direction or not timestamp or not uri then error('invalid cursor JSON') end
  return { v = version, d = direction, t = timestamp, u = uri }
end
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    if value:sub(1, 1) == '{' then return decode_cursor(value) end
    local decoded = value:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
    return decode_cursor(decoded)
  end,
  encode = function(value)
    return string.format('{"v":%d,"d":"%s","t":"%s","u":"%s"}', value.v, value.d, value.t, value.u)
  end,
}
toarray = function(value) return value end
params = { entity = FIXTURE.entity, limit = '1' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then return FIXTURE.follows end
    if collection == FIXTURE.profileCollection then return { FIXTURE.profile } end
    if collection == FIXTURE.organizationCollection then return { FIXTURE.organization } end
    error('unexpected query collection ' .. tostring(collection))
  end,
}
dofile('lua/endpoints/listEntityFollowers.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.followers == 1 and result.cursor ~= nil and result.totalCount == 5)
local item = result.followers[1]
assert(item.did == FIXTURE.follows[1].did and item.follow.did == FIXTURE.follows[1].did)
assert(item['$type'] == 'app.certified.graph.listEntityFollowers#entityFollowerView')
assert(item.follow['$type'] == 'app.certified.graph.getEntityFollow#entityFollowRecordView')
assert(item.follow.indexedAt == NULL_VALUE and item.follow.uri == FIXTURE.follows[1].uri)
assert(item.profile.did == FIXTURE.follows[1].did and item.profile.record.displayName == 'Incoming follower')
assert(item.organization.did == FIXTURE.follows[1].did and item.organization.record.organizationType[1] == 'nonprofit')
assert(item.profile['$type'] == nil and item.organization['$type'] == nil, 'shared sidecar views are not entity-follow view types')
assert(#calls == 3)
assert(calls[1].sql:find("collection = '" .. FIXTURE.entityFollow .. "'", 1, true) and calls[1].values[1] == FIXTURE.entity)
assert(calls[1].sql:find("record::jsonb->'subject'->>'uri' = $1", 1, true))
assert(calls[2].sql:find("collection = '" .. FIXTURE.profileCollection .. "'", 1, true) and calls[2].values[1] == FIXTURE.follows[1].did and calls[2].values[2] == nil)
assert(calls[3].sql:find("collection = '" .. FIXTURE.organizationCollection .. "'", 1, true) and calls[3].values[1] == FIXTURE.follows[1].did and calls[3].values[2] == nil)
local token_json = result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
local token = decode_cursor(token_json)
assert(token.u == FIXTURE.follows[1].uri and token.d == 'desc')
`;
  runLua("listEntityFollowers", source);
});

test("listEntityFollowers retains the deduplicated total on an empty beyond-end page", () => {
  const entity = "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.entity.feature/target";
  const cursor = Buffer.from(
    JSON.stringify({
      v: 1,
      d: "desc",
      t: "2025-01-01T00:00:00.000000Z",
      u: `at://${actor}/${entityFollow}/cursor`,
    }),
    "utf8",
  ).toString("hex");
  const source = `
local FIXTURE = ${lua({ actor, entityFollow, entity })}
local calls = {}
local totalCount = 4
local NULL_VALUE = {}
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    return {
      v = tonumber(value:match('"v":(%d+)')),
      d = value:match('"d":"([^"]*)"'),
      t = value:match('"t":"([^"]*)"'),
      u = value:match('"u":"([^"]*)"'),
    }
  end,
}
toarray = function(value) return value end
params = { entity = FIXTURE.entity, limit = '1', sortDirection = 'desc', cursor = '${cursor}' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then
      if sql:find('LEFT JOIN page', 1, true) then return { { total_count = totalCount } } end
      return {}
    end
    error('empty follower pages must not hydrate sidecars')
  end,
}
dofile('lua/endpoints/listEntityFollowers.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.followers == 0 and result.cursor == nil)
assert(result.totalCount == 4 and type(result.totalCount) == 'number')
assert(#calls == 1)
local sql = calls[1].sql
assert(sql:find('total AS (SELECT COUNT(*) AS total_count FROM representatives)', 1, true))
assert(sql:find('LEFT JOIN page ON TRUE', 1, true), 'preserve the aggregate row when the cursor yields no page rows')
totalCount = 0
ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.followers == 0 and result.totalCount == 0, 'an empty relationship set returns a numeric zero')
assert(#calls == 2)
`;
  runLua("listEntityFollowers", source);
});

test("listEntityFollowing returns hydrated ActivityView and CollectionView unions without expanding collection items", () => {
  const activityDid = "did:plc:cccccccccccccccccccccccc";
  const collectionDid = "did:plc:dddddddddddddddddddddddd";
  const activityCollection = "org.hypercerts.claim.activity";
  const collectionCollection = "org.hypercerts.collection";
  const activityUri = `at://${activityDid}/${activityCollection}/activity-one`;
  const legacyContributorUri = `at://${activityDid}/org.hypercerts.claim.contributorInformation/legacy`;
  const collectionUri = `at://${collectionDid}/${collectionCollection}/collection-one`;
  const rawCollection = {
    $type: collectionCollection,
    title: "Root collection",
    createdAt: "2025-01-01T00:00:00Z",
    items: [{ itemIdentifier: { uri: activityUri, cid: "bafy-item-version" }, itemWeight: "1" }],
  };
  const follows = [
    {
      uri: `at://${actor}/${entityFollow}/activity-follow`,
      did: actor,
      cid: "bafy-fa",
      indexed_at: null,
      record: "follow-activity",
      sort_timestamp: "2025-01-03T00:00:00.000000Z",
      follow_record: {
        $type: entityFollow,
        subject: { uri: activityUri },
        createdAt: "2025-01-03T00:00:00Z",
      },
    },
    {
      uri: `at://${actor}/${entityFollow}/collection-follow`,
      did: actor,
      cid: "bafy-fc",
      indexed_at: null,
      record: "follow-collection",
      sort_timestamp: "2025-01-02T00:00:00.000000Z",
      follow_record: {
        $type: entityFollow,
        subject: { uri: collectionUri },
        createdAt: "2025-01-02T00:00:00Z",
      },
    },
  ];
  const activity = {
    uri: activityUri,
    did: activityDid,
    cid: "bafy-activity-latest",
    indexed_at: null,
    record: "activity-record",
    target_record: {
      $type: activityCollection,
      title: "Resolved activity",
      createdAt: "2025-01-01T00:00:00Z",
      contributors: [
        legacyContributorUri,
        { contributorIdentity: { identity: activityDid }, contributionWeight: "retained" },
      ],
    },
  };
  const collection = {
    uri: collectionUri,
    did: collectionDid,
    cid: "bafy-collection-latest",
    indexed_at: null,
    record: "collection-record",
    target_record: rawCollection,
  };
  const records = Object.fromEntries([
    ...follows.map(({ record, follow_record }) => [record, follow_record]),
    [activity.record, activity.target_record],
    [collection.record, collection.target_record],
  ]);
  const source = `
local NULL_VALUE = {}
local FIXTURE = ${lua({ entityFollow, activityCollection, collectionCollection, featureCollection, profileCollection, organizationCollection, activityUri, collectionUri, follows, activity, collection, records })}
local calls = {}
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    error('unexpected JSON decode input ' .. tostring(value))
  end,
}
toarray = function(value) return value end
params = { actor = '${actor}', limit = '2' }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then return FIXTURE.follows end
    if collection == FIXTURE.activityCollection then return { FIXTURE.activity } end
    if collection == FIXTURE.collectionCollection then return { FIXTURE.collection } end
    if collection == FIXTURE.profileCollection or collection == FIXTURE.organizationCollection then return {} end
    error('unexpected query collection ' .. tostring(collection))
  end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.entities == 2 and result.cursor == nil)
local activity_item, collection_item = result.entities[1], result.entities[2]
assert(activity_item['$type'] == 'app.certified.graph.listEntityFollowing#entityFollowingItem')
assert(activity_item.follow['$type'] == 'app.certified.graph.getEntityFollow#entityFollowRecordView')
assert(activity_item.entity['$type'] == 'org.hypercerts.claim.getActivity#activityView')
assert(activity_item.uri == FIXTURE.activityUri and activity_item.entity.uri == FIXTURE.activityUri)
assert(activity_item.entity.cid == 'bafy-activity-latest' and activity_item.entity.indexedAt == NULL_VALUE)
assert(activity_item.entity.record.title == 'Resolved activity' and activity_item.entity.author.did == FIXTURE.activity.did)
assert(activity_item.entity.record.contributors[1] == '${legacyContributorUri}', 'followed activity source record must retain the legacy URI')
assert(#activity_item.entity.contributors == 1 and activity_item.entity.contributors[1].contributionWeight == 'retained')
assert(activity_item.entity.contributors[1].actor.did == FIXTURE.activity.did)
assert(activity_item.follow.uri == FIXTURE.follows[1].uri)
assert(collection_item['$type'] == 'app.certified.graph.listEntityFollowing#entityFollowingItem')
assert(collection_item.entity['$type'] == 'org.hypercerts.collection.getCollection#collectionView')
assert(collection_item.uri == FIXTURE.collectionUri and collection_item.entity.uri == FIXTURE.collectionUri)
assert(collection_item.entity.cid == 'bafy-collection-latest' and collection_item.entity.indexedAt == NULL_VALUE)
assert(collection_item.entity.record.items[1].itemIdentifier.uri == FIXTURE.activityUri)
assert(collection_item.entity.items == nil, 'collection hydration does not expand embedded items')
assert(collection_item.follow.uri == FIXTURE.follows[2].uri)
assert(calls[2].sql:find("collection = '" .. FIXTURE.activityCollection .. "'", 1, true) and calls[2].values[1] == FIXTURE.activityUri)
assert(calls[5].sql:find("collection = '" .. FIXTURE.collectionCollection .. "'", 1, true) and calls[5].values[1] == FIXTURE.collectionUri)
assert(calls[2].values[2] == nil and calls[5].values[2] == nil, 'target resolution binds URI, not a pinned CID')
for _, target_call in ipairs({ calls[2], calls[5] }) do
  assert(target_call.sql:find('SELECT DISTINCT ON (uri)', 1, true), 'choose the latest indexed row per followed URI')
  assert(target_call.sql:find('ORDER BY uri, COALESCE(indexed_at::timestamptz, created_at::timestamptz) DESC', 1, true))
end
`;
  runLua("listEntityFollowing", source);
});

test("listEntityFollowing preserves unresolved targets as null and propagates database and hydration failures", () => {
  const featureUri = `at://${author}/org.hypercerts.entity.feature/maybe-missing`;
  const unsupportedUri = `at://${author}/org.example.unsupported/record`;
  const follows = {
    missing: {
      uri: `at://${actor}/${entityFollow}/missing`,
      did: actor,
      cid: "bafy-missing-follow",
      indexed_at: null,
      record: "follow-missing",
      follow_record: {
        $type: entityFollow,
        subject: { uri: featureUri },
        createdAt: "2025-01-03T00:00:00Z",
      },
    },
    unsupported: {
      uri: `at://${actor}/${entityFollow}/unsupported`,
      did: actor,
      cid: "bafy-unsupported-follow",
      indexed_at: null,
      record: "follow-unsupported",
      follow_record: {
        $type: entityFollow,
        subject: { uri: unsupportedUri },
        createdAt: "2025-01-02T00:00:00Z",
      },
    },
  };
  const featureRecord = {
    $type: featureCollection,
    title: "Indexed feature",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const feature = {
    uri: featureUri,
    did: author,
    cid: "bafy-feature",
    indexed_at: null,
    record: "feature-target",
    feature_record: featureRecord,
  };
  const records = Object.fromEntries([
    ...Object.values(follows).map(({ record, follow_record }) => [record, follow_record]),
    [feature.record, feature.feature_record],
  ]);
  const source = `
local NULL_VALUE = {}
local FIXTURE = ${lua({ actor, author, entityFollow, featureCollection, profileCollection, organizationCollection, featureUri, unsupportedUri, follows, feature, records })}
local calls, active_mode = {}, nil
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    error('unexpected JSON decode input ' .. tostring(value))
  end,
}
toarray = function(value) return value end
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    if collection == FIXTURE.entityFollow then
      if active_mode == 'primary-failure' then error('injected primary failure') end
      return { active_mode == 'unsupported' and FIXTURE.follows.unsupported or FIXTURE.follows.missing }
    end
    if collection == FIXTURE.featureCollection then
      if active_mode == 'target-failure' then error('injected target failure') end
      if active_mode == 'missing' then return {} end
      return { FIXTURE.feature }
    end
    if collection == FIXTURE.profileCollection then
      if active_mode == 'hydration-failure' then error('injected profile failure') end
      return {}
    end
    if collection == FIXTURE.organizationCollection then return {} end
    error('unexpected query collection ' .. tostring(collection))
  end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
local function invoke(mode)
  active_mode = mode
  for index in pairs(calls) do calls[index] = nil end
  params = { actor = FIXTURE.actor, limit = '1' }
  return pcall(handle)
end
for _, mode in ipairs({ 'missing', 'unsupported' }) do
  local ok, result = invoke(mode)
  assert(ok, tostring(result))
  assert(#result.entities == 1 and result.entities[1].entity == NULL_VALUE and result.cursor == nil)
  assert(result.entities[1].uri == result.entities[1].follow.record.subject.uri)
  assert(result.entities[1].follow.uri ~= nil, 'unresolved targets retain the raw relationship')
  assert(#calls == (mode == 'missing' and 2 or 1), 'unsupported targets do not trigger target hydration')
end
for _, mode in ipairs({ 'primary-failure', 'target-failure', 'hydration-failure' }) do
  local ok, result = invoke(mode)
  assert(not ok, 'operational failure must not return an empty or partial page')
  local expected = mode == 'hydration-failure' and 'CollectionQueryFailed:' or 'EntityFollowQueryFailed:'
  assert(tostring(result):find(expected, 1, true), tostring(result))
end
`;
  runLua("listEntityFollowing", source);
});

test("entity-follow module owns its view Lexicons and declares their shared dependencies", async () => {
  const rootManifest = JSON.parse(await readFile(`${root}/manifest.json`, "utf8"));
  const modulePath = "modules/entity-follow/manifest.json";
  assert.ok(rootManifest.modules.includes(modulePath));

  const moduleManifest = JSON.parse(await readFile(`${root}/${modulePath}`, "utf8"));
  const moduleIds = moduleManifest.assets.map(({ id }) => id).sort();
  assert.deepEqual(
    moduleIds,
    [
      "app.certified.graph.getEntityFollow",
      "app.certified.graph.getEntityFollows",
      "app.certified.graph.listEntityFollowers",
      "app.certified.graph.listEntityFollowing",
      "xrpc.query:app.certified.graph.getEntityFollow",
      "xrpc.query:app.certified.graph.getEntityFollows",
      "xrpc.query:app.certified.graph.listEntityFollowers",
      "xrpc.query:app.certified.graph.listEntityFollowing",
    ].sort(),
  );

  const moduleManifests = await Promise.all(
    rootManifest.modules.map(async (path) =>
      JSON.parse(await readFile(resolve(root, path), "utf8")),
    ),
  );
  const assets = moduleManifests.flatMap(({ assets: moduleAssets }) => moduleAssets);
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  assert.equal(assetsById.size, assets.length, "each installable asset has one owning module");
  for (const asset of assets) {
    for (const dependency of asset.dependsOn ?? []) {
      assert.ok(
        assetsById.has(dependency),
        `${asset.id} depends on an asset outside the install bundle: ${dependency}`,
      );
    }
  }

  const record = assetsById.get("app.certified.graph.entityFollow");
  assert.equal(record.config.backfill, true);
  assert.deepEqual(record.dependsOn, ["app.certified.signature.defs"]);
  assert.deepEqual(assetsById.get("app.certified.graph.getEntityFollow").dependsOn, [
    "app.certified.graph.entityFollow",
  ]);
  assert.deepEqual(assetsById.get("app.certified.graph.listEntityFollowers").dependsOn, [
    "app.certified.graph.getEntityFollow",
    "org.hypercerts.api.defs",
  ]);
  const following = assetsById.get("app.certified.graph.listEntityFollowing");
  for (const viewOwner of [
    "org.hypercerts.claim.getActivity",
    "org.hypercerts.collection.getCollection",
    "org.hypercerts.collection.listCollectionItems",
  ])
    assert.ok(following.dependsOn.includes(viewOwner));

  const expectedValidationIds = [
    "app.certified.defs",
    "app.certified.graph.entityFollow",
    "app.certified.graph.getEntityFollow",
    "app.certified.graph.getEntityFollows",
    "app.certified.graph.listEntityFollowers",
    "app.certified.graph.listEntityFollowing",
    "app.certified.signature.defs",
    "com.atproto.repo.strongRef",
    "org.hypercerts.api.defs",
    "org.hypercerts.claim.getActivity",
    "org.hypercerts.collection.getCollection",
    "org.hypercerts.collection.listCollectionItems",
    "org.hypercerts.entity.feature",
  ];
  const validationSources = new Map(
    rootManifest.validationLexicons.map((source) => [source.id, source]),
  );
  for (const id of expectedValidationIds)
    assert.ok(validationSources.has(id), `missing schema validation dependency ${id}`);
  assert.equal(
    validationSources.get("app.certified.graph.entityFollow").packagePath,
    "lexicons/app/certified/graph/entityFollow.json",
  );
  assert.equal(
    validationSources.get("app.certified.defs").packagePath,
    "lexicons/app/certified/defs.json",
  );

  const localLexicons = new Map();
  for (const source of rootManifest.validationLexicons.filter(({ path }) => path)) {
    const document = JSON.parse(await readFile(resolve(root, source.path), "utf8"));
    assert.equal(document.id, source.id);
    localLexicons.set(document.id, document);
  }
  const apiDefs = localLexicons.get("org.hypercerts.api.defs");
  assert.deepEqual(apiDefs.defs.profileView.nullable, ["indexedAt"]);
  assert.deepEqual(apiDefs.defs.organizationView.nullable, ["indexedAt"]);
  for (const id of [
    "app.certified.graph.getEntityFollow",
    "app.certified.graph.getEntityFollows",
    "app.certified.graph.listEntityFollowers",
    "app.certified.graph.listEntityFollowing",
  ]) {
    const asset = assetsById.get(id);
    const source = JSON.parse(
      await readFile(resolve(`${root}/modules/entity-follow`, asset.path), "utf8"),
    );
    assert.equal(source.id, id);
    assert.equal(asset.config.backfill, false);
  }
  const get = localLexicons.get("app.certified.graph.getEntityFollow");
  const getBatch = localLexicons.get("app.certified.graph.getEntityFollows");
  const followers = localLexicons.get("app.certified.graph.listEntityFollowers");
  const followingDoc = localLexicons.get("app.certified.graph.listEntityFollowing");
  assert.deepEqual(get.defs.entityFollowRecordView.nullable, ["indexedAt"]);
  assert.deepEqual(followers.defs.entityFollowerView.nullable, ["profile", "organization"]);
  assert.deepEqual(
    followers.defs.entityFollowerView.properties.follow.ref,
    "app.certified.graph.getEntityFollow#entityFollowRecordView",
  );
  const followingItem = followingDoc.defs.entityFollowingItem;
  assert.deepEqual(followingItem.properties.entity.refs, [
    "org.hypercerts.claim.getActivity#activityView",
    "org.hypercerts.collection.getCollection#collectionView",
    "org.hypercerts.collection.listCollectionItems#featureView",
  ]);
  assert.deepEqual(
    followingItem.properties.follow.ref,
    "app.certified.graph.getEntityFollow#entityFollowRecordView",
  );
  assert.deepEqual(Object.keys(get.defs.main.parameters.properties).sort(), ["actor", "entity"]);
  assert.deepEqual(Object.keys(getBatch.defs.main.parameters.properties).sort(), [
    "actor",
    "entities",
  ]);
  assert.equal(getBatch.defs.main.parameters.properties.entities.minLength, 1);
  assert.equal(getBatch.defs.main.parameters.properties.entities.maxLength, 100);
  assert.deepEqual(getBatch.defs.output.required, ["results"]);
  assert.equal(
    getBatch.defs.entityFollowResult.properties.follow.ref,
    "app.certified.graph.getEntityFollow#entityFollowRecordView",
  );
  assert.deepEqual(getBatch.defs.entityFollowResult.nullable, ["follow"]);
  assert.deepEqual(get.defs.output.required, ["follow"]);
  assert.deepEqual(get.defs.output.nullable, ["follow"]);
  assert.equal(followers.defs.main.parameters.properties.limit.minimum, 1);
  assert.equal(followers.defs.main.parameters.properties.limit.maximum, 100);
  assert.deepEqual(followers.defs.output.required, ["followers", "totalCount"]);
  assert.equal(followers.defs.output.properties.totalCount.type, "integer");
  assert.equal(followers.defs.output.properties.totalCount.minimum, 0);
  assert.equal(followingDoc.defs.main.parameters.properties.includeTotal.default, false);
  assert.equal(followingDoc.defs.main.parameters.properties.collectionTypes.maxLength, 100);
  assert.equal(followingDoc.defs.output.properties.totalCount.minimum, 0);
  assert.deepEqual(followingDoc.defs.output.required, ["entities"]);
  assert.equal(followingDoc.defs.main.parameters.properties.limit.minimum, 1);
  assert.equal(followingDoc.defs.main.parameters.properties.limit.maximum, 100);
});

test("listEntityFollowing names unknown query parameters in InvalidRequest diagnostics", () => {
  const source = `
local NULL_VALUE = {}
json = { decode = function(value) if value == 'null' then return NULL_VALUE end return {} end }
toarray = function(values) return values end
params = { actor = '${actor}', bogus = '1' }
local calls = 0
db = {
  backend = function() return 'postgres' end,
  raw = function() calls = calls + 1; return {} end,
}
dofile('lua/endpoints/listEntityFollowing.lua')
local ok, result = pcall(handle)
assert(not ok)
assert(tostring(result) == 'InvalidRequest: unknown query parameter: bogus', tostring(result))
assert(calls == 0, 'unknown parameters must be rejected before database access')
`;
  runLua("listEntityFollowing", source);
});

test("getEntityFollows preserves request order and duplicates, matches target URIs, and returns raw nullable views", () => {
  const missingEntity = `at://${author}/org.example.unsupported/missing`;
  const rows = [
    {
      target: entityUri,
      uri: `at://${actor}/${entityFollow}/3jzfcijpj2z2a`,
      did: actor,
      cid: "bafy-earliest-entity-follow",
      indexed_at: "2025-01-03T00:00:00Z",
      record: "entity-follow-earliest",
      follow_record: {
        $type: entityFollow,
        subject: { $type: "app.certified.defs#recordSubject", uri: entityUri },
        createdAt: "2025-01-01T00:00:00Z",
      },
    },
    {
      target: nextEntityUri,
      uri: `at://${actor}/${entityFollow}/other-target`,
      did: actor,
      cid: "bafy-other-entity-follow",
      indexed_at: null,
      record: "entity-follow-other",
      follow_record: {
        $type: entityFollow,
        subject: { $type: "app.certified.defs#recordSubject", uri: nextEntityUri },
        createdAt: "2025-01-02T00:00:00Z",
      },
    },
  ];
  const records = Object.fromEntries(
    rows.map(({ record, follow_record }) => [record, follow_record]),
  );
  const source = `
local FIXTURE = ${lua({ actor, entityUri, nextEntityUri, missingEntity, entityFollow, rows, records })}
local NULL_VALUE, calls = {}, {}
json = {
  decode = function(value)
    if value == 'null' then return NULL_VALUE end
    if FIXTURE.records[value] then return FIXTURE.records[value] end
    error('unexpected JSON decode input ' .. tostring(value))
  end,
}
toarray = function(values) return values end
params = { actor = FIXTURE.actor, entities = { FIXTURE.entityUri, FIXTURE.nextEntityUri, FIXTURE.missingEntity, FIXTURE.entityUri } }
db = {
  backend = function() return 'postgres' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    local collection = sql:match("collection = '([^']+)'")
    return FIXTURE.rows
  end,
}
dofile('lua/endpoints/getEntityFollows.lua')
local ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.results == 4)
assert(result.results[1].entity == FIXTURE.entityUri and result.results[1].follow.uri == FIXTURE.rows[1].uri)
assert(result.results[2].entity == FIXTURE.nextEntityUri and result.results[2].follow.uri == FIXTURE.rows[2].uri)
assert(result.results[3].entity == FIXTURE.missingEntity and result.results[3].follow == NULL_VALUE)
assert(result.results[4].entity == FIXTURE.entityUri and result.results[4].follow.uri == FIXTURE.rows[1].uri)
assert(result.results[1].follow['$type'] == 'app.certified.graph.getEntityFollow#entityFollowRecordView')
assert(result.results[2].follow.indexedAt == NULL_VALUE)
assert(result.results[1].follow.record.subject.uri == FIXTURE.entityUri and result.results[1].follow.profile == nil)
assert(#calls == 1, 'all targets must be resolved with one database query and no hydration')
assert(calls[1].sql:find("collection = '" .. FIXTURE.entityFollow .. "'", 1, true) and calls[1].values[1] == FIXTURE.actor)
assert(#calls[1].values == 4 and calls[1].values[2] == FIXTURE.entityUri and calls[1].values[3] == FIXTURE.nextEntityUri and calls[1].values[4] == FIXTURE.missingEntity)
assert(calls[1].sql:find('WITH requested(target) AS (VALUES ($2::text), ($3::text), ($4::text))', 1, true))
assert(calls[1].sql:find("record::jsonb->'subject'->>'uri'", 1, true))
assert(calls[1].sql:find('DISTINCT ON (requested.target)', 1, true))
assert(calls[1].sql:find('ORDER BY requested.target, sorted.sort_at ASC, uri ASC', 1, true))
assert(not calls[1].sql:find("record::jsonb->'subject'->>'cid'", 1, true), 'entity relationships match by URI independently of CID')
`;
  runLua("getEntityFollows", source);
});

test("getEntityFollows rejects malformed collection NSIDs but accepts valid arbitrary collections", () => {
  const malformedEntityUri = `at://${author}/bad%20collection/key`;
  const arbitraryCollectionUri = `at://${author}/com.example.arbitrary/key`;
  const source = `
local NULL_VALUE, calls = {}, 0
json = { decode = function(value) if value == 'null' then return NULL_VALUE end return {} end }
toarray = function(values) return values end
params = { actor = '${actor}', entities = { '${malformedEntityUri}' } }
db = {
  backend = function() return 'postgres' end,
  raw = function() calls = calls + 1; return {} end,
}
dofile('lua/endpoints/getEntityFollows.lua')
local ok, result = pcall(handle)
assert(not ok and tostring(result):find('InvalidRequest: each entities value must be full AT-URI with a DID authority and valid collection NSID', 1, true), tostring(result))
assert(calls == 0, 'malformed collection NSIDs must be rejected before querying')

params = { actor = '${actor}', entities = { '${arbitraryCollectionUri}' } }
ok, result = pcall(handle)
assert(ok, tostring(result))
assert(#result.results == 1 and result.results[1].entity == '${arbitraryCollectionUri}')
assert(result.results[1].follow == NULL_VALUE, 'valid arbitrary collection NSIDs remain accepted when no follow exists')
assert(calls == 1, 'valid arbitrary collections reach the database lookup')
`;
  runLua("getEntityFollows", source);
});

test("getEntityFollows rejects invalid or oversized target arrays before querying and surfaces database failures", () => {
  const oversizedUris = Array.from(
    { length: 3 },
    (_, index) => `at://${author}/${"x".repeat(2500)}/target-${index}`,
  );
  const invalidSource = `
local calls = 0
json = { decode = function(value) if value == 'null' then return {} end return {} end }
toarray = function(values) return values end
params = REQUEST_PARAMS
db = {
  backend = function() return 'postgres' end,
  raw = function() calls = calls + 1; return {} end,
}
dofile('lua/endpoints/getEntityFollows.lua')
local ok, result = pcall(handle)
assert(not ok and tostring(result):find('InvalidRequest:', 1, true), tostring(result))
assert(calls == 0, 'invalid batch requests must fail before querying')
`;
  for (const params of [
    { actor, entities: [] },
    { actor },
    { actor, entities: [entityUri, "not-an-at-uri"] },
    { actor, entities: [`at://${author}/org.example.collection/.`] },
    { actor, entities: Array(101).fill(entityUri) },
    { actor, entities: oversizedUris },
    { actor, entities: [entityUri], unexpected: "value" },
    { actor: "alice.example", entities: [entityUri] },
  ]) {
    const source = invalidSource.replace("REQUEST_PARAMS", lua(params));
    runLua("getEntityFollows", source);
  }

  const failureSource = `
json = { decode = function(value) if value == 'null' then return {} end return {} end }
toarray = function(values) return values end
params = { actor = '${actor}', entities = { '${entityUri}' } }
db = {
  backend = function() return 'postgres' end,
  raw = function() error('fixture database failure') end,
}
dofile('lua/endpoints/getEntityFollows.lua')
local ok, result = pcall(handle)
assert(not ok and tostring(result):find('EntityFollowQueryFailed:', 1, true), tostring(result))
`;
  runLua("getEntityFollows", failureSource);
});
