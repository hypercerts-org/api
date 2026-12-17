// Runs the generated account-list SQL on PGlite (in-process PostgreSQL) and
// checks hasOrganizationRecord and excludeUnlisted against the filtering
// Certified's Explore does in the app: People leaves out accounts with an
// organization record, and every view leaves out unlisted organizations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrationSource } from "../../pglite/happyview.js";
import { runCases } from "../list-cases/harness.js";

const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

let sequence = 0;
function self(did, collection, value) {
  sequence += 1;
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString();
  return {
    uri: `at://${did}/${collection}/self`,
    did,
    collection,
    record: JSON.stringify({ $type: collection, createdAt: stamp, ...value }),
    cid: `cid-${sequence}`,
    indexed_at: stamp,
  };
}

// Each account: does it have a profile, and an organization record with which visibility?
const accounts = {
  "did:plc:person": { profile: true },
  "did:plc:public": { profile: true, organization: { visibility: "public" } },
  "did:plc:unlisted": { profile: true, organization: { visibility: "unlisted" } },
  "did:plc:unset": { profile: true, organization: {} },
  "did:plc:orgonly": { organization: { visibility: "public" } },
  "did:plc:orgonly-unlisted": { organization: { visibility: "unlisted" } },
  // Its organization record fails validation, so it reads as missing.
  "did:plc:hidden": { profile: true, organization: { visibility: "unlisted" }, hidden: true },
};

const rows = [];
const hidden = [];
for (const [did, account] of Object.entries(accounts)) {
  if (account.profile) rows.push(self(did, PROFILE, { displayName: did }));
  if (account.organization) {
    const row = self(did, ORGANIZATION, { legalName: did, ...account.organization });
    rows.push(row);
    if (account.hidden) hidden.push(row);
  }
}

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE happyview_records (
      uri text PRIMARY KEY, did text, collection text, rkey text,
      record text, cid text, indexed_at text, created_at text
    );
    CREATE SCHEMA hc_validation;
    CREATE TABLE hc_validation.invalid_records (uri text PRIMARY KEY, cid text, collection text);
  `);
  // The lists sort by hc_record_sort_at.
  await db.exec(migrationSource("012_record_sort_timestamp.sql"));
  for (const row of rows) {
    await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, 'self', $4, $5, $6, $6)", [
      row.uri,
      row.did,
      row.collection,
      row.record,
      row.cid,
      row.indexed_at,
    ]);
  }
  for (const row of hidden) {
    await db.query("INSERT INTO hc_validation.invalid_records VALUES ($1, $2, $3)", [
      row.uri,
      row.cid,
      row.collection,
    ]);
  }
  return db;
}

// The DIDs a list returns, running its primary query on PGlite.
async function dids(db, endpoint, params) {
  // A counted query always returns its total row, so give the fake database one.
  const fake = params.includeTotal ? [{ total_count: 0 }] : [];
  const [result] = runCases(source(endpoint), [{ name: endpoint, params, rows: fake }]);
  assert.ifError(result.outcome.error);
  const { sql, binds } = result.calls[0];
  const { rows: found } = await db.query(sql, Array.isArray(binds) ? binds : []);
  return {
    dids: found.flatMap((row) => (row.did ? [row.did] : [])).sort(),
    total: found[0]?.total_count === undefined ? undefined : Number(found[0].total_count),
  };
}

// What Explore keeps today, computed from the fixture as the app does it.
const visibleOrganization = (account) => (account.hidden ? undefined : account.organization);
const expected = (predicate) =>
  Object.entries(accounts)
    .filter(([, account]) => predicate(account))
    .map(([did]) => did)
    .sort();
const isUnlisted = (account) => visibleOrganization(account)?.visibility === "unlisted";

test("profile filters return Explore's People and All accounts in one query, with matching totals", async () => {
  const db = await database();
  try {
    const people = expected((account) => account.profile && !visibleOrganization(account));
    const all = expected((account) => account.profile && !isUnlisted(account));
    const organizationsWithProfiles = expected(
      (account) => account.profile && visibleOrganization(account),
    );
    const cases = [
      [{ hasOrganizationRecord: "false" }, people],
      [{ excludeUnlisted: "true" }, all],
      [{ hasOrganizationRecord: "true" }, organizationsWithProfiles],
      [{ hasOrganizationRecord: "false", excludeUnlisted: "true" }, people],
      [{}, expected((account) => account.profile)],
    ];
    for (const [filters, want] of cases) {
      const page = await dids(db, "listProfiles", { ...filters, limit: "100" });
      assert.deepEqual(page.dids, want, JSON.stringify(filters));
      const counted = await dids(db, "listProfiles", {
        ...filters,
        limit: "100",
        includeTotal: "true",
      });
      assert.deepEqual(counted.dids, want, `${JSON.stringify(filters)} with includeTotal`);
      assert.equal(counted.total, want.length, `${JSON.stringify(filters)} total`);
      const search = await dids(db, "searchProfiles", { ...filters, search: "did:plc" });
      assert.deepEqual(search.dids, want, `${JSON.stringify(filters)} in search`);
    }
  } finally {
    await db.close();
  }
});

test("excludeUnlisted leaves out only explicitly unlisted organizations", async () => {
  const db = await database();
  try {
    const organizations = expected((account) => visibleOrganization(account));
    const listed = expected((account) => visibleOrganization(account) && !isUnlisted(account));
    for (const endpoint of ["listOrganizations", "searchOrganizations"]) {
      const search = endpoint === "searchOrganizations" ? { search: "did:plc" } : {};
      const everything = await dids(db, endpoint, { ...search, limit: "100" });
      assert.deepEqual(everything.dids, organizations, endpoint);
      const filtered = await dids(db, endpoint, {
        ...search,
        excludeUnlisted: "true",
        limit: "100",
      });
      assert.deepEqual(filtered.dids, listed, `${endpoint} excludeUnlisted`);
      const [contradiction] = runCases(source(endpoint), [
        {
          name: endpoint,
          params: { ...search, excludeUnlisted: "true", visibility: "unlisted" },
        },
      ]);
      assert.match(contradiction.outcome.error, /excludeUnlisted cannot be combined/);
      // The harness encodes an empty call list as {}.
      assert.equal(Object.keys(contradiction.calls).length, 0, "rejected before querying");
    }
  } finally {
    await db.close();
  }
});
