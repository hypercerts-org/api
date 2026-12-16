// All 21 endpoints with `uris` validate it with one shared parser, so a given
// mistake gets the same message everywhere. The seven that switched to the
// parser (listActivities, searchActivities, listCollections, searchCollections,
// listReceipts, listLocations, listAttachments) still accept and reject the
// same inputs. Accepted inputs on the lists are checked in
// list-cases/list-endpoints.test.js; the searches are checked here.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#141.
import assert from "node:assert/strict";
import test from "node:test";
import { baseParams, cursorFor } from "../list-cases/fixtures.js";
import { LuaTable, listCursorEndpoints, runCases } from "../list-cases/harness.js";

const endpoints = (await listCursorEndpoints()).filter(({ properties }) => properties.uris);
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const SWITCHED = [
  "org.hypercerts.claim.listActivities",
  "org.hypercerts.claim.searchActivities",
  "org.hypercerts.collection.listCollections",
  "org.hypercerts.collection.searchCollections",
  "org.hypercerts.funding.listReceipts",
  "app.certified.location.listLocations",
  "org.hypercerts.context.listAttachments",
];

/** The record collection each endpoint lists, read from its cursor fixture. */
function collectionOf(endpoint) {
  return cursorFor(endpoint, "desc").u.split("/")[3];
}

function uri(endpoint, rkey = "3kabcdefghijk", did = DID) {
  return `at://${did}/${collectionOf(endpoint)}/${rkey}`;
}

function run(endpoint, cases) {
  const base = baseParams(endpoint);
  return runCases(
    endpoint.source,
    cases.map(({ name, uris }) => ({ name, params: { ...base, uris } })),
  );
}

const noQueries = (calls) => Object.keys(calls).length === 0;

test("an invalid uris value gets the shared collection message on all 21 endpoints, without echoing it (141-5, 141-8)", () => {
  assert.equal(endpoints.length, 21);
  const ids = endpoints.map(({ id }) => id);
  for (const id of SWITCHED) assert.ok(ids.includes(id), `${id} has uris`);
  for (const endpoint of endpoints) {
    const expected = `InvalidRequest: each uris value must be a full ${collectionOf(endpoint)} AT-URI with a DID authority`;
    const good = uri(endpoint);
    const invalid = {
      "wrong collection": `at://${DID}/org.example.wrong/3kabcdefghijk`,
      "handle authority": good.replace(DID, "alice.example.com"),
      "dot record key": uri(endpoint, "."),
      "dot-dot record key": uri(endpoint, ".."),
      "513-character record key": uri(endpoint, "k".repeat(513)),
      "DID over 2048 characters": uri(endpoint, "r", `did:web:${"a".repeat(2041)}`),
      "query suffix": `${good}?cid=other`,
      "fragment suffix": `${good}#other`,
      "not a URI": "not-a-uri",
      "empty string": "",
      "over 8192 characters": `at://${DID}/${collectionOf(endpoint)}/${"k".repeat(8192)}`,
    };
    const results = run(
      endpoint,
      Object.entries(invalid).map(([name, value]) => ({ name, uris: [good, value] })),
    );
    for (const { name, calls, outcome } of results) {
      assert.equal(outcome.error, expected, `${endpoint.id}: ${name}`);
      assert.ok(noQueries(calls), `${endpoint.id}: ${name} queried the database`);
      // Every message contains the empty string, so only non-empty values can be echoed.
      if (invalid[name] !== "") {
        assert.ok(!outcome.error.includes(invalid[name]), `${endpoint.id}: ${name} echoed`);
      }
    }
  }
});

test("other uris shape errors get one message per kind across all 21 endpoints (141-6)", () => {
  const kinds = (endpoint) => {
    const good = uri(endpoint);
    return [
      { name: "101 copies", uris: Array.from({ length: 101 }, () => good) },
      {
        name: "101 distinct",
        uris: Array.from({ length: 101 }, (_, index) => uri(endpoint, `r${index}`)),
      },
      { name: "non-string entry", uris: [good, 7] },
      { name: "nested array entry", uris: [good, [good]] },
      { name: "keyed table", uris: { first: good } },
      {
        name: "sparse table",
        uris: new LuaTable([
          [1, good],
          [3, good],
        ]),
      },
      {
        name: "zero index",
        uris: new LuaTable([
          [0, good],
          [1, good],
        ]),
      },
    ];
  };
  const messages = new Map();
  for (const endpoint of endpoints) {
    for (const { name, calls, outcome } of run(endpoint, kinds(endpoint))) {
      assert.match(outcome.error ?? "", /^InvalidRequest: uris /, `${endpoint.id}: ${name}`);
      assert.ok(noQueries(calls), `${endpoint.id}: ${name} queried the database`);
      if (!messages.has(name)) messages.set(name, new Set());
      messages.get(name).add(outcome.error);
    }
  }
  for (const [name, set] of messages) {
    assert.equal(set.size, 1, `${name}: ${[...set].join(" | ")}`);
  }
});

test("valid uris filters are accepted and duplicates collapse on the searches with uris (141-7)", () => {
  const searches = endpoints.filter(({ id }) => !id.includes(".list"));
  assert.deepEqual(searches.map(({ id }) => id).toSorted(), [
    "app.certified.badge.searchBadgeDefinitions",
    "org.hypercerts.claim.searchActivities",
    "org.hypercerts.collection.searchCollections",
  ]);
  for (const endpoint of searches) {
    const one = uri(endpoint);
    const many = ["3kaaaaaaaaaaa", "3kbbbbbbbbbbb", "3kccccccccccc"].map((rkey) =>
      uri(endpoint, rkey),
    );
    const [single, scalar, several, duplicate, hundred, longest] = run(endpoint, [
      { name: "one", uris: [one] },
      { name: "one scalar", uris: one },
      { name: "many", uris: many },
      { name: "duplicate", uris: [one, one] },
      { name: "100 duplicates", uris: Array.from({ length: 100 }, () => one) },
      { name: "512-character record key", uris: [uri(endpoint, "k".repeat(512))] },
    ]);
    for (const record of [single, scalar, several, duplicate, hundred, longest]) {
      assert.equal(record.outcome.error, undefined, `${endpoint.id}: ${record.name}`);
      assert.ok(!noQueries(record.calls), `${endpoint.id}: ${record.name} reached no query`);
    }
    for (const same of [scalar, duplicate, hundred]) {
      assert.deepEqual(same.calls, single.calls, `${endpoint.id}: ${same.name} binds like one`);
    }
    const binds = JSON.stringify(several.calls[0].binds);
    for (const value of many) assert.ok(binds.includes(value), `${endpoint.id}: binds ${value}`);
    assert.ok(!several.calls[0].sql.includes(one), `${endpoint.id}: URIs are bound, not inlined`);
  }
});
