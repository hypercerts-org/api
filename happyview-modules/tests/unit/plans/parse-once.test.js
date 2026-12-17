// The default query of every list parses each candidate record once
// (parsedRecords.lua): no plan node casts record::jsonb more than once per row.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { assertPlan, createPlanDatabase, nodes, queryPlan } from "../../pglite/plans.js";

const db = await createPlanDatabase();
after(() => db.close());

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

const actor = "did:web:follower.invalid";
const subject = "at://did:web:targets.invalid/org.hypercerts.collection/1";
const lists = {
  listProfiles: {},
  listOrganizations: {},
  listActivities: {},
  listCollections: {},
  listEvaluations: {},
  listAttachments: {},
  listMeasurements: {},
  listAcknowledgements: {},
  listContributions: {},
  listContributorInformation: {},
  listRights: {},
  listVocabTags: {},
  listWorkscopeTags: {},
  listLocations: {},
  listFeatures: {},
  listEvmLinks: {},
  listBadgeDefinitions: {},
  listBadgeResponses: {},
  listBadgeAwards: {},
  listReceipts: {},
  searchProfiles: { search: "" },
  searchOrganizations: { search: "" },
  searchBadgeDefinitions: { search: "" },
  searchActivities: { search: "" },
  searchCollections: { search: "" },
  searchActors: { search: "" },
  listActorFollowing: { actor },
  listActorFollowers: { actor },
  listEntityFollowing: { actor },
  listEntityFollowers: { entity: subject },
  listRecentFollows: {},
  getActorLikes: { actor },
  getActorReposts: { actor },
  getLikes: { subject },
  getReposts: { subject },
};

for (const [endpoint, params] of Object.entries(lists)) {
  test(`${endpoint} parses each record once`, async () => {
    await assertPlan(db, source(endpoint), params, { parsesOnce: true });
  });
}

// Searches for terms the trigram indexes cannot serve parse each candidate once.
for (const endpoint of [
  "searchProfiles",
  "searchOrganizations",
  "searchBadgeDefinitions",
  "searchActivities",
  "searchCollections",
  "searchActors",
]) {
  test(`${endpoint} for a short term parses each record once`, async () => {
    await assertPlan(db, source(endpoint), { search: "ke" }, { parsesOnce: true });
  });
  for (const sortBy of ["createdAt", "relevance"]) {
    test(`${endpoint} counting a short term by ${sortBy} parses each record once`, async () => {
      const params = { search: "ke", sortBy, includeTotal: true, limit: 5 };
      await assertPlan(db, source(endpoint), params, { parsesOnce: true });
    });
  }
}

// Lists that moved to the shared counted shape parse each record once there too.
for (const endpoint of ["listActivities", "listCollections", "listReceipts", "listBadgeAwards"]) {
  test(`${endpoint} with includeTotal parses each record once`, async () => {
    await assertPlan(db, source(endpoint), { includeTotal: true, limit: 5 }, { parsesOnce: true });
  });
}

// A badgeTypes filter joins only the badge definition before the page, so the
// recipient response lookup runs for the page's awards alone.
const responseLookups = (plan) =>
  nodes(plan).filter(
    (node) => node["Node Type"] === "Subquery Scan" && /^response/.test(node.Alias ?? ""),
  ).length;
for (const includeTotal of [false, true]) {
  test(`listBadgeAwards filtered by badgeTypes${includeTotal ? " with includeTotal" : ""} looks up responses for the page only`, async () => {
    const params = { badgeTypes: ["volunteer"], ...(includeTotal && { includeTotal }) };
    const plan = await queryPlan(db, source("listBadgeAwards"), params);
    assert.equal(responseLookups(plan), 1, JSON.stringify(plan, null, 1));
  });
}
