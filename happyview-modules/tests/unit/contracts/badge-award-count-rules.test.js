// includeAwardCount on listBadgeDefinitions, searchBadgeDefinitions and
// getBadgeDefinition (TECH-962). awardCount counts award records, not
// recipients: the visible awards listBadgeAwards returns for the definition's
// URI with responses accepted and unanswered, restricted to the definition's
// allowedIssuers DIDs when it names any. Runs the generated handlers on PGlite
// with HappyView's schema and the validator's migrations. The counting rules
// against a fake database are in tooling/badge-award-count.test.js.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#138.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";
import { luaPool, runCases } from "../list-cases/harness.js";

const DEFINITION = "app.certified.badge.definition";
const AWARD = "app.certified.badge.award";
const RESPONSE = "app.certified.badge.response";
const ISSUER = "did:plc:countissuer";
const OTHER = "did:plc:countother";
const ENDPOINTS = ["listBadgeDefinitions", "searchBadgeDefinitions", "getBadgeDefinition"];

// Records are created one minute apart in the order they are built.
const tick = clock();
function record(did, collection, value) {
  const { minute, at } = tick();
  return recordRow(did, collection, `c${minute}`, value, { at });
}

const definition = (title, extra = {}) => record(ISSUER, DEFINITION, { title, ...extra });
const award = (target, subject, did = ISSUER, badge = { uri: target.uri, cid: target.cid }) =>
  record(did, AWARD, { badge, subject });
const response = (recipient, target, answer) =>
  record(recipient, RESPONSE, {
    badgeAward: { uri: target.uri, cid: target.cid },
    response: answer,
  });

// One long-lived Lua worker: starting a process per handler run is the slow part.
const lua = luaPool(1);

// One handler run on the database: its queries (an array) and its outcome.
async function call(database, endpoint, params) {
  const [{ calls, outcome }] = await runHandler(
    database,
    handlerSource(endpoint),
    [{ name: endpoint, params }],
    undefined,
    lua.run,
  );
  return { calls: Object.values(calls), outcome };
}

async function result(database, endpoint, params) {
  const { outcome } = await call(database, endpoint, params);
  assert.ifError(outcome.error);
  return outcome.result;
}

// The awardCount a handler reports for one definition.
async function awardCount(database, target, endpoint = "getBadgeDefinition") {
  if (endpoint === "getBadgeDefinition") {
    const view = (await result(database, endpoint, { uri: target.uri, includeAwardCount: "true" }))
      .badgeDefinition;
    return view.awardCount;
  }
  const { badgeDefinitions } = await result(database, "listBadgeDefinitions", {
    uris: [target.uri],
    includeAwardCount: "true",
  });
  return badgeDefinitions[0].awardCount;
}

// What listBadgeAwards reports as totalCount for the definition, as a client asks it.
async function listedTotal(database, target, authors) {
  const params = {
    badgeUris: [target.uri],
    responses: ["accepted", "unanswered"],
    includeTotal: "true",
    limit: "1",
    ...(authors && { authors }),
  };
  return (await result(database, "listBadgeAwards", params)).totalCount;
}

// Fixture: definitions for the counting rules, and a few more for paging.
const twice = definition("Twice to one subject");
const changedMind = definition("Accepted then rejected");
const emptyList = definition("Empty allow-list", { allowedIssuers: [] });
const versioned = definition("Older definition version");
const paged = Array.from({ length: 5 }, (_, index) => definition(`Paged ${index}`));

const sameSubjectA = award(twice, "did:plc:samesubject");
const sameSubjectB = award(twice, { $type: "app.certified.defs#did", did: "did:plc:samesubject" });
const turnedDown = award(changedMind, "did:plc:mind");
const fromAnyone = award(emptyList, "did:plc:anyone", OTHER);
const staleDefinition = award(versioned, "did:plc:stale", ISSUER, {
  uri: versioned.uri,
  cid: "cid-older-definition",
});
const uriOnly = award(versioned, "did:plc:urionly", ISSUER, { uri: versioned.uri });
const pagedAwards = paged.flatMap((target, index) =>
  Array.from({ length: index }, (_, n) => award(target, `did:plc:paged${index}x${n}`)),
);

const shared = await createDatabase();
after(async () => {
  lua.close();
  await shared.close();
});
await seedRecords(shared, [
  ...[twice, changedMind, emptyList, versioned, ...paged],
  ...[sameSubjectA, sameSubjectB, turnedDown, fromAnyone, staleDefinition, uriOnly],
  ...pagedAwards,
  // Accepted first, rejected later: the later rejection decides.
  response("did:plc:mind", turnedDown, "accepted"),
  response("did:plc:mind", turnedDown, "rejected"),
]);

// A definition with awards and a response to delete, for a database of its own.
const deletions = definition("Deletions");
const kept = award(deletions, "did:plc:kept");
const removed = award(deletions, "did:plc:removed");
const answered = award(deletions, "did:plc:answered");
const accept = response("did:plc:answered", answered, "accepted");
const reject = response("did:plc:answered", answered, "rejected");

test("two awards of one definition to the same subject count as 2 (138-15)", async () => {
  for (const endpoint of ["getBadgeDefinition", "listBadgeDefinitions"]) {
    assert.equal(await awardCount(shared, twice, endpoint), 2, endpoint);
  }
  assert.equal(await listedTotal(shared, twice), 2);
});

test("a recipient who accepts and later rejects an award no longer counts (138-10)", async () => {
  assert.equal(await awardCount(shared, changedMind), 0);
  assert.equal(await listedTotal(shared, changedMind), 0);
});

test("allowedIssuers: [] lets awards from anyone count (138-14)", async () => {
  assert.equal(await awardCount(shared, emptyList), 1);
  assert.equal(await listedTotal(shared, emptyList), 1);
});

test("awards referencing an older definition CID or only the URI count by URI (138-17)", async () => {
  assert.equal(await awardCount(shared, versioned), 2);
  assert.equal(await awardCount(shared, versioned, "listBadgeDefinitions"), 2);
  assert.equal(await listedTotal(shared, versioned), 2);
});

test("a deleted award stops counting and a deleted response stops deciding (138-18)", async () => {
  const own = await createDatabase();
  try {
    const target = deletions;
    await seedRecords(own, [target, kept, removed, answered, accept, reject]);
    assert.equal(await awardCount(own, target), 2);

    // HappyView removes a deleted record's row.
    await own.query("DELETE FROM happyview_records WHERE uri = $1", [removed.uri]);
    assert.equal(await awardCount(own, target), 1, "deleted award");

    // With the later rejection deleted, the earlier acceptance decides again.
    await own.query("DELETE FROM happyview_records WHERE uri = $1", [reject.uri]);
    assert.equal(await awardCount(own, target), 2, "deleted response");
    assert.equal(await listedTotal(own, target), 2);
  } finally {
    await own.close();
  }
});

// The request each endpoint needs to return the `paged` definitions.
const baseParams = {
  listBadgeDefinitions: { authors: [ISSUER] },
  searchBadgeDefinitions: { search: "Paged" },
  getBadgeDefinition: { uri: paged[2].uri },
};

test("without includeAwardCount, or with false, no endpoint adds awardCount or a query (138-2, 138-3)", async () => {
  for (const endpoint of ENDPOINTS) {
    const absent = await call(shared, endpoint, baseParams[endpoint]);
    assert.ifError(absent.outcome.error);
    const views = absent.outcome.result.badgeDefinitions ?? [absent.outcome.result.badgeDefinition];
    assert.ok(views.length > 0, endpoint);
    assert.ok(
      views.every((view) => !("awardCount" in view)),
      `${endpoint}: no awardCount`,
    );
    assert.ok(
      absent.calls.every(({ sql }) => !sql.includes(AWARD)),
      `${endpoint}: no award query`,
    );
    for (const value of ["false", false]) {
      const off = await call(shared, endpoint, {
        ...baseParams[endpoint],
        includeAwardCount: value,
      });
      assert.deepEqual(off.calls, absent.calls, `${endpoint} ${typeof value} false: same queries`);
      assert.deepEqual(
        off.outcome,
        absent.outcome,
        `${endpoint} ${typeof value} false: same response`,
      );
    }
  }
});

test("a malformed or repeated includeAwardCount is rejected with InvalidRequest before any query (138-4)", () => {
  for (const endpoint of ENDPOINTS) {
    for (const value of ["yes", ["true", "true"]]) {
      const [{ calls, outcome }] = runCases(handlerSource(endpoint), [
        { name: endpoint, params: { ...baseParams[endpoint], includeAwardCount: value } },
      ]);
      assert.match(
        outcome.error ?? "",
        /^InvalidRequest: /,
        `${endpoint} ${JSON.stringify(value)}`,
      );
      // The harness encodes an empty call list as {}.
      assert.equal(Object.keys(calls).length, 0, `${endpoint} ${JSON.stringify(value)}: no query`);
    }
  }
});

test("includeAwardCount keeps page, order, cursor and totalCount, and counts only the page (138-20)", async () => {
  // Every definition ISSUER published, with its award count; paged[i] has i awards.
  const expectedCount = new Map([
    [twice.uri, 2],
    [changedMind.uri, 0],
    [emptyList.uri, 1],
    [versioned.uri, 2],
    ...paged.map((target, index) => [target.uri, index]),
  ]);
  const requests = [
    ["listBadgeDefinitions", { authors: [ISSUER], includeTotal: "true", limit: "2" }],
    ["listBadgeDefinitions", { authors: [ISSUER], sortDirection: "asc", limit: "3" }],
    ["searchBadgeDefinitions", { search: "Paged", limit: "2" }],
    ["searchBadgeDefinitions", { search: "Paged", sortBy: "createdAt", limit: "2" }],
  ];
  for (const [endpoint, first] of requests) {
    const pages = await walk(async (params) => {
      const label = `${endpoint} ${JSON.stringify(params)}`;
      const plain = await result(shared, endpoint, params);
      const counted = await call(shared, endpoint, { ...params, includeAwardCount: "true" });
      assert.ifError(counted.outcome.error);
      const withCounts = counted.outcome.result;
      const strip = ({ awardCount: _, ...view }) => view;
      assert.deepEqual(withCounts.badgeDefinitions.map(strip), plain.badgeDefinitions, label);
      assert.equal(withCounts.cursor, plain.cursor, `${label} cursor`);
      assert.equal(withCounts.totalCount, plain.totalCount, `${label} totalCount`);
      for (const view of withCounts.badgeDefinitions) {
        assert.equal(view.awardCount, expectedCount.get(view.uri), `${label} ${view.uri}`);
      }
      // The one count query binds exactly the returned page's URIs.
      const countQueries = counted.calls.filter(({ sql }) => sql.includes("award_count"));
      assert.equal(countQueries.length, 1, `${label}: one count query`);
      assert.deepEqual(
        Object.values(countQueries[0].binds ?? {}).toSorted(),
        withCounts.badgeDefinitions.map(({ uri }) => uri).toSorted(),
        `${label}: counts only the page`,
      );
      return plain;
    }, first);
    const seen = pages.flatMap((page) => page.badgeDefinitions.map(({ uri }) => uri));
    assert.equal(new Set(seen).size, seen.length, `${endpoint}: no duplicates`);
    for (const target of paged)
      assert.ok(seen.includes(target.uri), `${endpoint}: walked every page`);
  }
});
