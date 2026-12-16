// Fixtures for the five record searches (TECH-1062) on PGlite with the record
// validator's migrations: real handler Lua, HappyView's parameter coercion,
// hidden records and accounts with and without profiles.
import assert from "node:assert/strict";
import {
  createDatabase,
  hideRecords,
  runHandler,
  seedRecords,
  xrpcParams,
} from "../../pglite/happyview.js";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";
import { luaPool } from "../list-cases/harness.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const COLLECTION = "org.hypercerts.collection";
const BADGE_DEFINITION = "app.certified.badge.definition";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const TAG = "org.hypercerts.vocab.tag";

export const ALPHA = "did:plc:alpha"; // no organization record
export const BETA = "did:plc:beta"; // public nonprofit
export const GAMMA = "did:plc:gamma"; // unlisted community and nonprofit
export const DELTA = "did:plc:delta"; // organization without a profile
export const HIDDEN = "did:plc:hidden"; // profile and organization fail validation
export const EPSILON = "did:plc:epsilon"; // profile that matches nothing

// Rows are indexed one minute apart in the order they are built.
const tick = clock();
const row = (did, collection, rkey, value) =>
  recordRow(did, collection, rkey, value, { at: tick().at });

export const uriOf = (did, collection, rkey) => `at://${did}/${collection}/${rkey}`;
export const activityUri = (did, rkey) => uriOf(did, ACTIVITY, rkey);
export const collectionUri = (did, rkey) => uriOf(did, COLLECTION, rkey);
export const badgeUri = (did, rkey) => uriOf(did, BADGE_DEFINITION, rkey);
export const TAG_A = uriOf(ALPHA, TAG, "tag-a");
export const TAG_B = uriOf(ALPHA, TAG, "tag-b");

// The same five names in each record collection. "river" matches r1, r2 and
// r3; "river delta" as one phrase matches r1 and r3 only; r5 is hidden.
const names = {
  r1: [ALPHA, "River delta restoration"],
  r2: [ALPHA, "Delta of the river"],
  r3: [BETA, "Big RIVER DELTA"],
  r4: [BETA, "Mangroves"],
  r5: [ALPHA, "River delta hidden"],
  r6: [ALPHA, "Spring sale 50%_off!"],
};
const collectionExtras = {
  r1: { type: "project", items: [activityUri(ALPHA, "r1")], tags: [TAG_A] },
  r2: { type: "portfolio", items: [activityUri(ALPHA, "r2")], tags: [TAG_A, TAG_B] },
  r3: { type: "project", items: [activityUri(ALPHA, "r1")], tags: [TAG_B] },
  r4: { type: "project", items: [], tags: [] },
  r5: { type: "project", items: [activityUri(ALPHA, "r1")], tags: [TAG_A] },
  r6: { type: "project", items: [], tags: [] },
};
const badgeTypes = {
  r1: "endorsement",
  r2: "participation",
  r3: "endorsement",
  r4: "endorsement",
  r5: "endorsement",
  r6: "participation",
};

const rows = [];
const hidden = [];
for (const [rkey, [did, title]] of Object.entries(names)) {
  const { type, items, tags } = collectionExtras[rkey];
  const created = [
    row(did, ACTIVITY, rkey, { title, shortDescription: "Fixture" }),
    row(did, COLLECTION, rkey, {
      title,
      type,
      items: items.map((uri) => ({ itemIdentifier: { uri, cid: `cid-${uri}` } })),
      tags: tags.map((uri) => ({ uri, cid: `cid-${uri}` })),
    }),
    row(did, BADGE_DEFINITION, rkey, { title, badgeType: badgeTypes[rkey] }),
  ];
  rows.push(...created);
  if (rkey === "r5") hidden.push(...created);
}

// Accounts: "river" matches ALPHA, BETA and GAMMA as profiles, and BETA,
// GAMMA and DELTA as organizations. HIDDEN would match both but fails validation.
rows.push(
  row(ALPHA, PROFILE, "self", { displayName: "River Alpha" }),
  row(BETA, PROFILE, "self", { displayName: "Beta river people" }),
  row(BETA, ORGANIZATION, "self", {
    legalName: "Beta River AB",
    organizationType: ["nonprofit"],
    visibility: "public",
  }),
  row(GAMMA, PROFILE, "self", { displayName: "Gamma", description: "Works on the river" }),
  row(GAMMA, ORGANIZATION, "self", {
    legalName: "Gamma Co",
    organizationType: ["community", "nonprofit"],
    visibility: "unlisted",
  }),
  row(DELTA, ORGANIZATION, "self", {
    legalName: "Delta River Cooperative",
    organizationType: ["cooperative"],
  }),
  row(EPSILON, PROFILE, "self", { displayName: "Unrelated", description: "Spring sale 50%_off!" }),
);
const hiddenAccount = [
  row(HIDDEN, PROFILE, "self", { displayName: "River Hidden" }),
  row(HIDDEN, ORGANIZATION, "self", {
    legalName: "River Hidden AB",
    organizationType: ["nonprofit"],
    visibility: "public",
  }),
];
rows.push(...hiddenAccount);
hidden.push(...hiddenAccount);

const rkeyOf = (view) => view.uri.split("/").at(-1);
const didOf = (view) => view.did;

/** The five searches: Lua bundle, response key and result id. */
export const SEARCHES = [
  {
    name: "searchActivities",
    nsid: "org.hypercerts.claim.searchActivities",
    key: "activities",
    id: rkeyOf,
  },
  {
    name: "searchCollections",
    nsid: "org.hypercerts.collection.searchCollections",
    key: "collections",
    id: rkeyOf,
  },
  {
    name: "searchBadgeDefinitions",
    nsid: "app.certified.badge.searchBadgeDefinitions",
    key: "badgeDefinitions",
    id: rkeyOf,
  },
  {
    name: "searchProfiles",
    nsid: "app.certified.actor.searchProfiles",
    key: "profiles",
    id: didOf,
  },
  {
    name: "searchOrganizations",
    nsid: "app.certified.actor.searchOrganizations",
    key: "actors",
    id: didOf,
  },
];

/** A seeded database and runners for the five searches. Call close() when done. */
export async function searchDatabase() {
  const db = await createDatabase();
  await seedRecords(db, rows);
  await hideRecords(db, hidden);
  // One long-lived Lua worker: starting a process per handler run is the slow part.
  const lua = luaPool(1);

  /** Runs one request as HappyView would decode its query string. */
  async function run(search, params) {
    const decoded = xrpcParams(params, queryLexicon(search.nsid).defs.main.parameters);
    const [{ outcome }] = await runHandler(
      db,
      handlerSource(search.name),
      [{ name: search.name, params: decoded }],
      undefined,
      lua.run,
    );
    return outcome;
  }

  async function ok(search, params) {
    const outcome = await run(search, params);
    assert.ifError(outcome.error);
    return outcome.result;
  }

  /** Every page of a walk, `limit` results at a time; returns the ids seen and the pages. */
  async function pages(search, params, limit = 2) {
    const walked = await walk((next) => ok(search, next), { ...params, limit });
    return { ids: walked.flatMap((page) => page[search.key].map(search.id)), pages: walked };
  }

  async function close() {
    lua.close();
    await db.close();
  }

  return { db, run, ok, pages, close };
}
