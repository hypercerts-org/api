// sortBy=relevance on the five record searches ranks every match before cursor
// and limit; sortBy=createdAt (the default) keeps the earlier order. Runs the
// generated handlers on PGlite with HappyView's tables and the record
// validator's migrations.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#140.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { recordRow, stamp } from "../helpers/records.js";
import { walk as walkPages } from "../helpers/walk.js";
import { luaPool } from "../list-cases/harness.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const COLLECTION = "org.hypercerts.collection";
const BADGE = "app.certified.badge.definition";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const AUTHOR = "did:plc:ladderauthor";

const row = (did, collection, rkey, minute, value) =>
  recordRow(did, collection, rkey, value, { at: stamp(minute) });

const rkeyOf = (view) => view.uri.split("/").at(-1);
const didKey = (view) => view.did.slice("did:plc:".length);

// Each endpoint's way of storing a record with a name and another searched
// field, and of reading its key back from a result.
const ENDPOINTS = [
  {
    endpoint: "searchActivities",
    key: "activities",
    lexicon: "org.hypercerts.claim.searchActivities",
    id: rkeyOf,
    rows: (key, minute, name, other, did = AUTHOR) => [
      row(did, ACTIVITY, key, minute, { title: name, shortDescription: other }),
    ],
  },
  {
    endpoint: "searchCollections",
    key: "collections",
    lexicon: "org.hypercerts.collection.searchCollections",
    id: rkeyOf,
    rows: (key, minute, name, other, did = AUTHOR) => [
      row(did, COLLECTION, key, minute, { title: name, shortDescription: other }),
    ],
  },
  {
    endpoint: "searchBadgeDefinitions",
    key: "badgeDefinitions",
    lexicon: "app.certified.badge.searchBadgeDefinitions",
    id: rkeyOf,
    rows: (key, minute, name, other, did = AUTHOR) => [
      row(did, BADGE, key, minute, { title: name, description: other, badgeType: "endorsement" }),
    ],
  },
  {
    endpoint: "searchProfiles",
    key: "profiles",
    lexicon: "app.certified.actor.searchProfiles",
    id: didKey,
    rows: (key, minute, name, other) => [
      row(`did:plc:${key}`, PROFILE, "self", minute, { displayName: name, description: other }),
    ],
  },
  {
    endpoint: "searchOrganizations",
    key: "actors",
    lexicon: "app.certified.actor.searchOrganizations",
    id: didKey,
    rows: (key, minute, name, other) => [
      row(`did:plc:${key}`, ORGANIZATION, "self", minute, { legalName: name }),
      row(`did:plc:${key}`, PROFILE, "self", minute, { displayName: name, description: other }),
    ],
  },
];

// Names matching "forest" in each way, oldest first. Two share rank 2.
const LADDER = [
  ["described", "Wetland", "A forest nearby"],
  ["insideold", "Rainforest fund"],
  ["word", "Kenya forest"],
  ["prefix", "Forest restoration"],
  ["exact", "Forest"],
  ["insidenew", "Rainforest trust"],
  ["unrelated", "Mangroves"],
];
const BY_RELEVANCE = ["exact", "prefix", "word", "insidenew", "insideold", "described"];
const BY_RELEVANCE_ASC = ["exact", "prefix", "word", "insideold", "insidenew", "described"];
const BY_CREATED = ["insidenew", "exact", "prefix", "word", "insideold", "described"];

const collectionRow = (key, minute, name, other, did) =>
  ENDPOINTS[1].rows(key, minute, name, other, did);
const profile = (key, minute, name, other) => ENDPOINTS[3].rows(key, minute, name, other);

const SEPARATORS = [" ", "-", "_", ".", "@", "/"];
const rows = [
  ...ENDPOINTS.flatMap(({ rows: make }) =>
    LADDER.flatMap(([key, name, other], index) => make(key, index + 1, name, other)),
  ),
  // 140-6: a word starting with the term after each separator, between a
  // name prefix (oldest) and a newer substring match.
  ...collectionRow("sepprefix", 20, "Selva fund", undefined, "did:plc:separators"),
  ...SEPARATORS.flatMap((separator, index) =>
    collectionRow(
      `sep${index}`,
      21 + index,
      `Kenya${separator}selva`,
      undefined,
      "did:plc:separators",
    ),
  ),
  ...collectionRow("sepinside", 30, "Rioselva", undefined, "did:plc:separators"),
  // 140-13: organizations where both names match at different ranks; the
  // newest has the weakest best name.
  ...[
    ["orga", "Delta", "Rio delta"],
    ["orgb", "Big deltas", "Delta works"],
    ["orgc", "Subdelta", "Upper delta"],
    ["orgd", "Subdeltaic", "Nondelta"],
  ].flatMap(([key, legalName, displayName], index) => [
    row(`did:plc:${key}`, ORGANIZATION, "self", 40 + index, { legalName }),
    row(`did:plc:${key}`, PROFILE, "self", 40 + index, { displayName }),
  ]),
  row("did:plc:orge", ORGANIZATION, "self", 44, { legalName: "Acme" }),
  row("did:plc:orge", PROFILE, "self", 44, { displayName: "Eve", description: "A delta fan" }),
  // 140-18: matches that a filter keeps or drops.
  ...collectionRow("filterkeep", 50, "Baobab", undefined, "did:plc:filterkeep"),
  ...collectionRow("filterkeepold", 49, "Baobab grove", undefined, "did:plc:filterkeep"),
  ...collectionRow("filterdrop", 51, "Baobab", undefined, "did:plc:filterdrop"),
  row("did:plc:filterkeep", ACTIVITY, "filterkeep", 50, { title: "Baobab" }),
  row("did:plc:filterkeep", ACTIVITY, "filterkeepold", 49, { title: "Baobab grove" }),
  row("did:plc:filterdrop", ACTIVITY, "filterdrop", 51, { title: "Baobab" }),
  row("did:plc:filterkeep", ORGANIZATION, "self", 50, {
    legalName: "Baobab",
    visibility: "public",
  }),
  row("did:plc:filterdrop", ORGANIZATION, "self", 51, {
    legalName: "Baobab",
    visibility: "unlisted",
  }),
  // 140-20: records without a name that match on another field, newest.
  ...collectionRow("namelessold", 60, "Umbrella thorn", undefined, "did:plc:nameless"),
  row("did:plc:nameless", COLLECTION, "nameless", 61, { shortDescription: "Umbrella acacia" }),
  ...profile("umbrellaname", 60, "Umbrella thorn"),
  row("did:plc:umbrellanone", PROFILE, "self", 61, { description: "Umbrella acacia" }),
  // 140-21: literal % and _ in the term.
  ...[
    ["pctexact", "50%"],
    ["pctprefix", "50% fund"],
    ["pctword", "Give 50%"],
    ["pctinside", "x50%y"],
    ["pctdecoy", "500 fund"],
    ["underexact", "a_b"],
    ["underprefix", "a_b plan"],
    ["underword", "Plan a_b"],
    ["underinside", "xa_b"],
    ["underdecoy", "axb"],
  ].flatMap(([key, name], index) =>
    collectionRow(key, 80 - index, name, undefined, "did:plc:literal"),
  ),
  // 140-22: exactly two matches.
  ...collectionRow("twoold", 90, "Zanzibar coast", undefined, "did:plc:two"),
  ...collectionRow("twonew", 91, "Zanzibar reef", undefined, "did:plc:two"),
];

const db = await createDatabase();
// One long-lived Lua worker: starting a process per handler run is the slow part.
const lua = luaPool(1);
after(async () => {
  lua.close();
  await db.close();
});
await seedRecords(db, rows);

// The runner returns an empty Lua table, {}, when the handler made no query.
const queries = (calls) => (Array.isArray(calls) ? calls.length : 0);

async function call(endpoint, params) {
  const [{ calls, outcome }] = await runHandler(
    db,
    handlerSource(endpoint),
    [{ name: endpoint, params }],
    undefined,
    lua.run,
  );
  return { calls, outcome };
}

async function ok(endpoint, params) {
  const { outcome } = await call(endpoint, params);
  assert.ifError(outcome.error);
  return outcome.result;
}

// Every page of a walk, `limit` results at a time. No page is empty.
async function pages({ endpoint, key }, params, limit = "2") {
  return walkPages(
    async (next) => {
      const body = await ok(endpoint, next);
      assert.ok(body[key].length > 0, `${endpoint} returned an empty page`);
      return body;
    },
    { ...params, limit },
  );
}

async function walk(spec, params, limit) {
  return (await pages(spec, params, limit)).flatMap((body) => body[spec.key].map(spec.id));
}

const decodeCursor = (cursor) => JSON.parse(Buffer.from(cursor, "hex").toString("utf8"));

for (const spec of ENDPOINTS) {
  const { endpoint } = spec;
  const inLadder = (id) => LADDER.some(([key]) => key === id);

  test(`${endpoint} without sortBy keeps createdAt order and plain cursors (140-1)`, async () => {
    const walked = await pages(spec, { search: "forest" });
    const ids = walked.flatMap((body) => body[spec.key].map(spec.id)).filter(inLadder);
    assert.deepEqual(ids, BY_CREATED);
    for (const body of walked.slice(0, -1)) {
      const cursor = decodeCursor(body.cursor);
      assert.equal(cursor.v, 1);
      assert.equal(Object.hasOwn(cursor, "r"), false);
    }
  });

  test(`${endpoint} with sortBy=createdAt answers exactly as without sortBy (140-2)`, async () => {
    for (const sortDirection of ["desc", "asc"]) {
      assert.deepEqual(
        await pages(spec, { search: "forest", sortBy: "createdAt", sortDirection }),
        await pages(spec, { search: "forest", sortDirection }),
      );
    }
  });

  test(`${endpoint} rejects an unknown, empty or repeated sortBy before querying (140-3)`, async () => {
    for (const sortBy of ["score", "", ["relevance", "createdAt"]]) {
      const { calls, outcome } = await call(endpoint, { search: "forest", sortBy });
      assert.match(outcome.error ?? "", /^InvalidRequest: /, JSON.stringify(sortBy));
      assert.equal(queries(calls), 0);
    }
  });

  test(`${endpoint} with sortBy=relevance walks every match once, best first (140-11, 140-15)`, async () => {
    const ids = (await walk(spec, { search: "forest", sortBy: "relevance" })).filter(inLadder);
    assert.deepEqual(ids, BY_RELEVANCE);
    const asc = await walk(spec, { search: "forest", sortBy: "relevance", sortDirection: "asc" });
    assert.deepEqual(asc.filter(inLadder), BY_RELEVANCE_ASC);
  });

  test(`${endpoint} relevance and createdAt cursors are rejected by the other sortBy (140-16)`, async () => {
    const [relevance] = await pages(spec, { search: "forest", sortBy: "relevance" });
    const [plain] = await pages(spec, { search: "forest" });
    for (const params of [
      { search: "forest", cursor: relevance.cursor },
      { search: "forest", sortBy: "createdAt", cursor: relevance.cursor },
      { search: "forest", sortBy: "relevance", cursor: plain.cursor },
    ]) {
      const { calls, outcome } = await call(endpoint, { ...params, limit: "2" });
      assert.match(outcome.error ?? "", /^InvalidRequest: /, JSON.stringify(params));
      assert.equal(queries(calls), 0);
    }
  });

  test(`${endpoint} rejects a relevance cursor with another sortDirection (140-17)`, async () => {
    const [first] = await pages(spec, { search: "forest", sortBy: "relevance" });
    const { calls, outcome } = await call(endpoint, {
      search: "forest",
      sortBy: "relevance",
      sortDirection: "asc",
      cursor: first.cursor,
      limit: "2",
    });
    assert.match(outcome.error ?? "", /^InvalidRequest: /);
    assert.equal(queries(calls), 0);
  });

  test(`${endpoint} Lexicon asks clients to keep all other query parameters unchanged with a cursor (140-17)`, () => {
    // That cursors are bound to sortBy and sortDirection is in record-search-lexicon-conventions.
    const { cursor } = queryLexicon(spec.lexicon).defs.main.parameters.properties;
    assert.match(cursor.description, /keep all other query parameters unchanged/);
  });

  test(`${endpoint} with blank search and sortBy=relevance returns the createdAt matches (140-19)`, async () => {
    for (const search of ["", "  "]) {
      const relevance = await walk(spec, { search, sortBy: "relevance" }, "50");
      const created = await walk(spec, { search }, "50");
      assert.deepEqual(relevance, created, JSON.stringify(search));
    }
  });
}

test("searchCollections ranks a word prefix after every separator third (140-6)", async () => {
  const ids = await walk(
    ENDPOINTS[1],
    { search: "selva", sortBy: "relevance", authors: "did:plc:separators" },
    "3",
  );
  assert.deepEqual(ids, ["sepprefix", "sep5", "sep4", "sep3", "sep2", "sep1", "sep0", "sepinside"]);
});

test("searchOrganizations ranks by the better of legalName and displayName when both match (140-13)", async () => {
  const ids = await walk(ENDPOINTS[4], { search: "delta", sortBy: "relevance" });
  // orge matches only on its profile description, so it ranks last (140-8).
  assert.deepEqual(ids, ["orga", "orgb", "orgc", "orgd", "orge"]);
  assert.deepEqual(await walk(ENDPOINTS[4], { search: "delta" }), [
    "orge",
    "orgd",
    "orgc",
    "orgb",
    "orga",
  ]);
});

test("sortBy=relevance keeps the filtered match set and ranks it (140-18)", async () => {
  for (const [spec, filter] of [
    [ENDPOINTS[0], { authors: "did:plc:filterkeep" }],
    [ENDPOINTS[1], { authors: "did:plc:filterkeep" }],
  ]) {
    const created = await walk(spec, { search: "baobab", ...filter });
    const ranked = await walk(spec, { search: "baobab", sortBy: "relevance", ...filter });
    assert.deepEqual(created, ["filterkeep", "filterkeepold"]);
    assert.deepEqual(ranked, ["filterkeep", "filterkeepold"]);
    assert.deepEqual(ranked.toSorted(), created.toSorted());
  }
  const organizations = ENDPOINTS[4];
  for (const params of [{ visibility: "public" }, { excludeUnlisted: true }]) {
    const created = await walk(organizations, { search: "baobab", ...params });
    const ranked = await walk(organizations, { search: "baobab", sortBy: "relevance", ...params });
    assert.deepEqual(created, ["filterkeep"], JSON.stringify(params));
    assert.deepEqual(ranked, created, JSON.stringify(params));
  }
});

test("a record without a name that matches another field ranks last (140-20)", async () => {
  assert.deepEqual(
    await walk(ENDPOINTS[1], {
      search: "umbrella",
      sortBy: "relevance",
      authors: "did:plc:nameless",
    }),
    ["namelessold", "nameless"],
  );
  assert.deepEqual(await walk(ENDPOINTS[3], { search: "umbrella", sortBy: "relevance" }), [
    "umbrellaname",
    "umbrellanone",
  ]);
});

test("sortBy=relevance ranks percent and underscore literally without widening the match set (140-21)", async () => {
  const literal = { sortBy: "relevance", authors: "did:plc:literal" };
  assert.deepEqual(await walk(ENDPOINTS[1], { search: "50%", ...literal }), [
    "pctexact",
    "pctprefix",
    "pctword",
    "pctinside",
  ]);
  // "_" inside the term stays literal: xa_b contains the term mid-word (rank 2).
  assert.deepEqual(await walk(ENDPOINTS[1], { search: "a_b", ...literal }), [
    "underexact",
    "underprefix",
    "underword",
    "underinside",
  ]);
});

test("the last relevance page has no cursor, also when the matches fill it exactly (140-22)", async () => {
  const spec = ENDPOINTS[1];
  const params = { search: "zanzibar", sortBy: "relevance", authors: "did:plc:two" };
  const exact = await pages(spec, params, "2");
  assert.equal(exact.length, 1);
  assert.equal(Object.hasOwn(exact[0], "cursor"), false);
  const split = await pages(spec, params, "1");
  assert.equal(split.length, 2);
  assert.equal(Object.hasOwn(split[1], "cursor"), false);
});
