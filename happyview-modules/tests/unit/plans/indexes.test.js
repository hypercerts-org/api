// The API's own indexes (validator migrations 002 to 006) in the plans of the
// queries they exist for, on a production-sized dataset.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { assertPlan, createPlanDatabase, nodes, queryPlan } from "../../pglite/plans.js";

const db = await createPlanDatabase();
after(() => db.close());

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

const did = "did:plc:s1";
const uri = `at://${did}/org.hypercerts.collection/1`;
const followed = "did:web:star.invalid";
const project = "at://did:web:targets.invalid/org.hypercerts.collection/5";
const reacted = "at://did:web:account5.invalid/org.hypercerts.claim.activity/1";
const cases = {
  listBadgeAwards: [
    [{ subjects: did }, "hc_award_subject_string", "hc_award_subject_did"],
    [{ subjects: uri }, "hc_award_subject_uri"],
    [{ badgeUris: "at://did:plc:i/app.certified.badge.definition/1" }, "hc_award_badge_uri"],
    [{ subjects: [did, uri], includeTotal: true }, "hc_award_subject_uri"],
  ],
  listBadgeResponses: [
    [{ badgeAward: "at://did:plc:i/app.certified.badge.award/1" }, "hc_response_award_uri"],
    [
      { badgeAward: "at://did:plc:i/app.certified.badge.award/1", includeTotal: true },
      "hc_response_award_uri",
    ],
  ],
  listReceipts: [
    [{ from: did }, "hc_receipt_from_did"],
    [{ from: uri }, "hc_receipt_from_uri"],
    [{ to: did }, "hc_receipt_to_did"],
    [{ to: uri }, "hc_receipt_to_uri"],
    [{ from: [did, uri], includeTotal: true }, "hc_receipt_from_did", "hc_receipt_from_uri"],
    [{ forUris: uri }, "hc_receipt_for_uri"],
    [{ transactionIds: ["tx1", "tx2"] }, "hc_receipt_transaction"],
  ],
  listActorFollowers: [[{ actor: followed }, "hc_follow_subject"]],
  listEntityFollowers: [[{ entity: project }, "hc_entity_follow_subject_uri"]],
  getFollowerCounts: [
    [{ subjects: followed }, "hc_follow_subject"],
    [
      { subjects: [followed, project] },
      "hc_follow_subject",
      "happyview_record_refs_target_uri_collection_idx",
    ],
  ],
  getLikes: [[{ subject: reacted }, "hc_like_subject_uri"]],
  getReposts: [[{ subject: reacted }, "hc_repost_subject_uri"]],
  searchActivities: [[{ search: "wetland" }, "hc_record_search_trgm"]],
  searchCollections: [[{ search: "kenya" }, "hc_record_search_trgm"]],
  searchProfiles: [
    [{ search: "wetland" }, "hc_profile_search_trgm"],
    [{ search: "kenya", sortBy: "relevance" }, "hc_profile_search_trgm"],
  ],
  searchOrganizations: [
    [{ search: "wetland" }, "hc_organization_search_trgm", "happyview_records_did_collection_idx"],
  ],
  searchBadgeDefinitions: [[{ search: "wetland" }, "hc_badge_definition_search_trgm"]],
};

for (const [endpoint, filters] of Object.entries(cases)) {
  for (const [params, ...indexes] of filters) {
    test(`${endpoint} ${JSON.stringify(params)} uses ${indexes.join(", ")}`, async () => {
      await assertPlan(db, source(endpoint), params, { indexes, seqScan: false });
    });
  }
}

// HappyView plans each prepared statement for its values (a custom plan) for the
// first executions. Follower lookups of a popular account and project, and the
// likes and reposts of a popular record, stay indexed.
const popularProject = "at://did:web:star.invalid/org.hypercerts.claim.activity/1";
const customCases = {
  listActorFollowers: [[{ actor: followed }, "hc_follow_subject"]],
  listEntityFollowers: [[{ entity: popularProject }, "hc_entity_follow_subject_uri"]],
  getFollowerCounts: [
    [{ subjects: [followed, popularProject] }, "hc_follow_subject", "hc_entity_follow_subject_uri"],
  ],
  getLikes: [[{ subject: popularProject }, "hc_like_subject_uri"]],
  getReposts: [[{ subject: popularProject }, "hc_repost_subject_uri"]],
};

for (const [endpoint, filters] of Object.entries(customCases)) {
  for (const [params, ...indexes] of filters) {
    test(`${endpoint} ${JSON.stringify(params)} custom plan uses ${indexes.join(", ")}`, async () => {
      await assertPlan(db, source(endpoint), params, { indexes, seqScan: false, generic: false });
    });
  }
}

// The counted list path parses each candidate record once.
for (const endpoint of ["listProfiles", "listOrganizations"]) {
  test(`${endpoint} with includeTotal parses each record once`, async () => {
    await assertPlan(db, source(endpoint), { includeTotal: true, limit: 5 }, { parsesOnce: true });
  });
}

// searchOrganizations checks each organization's own profile by account. Through
// the profile index, a word in every personal profile would read all of them.
for (const generic of [true, false]) {
  test(`searchOrganizations ${generic ? "generic" : "custom"} plan looks up each organization's profile`, async () => {
    const plan = await queryPlan(
      db,
      source("searchOrganizations"),
      { search: "hiking" },
      { generic },
    );
    const used = nodes(plan).map((node) => node["Index Name"]);
    assert.ok(!used.includes("hc_profile_search_trgm"), JSON.stringify(plan, null, 1));
    assert.ok(used.includes("happyview_records_did_collection_idx"), JSON.stringify(plan, null, 1));
  });
}
