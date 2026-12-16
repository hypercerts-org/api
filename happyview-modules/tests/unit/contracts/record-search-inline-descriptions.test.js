// searchActivities and searchCollections also match the inline long description
// (description.value of an org.hypercerts.defs#descriptionString), never Leaflet
// documents or external description references. Runs the generated handlers on
// PGlite with HappyView's tables and the record validator's migrations.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#129.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { recordRow, stamp } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const COLLECTION = "org.hypercerts.collection";
const INLINE = "org.hypercerts.defs#descriptionString";
const AUTHOR = "did:plc:searchauthor";
const OTHER_AUTHOR = "did:plc:otherauthor";

const ENDPOINTS = [
  { collection: ACTIVITY, search: "searchActivities", list: "listActivities", key: "activities" },
  {
    collection: COLLECTION,
    search: "searchCollections",
    list: "listCollections",
    key: "collections",
  },
];

const inline = (value) => ({ $type: INLINE, value });

// The same record content as an activity and as a collection.
function records(rkey, minute, value, did = AUTHOR) {
  return [ACTIVITY, COLLECTION].map((collection) =>
    recordRow(did, collection, rkey, { title: `Record ${rkey}`, ...value }, { at: stamp(minute) }),
  );
}

const rows = [
  // 129-4: an external description reference whose URI holds the term.
  ...records("external", 1, {
    description: {
      $type: "com.atproto.repo.strongRef",
      uri: "at://did:plc:kilifiref/org.hypercerts.claim.activity/kilifiref",
      cid: "bafyreikilifiref",
    },
  }),
  // 129-6: the term only in shortDescription.
  ...records("short", 2, { shortDescription: "Seagrass meadows" }),
  // 129-8: LIKE wildcards only in the description, and a decoy they would match.
  ...records("wild", 3, { description: inline("Discount 100%_off today") }),
  ...records("wilddecoy", 4, { description: inline("Discount 100abcoff today") }),
  // 129-9: Markdown in the inline description.
  ...records("markdown", 5, { description: inline("Restoring **Tsavo** corridors") }),
  // 129-12: a description match by another author and of another type.
  ...records("filtered", 6, { type: "project", description: inline("Taita hills") }),
  ...records(
    "filterdecoy",
    7,
    { type: "program", description: inline("Taita hills") },
    OTHER_AUTHOR,
  ),
  // 129-13: the term in the title and the description.
  ...records("twice", 8, { title: "Lamu delta", description: inline("Lamu delta restoration") }),
  // 129-14: description-only matches, three with the same createdAt.
  ...records("page1", 20, { description: inline("Kakamega forest") }),
  ...records("page2", 21, { description: inline("Kakamega forest") }),
  ...records("page3", 21, { description: inline("Kakamega forest") }),
  ...records("page4", 21, { description: inline("Kakamega forest") }),
  ...records("page5", 22, { description: inline("Kakamega forest") }),
];

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);

async function call(endpoint, params) {
  const [{ calls, outcome }] = await runHandler(db, handlerSource(endpoint), [
    { name: endpoint, params },
  ]);
  return { calls, outcome };
}

async function ok(endpoint, params) {
  const { outcome } = await call(endpoint, params);
  assert.ifError(outcome.error);
  return outcome.result;
}

// The runner returns an empty Lua table, {}, when the handler made no query.
const queries = (calls) => (Array.isArray(calls) ? calls.length : 0);

const rkeys = (body, key) => body[key].map((view) => view.uri.split("/").at(-1));

async function found(endpoint, key, params) {
  return rkeys(await ok(endpoint, { limit: "100", ...params }), key);
}

for (const { search, list, key } of ENDPOINTS) {
  test(`${search} never matches an external description reference or its URI (129-4)`, async () => {
    assert.deepEqual(await found(search, key, { search: "kilifiref" }), []);
    assert.deepEqual(await found(search, key, { search: "strongRef" }), []);
  });

  test(`${search} still matches shortDescription alone (129-6)`, async () => {
    assert.deepEqual(await found(search, key, { search: "seagrass" }), ["short"]);
  });

  test(`${search} matches percent and underscore in a description literally (129-8)`, async () => {
    // A trigram-sized term and one too short for the trigram index.
    assert.deepEqual(await found(search, key, { search: "100%_off" }), ["wild"]);
    assert.deepEqual(await found(search, key, { search: "%_" }), ["wild"]);
  });

  test(`${search} matches a term inside Markdown description text (129-9)`, async () => {
    assert.deepEqual(await found(search, key, { search: "tsavo" }), ["markdown"]);
  });

  test(`${search} with blank or whitespace search returns the unfiltered list (129-11)`, async () => {
    const unfiltered = await found(list, key, {});
    assert.equal(unfiltered.length, rows.length / 2);
    for (const blank of ["", "   "]) {
      assert.deepEqual(await found(search, key, { search: blank }), unfiltered);
    }
  });

  test(`${search} returns a record matching in title and description once (129-13)`, async () => {
    assert.deepEqual(await found(search, key, { search: "lamu delta" }), ["twice"]);
  });

  test(`${search} pages description-only matches by createdAt and URI without repeats or gaps (129-14)`, async () => {
    for (const [sortDirection, expected] of [
      ["desc", ["page5", "page4", "page3", "page2", "page1"]],
      ["asc", ["page1", "page2", "page3", "page4", "page5"]],
    ]) {
      const pages = await walk((params) => ok(search, params), {
        search: "kakamega",
        sortDirection,
        limit: "2",
      });
      for (const body of pages) assert.ok(body[key].length > 0, "no empty page");
      assert.deepEqual(
        pages.flatMap((body) => rkeys(body, key)),
        expected,
        sortDirection,
      );
    }
  });

  // 129-15 and 129-16 also expect "unchanged from before"; that comparison is
  // response parity's (pnpm parity), so these tests pin the outcomes only.
  test(`${search} rejects malformed requests with their InvalidRequest messages before querying (129-15)`, async () => {
    for (const [params, message] of [
      [{}, "search is required"],
      [{ search: "kakamega", limit: "0" }, "limit must be an integer from 1 through 100"],
      [{ search: "kakamega", limit: "101" }, "limit must be an integer from 1 through 100"],
      [{ search: "kakamega", cursor: "zz" }, "cursor is malformed"],
      [{ search: "kakamega", unknown: "1" }, "unknown query parameter: unknown"],
      [{ search: ["kakamega", "taita"] }, "search must occur once"],
    ]) {
      const { calls, outcome } = await call(search, params);
      assert.equal(outcome.error, `InvalidRequest: ${message}`, JSON.stringify(params));
      assert.equal(queries(calls), 0, JSON.stringify(params));
    }
  });

  test(`${list} rejects a search parameter and lists all 13 records (129-16)`, async () => {
    const { calls, outcome } = await call(list, { search: "kakamega" });
    assert.equal(outcome.error, "InvalidRequest: unknown query parameter: search");
    assert.equal(queries(calls), 0);
    assert.equal((await found(list, key, {})).length, 13);
  });
}

test("searchActivities combines a description match with authors using AND (129-12)", async () => {
  assert.deepEqual(await found("searchActivities", "activities", { search: "taita" }), [
    "filterdecoy",
    "filtered",
  ]);
  assert.deepEqual(
    await found("searchActivities", "activities", { search: "taita", authors: AUTHOR }),
    ["filtered"],
  );
});

test("searchCollections combines a description match with types and authors using AND (129-12)", async () => {
  assert.deepEqual(
    await found("searchCollections", "collections", { search: "taita", types: "project" }),
    ["filtered"],
  );
  assert.deepEqual(
    await found("searchCollections", "collections", { search: "taita", authors: OTHER_AUTHOR }),
    ["filterdecoy"],
  );
});
