// Runs the generated search SQL on PGlite (in-process PostgreSQL) and pages
// through relevance-sorted results with the cursors the handlers return.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { runCases } from "../list-cases/harness.js";

const COLLECTION = "org.hypercerts.collection";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const AUTHOR = "did:plc:author";

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

let sequence = 0;
function row(did, collection, rkey, value) {
  sequence += 1;
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString();
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    record: JSON.stringify({ $type: collection, createdAt: stamp, ...value }),
    cid: `cid-${sequence}`,
    indexed_at: stamp,
  };
}

// Projects whose titles match "forest" in each way, oldest first. Two share
// rank 2, so their order falls back to newest first.
const projects = [
  row(AUTHOR, COLLECTION, "described", { title: "Wetland", shortDescription: "A forest nearby" }),
  row(AUTHOR, COLLECTION, "inside-old", { title: "Rainforest fund" }),
  row(AUTHOR, COLLECTION, "word", { title: "Kenya forest" }),
  row(AUTHOR, COLLECTION, "prefix", { title: "Forest restoration" }),
  row(AUTHOR, COLLECTION, "exact", { title: "Forest" }),
  row(AUTHOR, COLLECTION, "inside-new", { title: "Rainforest trust" }),
  row(AUTHOR, COLLECTION, "unrelated", { title: "Mangroves" }),
];
const byRelevance = ["exact", "prefix", "word", "inside-new", "inside-old", "described"];

// Accounts: an organization ranks by the better of its legal name and its
// profile's display name.
const accounts = [
  row("did:plc:a", PROFILE, "self", { displayName: "Forest Alliance" }),
  row("did:plc:a", ORGANIZATION, "self", { legalName: "Alliance AB" }),
  row("did:plc:b", PROFILE, "self", { displayName: "River people" }),
  row("did:plc:b", ORGANIZATION, "self", { legalName: "Forest" }),
  row("did:plc:c", PROFILE, "self", { displayName: "Eve", description: "Works in a forest" }),
];

async function database(rows) {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE happyview_records (
      uri text PRIMARY KEY, did text, collection text, rkey text,
      record text, cid text, indexed_at text, created_at text
    );
    CREATE SCHEMA hc_validation;
    CREATE TABLE hc_validation.invalid_records (uri text PRIMARY KEY, cid text, collection text);
  `);
  for (const r of rows) {
    await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $7)", [
      r.uri,
      r.did,
      r.collection,
      r.rkey,
      r.record,
      r.cid,
      r.indexed_at,
    ]);
  }
  return db;
}

// One page: the handler's primary query on PGlite, then the handler again on
// those rows for its response and next cursor.
async function page(db, endpoint, params) {
  // Without rows a counted page fails its count check, so only its SQL is used.
  const [captured] = runCases(source(endpoint), [{ name: endpoint, params }]);
  assert.ok(captured.calls[0], captured.outcome.error);
  const { sql, binds } = captured.calls[0];
  const queried = await db.query(sql, binds ?? []);
  // HappyView's db.raw leaves SQL NULL columns out of the row.
  const rows = queried.rows.map((found) =>
    Object.fromEntries(Object.entries(found).filter(([, value]) => value !== null)),
  );
  const [result] = runCases(source(endpoint), [{ name: endpoint, params, rowsByCall: [rows] }]);
  assert.ifError(result.outcome.error);
  return result.outcome.result;
}

async function walk(db, endpoint, key, params, id) {
  const seen = [];
  let cursor;
  do {
    const body = await page(db, endpoint, { ...params, limit: "2", ...(cursor && { cursor }) });
    seen.push(...body[key].map(id));
    cursor = body.cursor;
  } while (cursor);
  return seen;
}

const rkeyOf = (view) => view.uri.split("/").at(-1);

test("searchCollections with sortBy=relevance pages from best match to weakest", async () => {
  const db = await database(projects);
  try {
    const params = { search: "forest", sortBy: "relevance" };
    assert.deepEqual(
      await walk(db, "searchCollections", "collections", params, rkeyOf),
      byRelevance,
    );
    // Without sortBy the same matches come newest first, as before.
    assert.deepEqual(
      await walk(db, "searchCollections", "collections", { search: "forest" }, rkeyOf),
      ["inside-new", "exact", "prefix", "word", "inside-old", "described"],
    );
    // Ascending keeps the best matches first and puts older ties first.
    assert.deepEqual(
      await walk(
        db,
        "searchCollections",
        "collections",
        { ...params, sortDirection: "asc" },
        rkeyOf,
      ),
      ["exact", "prefix", "word", "inside-old", "inside-new", "described"],
    );
  } finally {
    await db.close();
  }
});

test("organizations rank by the better of their two names; profiles by display name", async () => {
  const db = await database(accounts);
  try {
    const params = { search: "forest", sortBy: "relevance" };
    const organizations = await walk(db, "searchOrganizations", "actors", params, (a) => a.did);
    assert.deepEqual(organizations, ["did:plc:b", "did:plc:a"]);
    const profiles = await walk(db, "searchProfiles", "profiles", params, (p) => p.did);
    assert.deepEqual(profiles, ["did:plc:a", "did:plc:c"]);
  } finally {
    await db.close();
  }
});

test("relevance cursors and createdAt cursors are not interchangeable", async () => {
  const db = await database(projects);
  try {
    const relevance = await page(db, "searchCollections", {
      search: "forest",
      sortBy: "relevance",
      limit: "2",
    });
    const plain = await page(db, "searchCollections", { search: "forest", limit: "2" });
    for (const [params, cursor] of [
      [{ search: "forest" }, relevance.cursor],
      [{ search: "forest", sortBy: "relevance" }, plain.cursor],
    ]) {
      const [result] = runCases(source("searchCollections"), [
        { name: "mixed", params: { ...params, cursor } },
      ]);
      assert.match(result.outcome.error, /cursor is malformed/);
    }
    const [invalid] = runCases(source("searchCollections"), [
      { name: "invalid", params: { search: "forest", sortBy: "score" } },
    ]);
    assert.match(invalid.outcome.error, /sortBy must be createdAt or relevance/);
  } finally {
    await db.close();
  }
});

const ACTIVITY = "org.hypercerts.claim.activity";
const BADGE_DEFINITION = "app.certified.badge.definition";
const titled = (collection) =>
  projects.map((project) => {
    const { title, shortDescription } = JSON.parse(project.record);
    return row(AUTHOR, collection, project.rkey, { title, shortDescription });
  });

// Every page of a counted walk reports the total, and the walk visits exactly
// that many results in the order of the uncounted walk.
async function countedWalk(db, endpoint, key, params, id) {
  const seen = [];
  const totals = new Set();
  let cursor;
  do {
    const body = await page(db, endpoint, {
      ...params,
      includeTotal: "true",
      limit: "2",
      ...(cursor && { cursor }),
    });
    seen.push(...body[key].map(id));
    totals.add(body.totalCount);
    cursor = body.cursor;
  } while (cursor);
  assert.deepEqual([...totals], [seen.length], `${endpoint} ${JSON.stringify(params)}`);
  assert.deepEqual(seen, await walk(db, endpoint, key, params, id));
  return seen;
}

test("word prefixes preserve punctuation inside the literal search term", async (t) => {
  const db = await database([
    row("did:plc:a", PROFILE, "self", { displayName: "Team/Green.org" }),
    row("did:plc:b", PROFILE, "self", { displayName: "Evergreen.org @green.org" }),
    row("did:plc:c", PROFILE, "self", { displayName: "Evergreen.org" }),
    row("did:plc:d", PROFILE, "self", { displayName: "Green-Org", description: "Visit green.org" }),
    row("did:plc:e", PROFILE, "self", { displayName: "Green_Org" }),
    row("did:plc:f", PROFILE, "self", { displayName: "Green-Org Evergreen.org" }),
  ]);
  t.after(() => db.close());
  const names = await countedWalk(
    db,
    "searchProfiles",
    "profiles",
    { search: "green.org", sortBy: "relevance" },
    (p) => p.record.displayName,
  );
  // The later occurrence after @ is a word prefix. Green-Org matches only by description.
  assert.deepEqual(names, [
    "Evergreen.org @green.org",
    "Team/Green.org",
    "Green-Org Evergreen.org",
    "Evergreen.org",
    "Green-Org",
  ]);
});

test("every search counts on request, and a full walk agrees with totalCount in both sort modes", async () => {
  const db = await database([
    ...projects,
    ...titled(ACTIVITY),
    ...titled(BADGE_DEFINITION),
    ...accounts,
  ]);
  try {
    for (const [endpoint, key, id] of [
      ["searchCollections", "collections", rkeyOf],
      ["searchActivities", "activities", rkeyOf],
      ["searchBadgeDefinitions", "badgeDefinitions", rkeyOf],
      ["searchProfiles", "profiles", (p) => p.did],
      ["searchOrganizations", "actors", (a) => a.did],
    ]) {
      // A trigram-sized term, a short one and a blank one; the miss follows.
      for (const search of ["forest", "fo", " "]) {
        for (const sortBy of ["createdAt", "relevance"]) {
          for (const sortDirection of ["desc", "asc"]) {
            await countedWalk(db, endpoint, key, { search, sortBy, sortDirection }, id);
          }
        }
      }
      const empty = await page(db, endpoint, { search: "zzz", includeTotal: "true" });
      assert.deepEqual(empty[key], []);
      assert.equal(empty.totalCount, 0);
      for (const includeTotal of [undefined, "false"]) {
        const body = await page(db, endpoint, {
          search: "forest",
          ...(includeTotal && { includeTotal }),
        });
        assert.equal(Object.hasOwn(body, "totalCount"), false, `${endpoint} ${includeTotal}`);
      }
    }
    const ranked = await countedWalk(
      db,
      "searchBadgeDefinitions",
      "badgeDefinitions",
      { search: "forest", sortBy: "relevance" },
      rkeyOf,
    );
    // Badge definitions do not search shortDescription.
    assert.deepEqual(ranked, byRelevance.slice(0, -1));
  } finally {
    await db.close();
  }
});
