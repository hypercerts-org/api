// The API's own indexes (validator migrations 002 to 011) in the plans of the
// queries they exist for, on a production-sized dataset.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, loadSql, runHandler } from "../../pglite/happyview.js";
import { assertPlan, createPlanDatabase, nodes, queryPlan } from "../../pglite/plans.js";
import { hexCursor } from "../list-golden/harness.js";

const db = await createPlanDatabase();
after(() => db.close());
// Evaluations, acknowledgements, attachments and measurements by subject,
// collections by item and tag, and activities by contributor
// (context-subjects.sql, context-subject-arrays.sql, collection-items-tags.sql
// and activity-contributors.sql, 12,000 of each) get a database of their own:
// 24,000 more rows in the shared one shift its sampled statistics, and the
// searchActivities plan below then reads the collection index instead of the
// trigram index.
const contextDb = await createDatabase();
await loadSql(
  contextDb,
  new URL("../../benchmark/records.sql", import.meta.url),
  new URL("../../pglite/context-subjects.sql", import.meta.url),
  new URL("../../pglite/context-subject-arrays.sql", import.meta.url),
  new URL("../../pglite/collection-items-tags.sql", import.meta.url),
  new URL("../../pglite/activity-contributors.sql", import.meta.url),
);
after(() => contextDb.close());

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

// Test names list long value arrays by their length.
const describe = (params) =>
  JSON.stringify(params, (_key, value) =>
    Array.isArray(value) && value.length > 2 ? `${value.length} values` : value,
  );

for (const [endpoint, filters] of Object.entries(cases)) {
  for (const [params, ...indexes] of filters) {
    test(`${endpoint} ${describe(params)} uses ${indexes.join(", ")}`, async () => {
      await assertPlan(db, source(endpoint), params, { indexes, seqScan: false });
    });
  }
}

// Relationship lists (CONTRIBUTING.md "Relationship lists"): an actor's likes
// and reposts with the opt-in total, on a first and a later page and for a
// miss, and the lists that always count with includeTotal=true, which they
// accept without changing the query. The total reads the same deduplicated
// rows as the page, so it stays on the page's index and parses each record once.
const fan = "did:web:fan.invalid";
const reactionCursor = (collection) =>
  hexCursor({
    v: 1,
    d: "desc",
    t: "2025-01-01T00:00:30.000000Z",
    u: `at://${fan}/${collection}/r1000`,
  });
const relationshipCases = [
  ["getActorLikes", { actor: fan }, "happyview_records_did_collection_idx"],
  ["getActorLikes", { actor: fan, includeTotal: true }, "happyview_records_did_collection_idx"],
  [
    "getActorLikes",
    { actor: fan, includeTotal: true, cursor: reactionCursor("app.certified.feed.like") },
    "happyview_records_did_collection_idx",
  ],
  [
    "getActorLikes",
    { actor: "did:web:missing.invalid", includeTotal: true },
    "happyview_records_did_collection_idx",
  ],
  ["getActorReposts", { actor: fan, includeTotal: true }, "happyview_records_did_collection_idx"],
  [
    "getActorReposts",
    { actor: fan, includeTotal: true, cursor: reactionCursor("app.certified.feed.repost") },
    "happyview_records_did_collection_idx",
  ],
  ["getLikes", { subject: reacted, includeTotal: true }, "hc_like_subject_uri"],
  ["getReposts", { subject: reacted, includeTotal: false }, "hc_repost_subject_uri"],
  ["listActorFollowers", { actor: followed, includeTotal: true }, "hc_follow_subject"],
  [
    "listActorFollowing",
    { actor: fan, includeTotal: true },
    "happyview_records_did_collection_idx",
  ],
  ["listEntityFollowers", { entity: project, includeTotal: true }, "hc_entity_follow_subject_uri"],
];
for (const [endpoint, params, index] of relationshipCases) {
  const label = describe({ ...params, ...(params.cursor && { cursor: "later page" }) });
  test(`${endpoint} ${label} uses ${index} and parses once`, async () => {
    await assertPlan(db, source(endpoint), params, {
      indexes: [index],
      seqScan: false,
      parsesOnce: true,
    });
  });
}

// Searches (CONTRIBUTING.md "Search endpoints") count on request. The total
// reads the same matches as the page, so a counted search, in either sort mode,
// on a later page and for a miss, stays on its trigram index and parses once.
const searchTotals = [
  ["searchActivities", "wetland", "org.hypercerts.claim.activity/1", "hc_record_search_trgm"],
  ["searchCollections", "kenya", "org.hypercerts.collection/1", "hc_record_search_trgm"],
  ["searchProfiles", "wetland", "app.certified.actor.profile/self", "hc_profile_search_trgm"],
  [
    "searchOrganizations",
    "wetland",
    "app.certified.actor.organization/self",
    "hc_organization_search_trgm",
  ],
  [
    "searchBadgeDefinitions",
    "wetland",
    "app.certified.badge.definition/1",
    "hc_badge_definition_search_trgm",
  ],
];
const searchCursor = (path, ranked) =>
  hexCursor({
    v: ranked ? 2 : 1,
    ...(ranked && { s: "relevance", r: 2 }),
    d: "desc",
    t: "2025-01-01T00:00:30.000000Z",
    u: `at://did:web:account5.invalid/${path}`,
  });
for (const [endpoint, term, path, index] of searchTotals) {
  for (const params of [
    { search: term, includeTotal: true },
    { search: term, includeTotal: true, sortBy: "relevance" },
    { search: term, includeTotal: true, cursor: searchCursor(path, false) },
    { search: term, includeTotal: true, sortBy: "relevance", cursor: searchCursor(path, true) },
    { search: "zqxjv", includeTotal: true },
  ]) {
    const label = describe({ ...params, ...(params.cursor && { cursor: "later page" }) });
    test(`${endpoint} ${label} uses ${index} and parses once`, async () => {
      await assertPlan(db, source(endpoint), params, {
        indexes: [index],
        seqScan: false,
        parsesOnce: true,
      });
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
    test(`${endpoint} ${describe(params)} custom plan uses ${indexes.join(", ")}`, async () => {
      await assertPlan(db, source(endpoint), params, { indexes, seqScan: false, generic: false });
    });
  }
}

const contextSubject = (key) => `at://did:plc:${key}/org.hypercerts.claim.activity/1`;
const hundredSubjects = Array.from({ length: 100 }, (_, i) => contextSubject(`s${2001 + i}`));
for (const [endpoint, index] of [
  ["listEvaluations", "hc_evaluation_subject_uri"],
  ["listAcknowledgements", "hc_acknowledgement_subject_uri"],
  ["listAttachments", "hc_attachment_subjects"],
  ["listMeasurements", "hc_measurement_subjects"],
]) {
  // One record, 100 subjects with one or two records each, a miss, and a total.
  for (const params of [
    { subjects: contextSubject("s100") },
    { subjects: hundredSubjects },
    { subjects: contextSubject("missing") },
    { subjects: hundredSubjects, includeTotal: true },
  ]) {
    test(`${endpoint} ${describe(params)} uses ${index}`, async () => {
      await assertPlan(contextDb, source(endpoint), params, { indexes: [index], seqScan: false });
    });
  }
  // A custom plan for a subject with 2,000 records. Custom plans for about 75
  // or more evaluation or acknowledgement subjects read the collection index
  // instead (see query-paths.md); attachments and measurements are checked at 100.
  const custom = [{ subjects: contextSubject("popular") }];
  if (index.endsWith("_subjects")) custom.push({ subjects: hundredSubjects });
  for (const params of custom) {
    test(`${endpoint} ${describe(params)} custom plan uses ${index}`, async () => {
      await assertPlan(contextDb, source(endpoint), params, {
        indexes: [index],
        seqScan: false,
        generic: false,
      });
    });
  }
}

// The subjects containment parses each candidate attachment or measurement
// once, also for 100 subjects.
for (const endpoint of ["listAttachments", "listMeasurements"]) {
  test(`${endpoint} with 100 subjects parses each record once`, async () => {
    await assertPlan(
      contextDb,
      source(endpoint),
      { subjects: hundredSubjects },
      { parsesOnce: true },
    );
  });
}

// Evaluations by evaluator DID (context-subjects.sql): an evaluator with one or
// two evaluations, 100 of them, a publisher with 40, a miss and a total, then
// custom plans for the evaluator of 2,000 evaluations and for 100 evaluators.
const contextEvaluator = (key) => `did:plc:${key}`;
const hundredEvaluators = Array.from({ length: 100 }, (_, i) => contextEvaluator(`v${2001 + i}`));
for (const [params, generic] of [
  [{ evaluators: contextEvaluator("v100") }, true],
  [{ evaluators: hundredEvaluators }, true],
  [{ evaluators: contextEvaluator("e7") }, true],
  [{ evaluators: contextEvaluator("missing") }, true],
  [{ evaluators: hundredEvaluators, includeTotal: true }, true],
  [{ evaluators: contextEvaluator("popular") }, false],
  [{ evaluators: hundredEvaluators }, false],
]) {
  test(`listEvaluations ${describe(params)} ${generic ? "" : "custom plan "}uses hc_evaluation_evaluators`, async () => {
    await assertPlan(contextDb, source("listEvaluations"), params, {
      indexes: ["hc_evaluation_evaluators"],
      seqScan: false,
      generic,
    });
  });
}
test("listEvaluations with 100 evaluators parses each record once", async () => {
  await assertPlan(
    contextDb,
    source("listEvaluations"),
    { evaluators: hundredEvaluators, includeTotal: true },
    { parsesOnce: true },
  );
});

// Collections by item (any requested item) and by tag (every requested tag),
// on listCollections and on searchCollections without a search term, which
// leaves only these filters to choose an index.
const collectionItem = (key) => `at://did:plc:${key}/org.hypercerts.claim.activity/1`;
const hundredItems = Array.from({ length: 100 }, (_, i) => collectionItem(`i${2001 + i}`));
const collectionTag = (key) => `at://did:plc:tagger/org.hypercerts.vocab.tag/${key}`;
const hundredTags = Array.from({ length: 100 }, (_, i) => collectionTag(`p${i}`));
const collectionCases = [
  // One collection, 100 items with one or two collections each, a miss, a total.
  [{ itemUris: collectionItem("i100") }, "hc_collection_items"],
  [{ itemUris: hundredItems }, "hc_collection_items"],
  [{ itemUris: collectionItem("missing") }, "hc_collection_items"],
  // A tag with four collections, two tags 1,000 collections share, two tags no
  // collection shares, 100 tags (no collection has them all) and a miss.
  [{ tagUris: collectionTag("p100") }, "hc_collection_tags"],
  [{ tagUris: [collectionTag("common"), collectionTag("popular")] }, "hc_collection_tags"],
  [{ tagUris: [collectionTag("common"), collectionTag("p101")] }, "hc_collection_tags"],
  [{ tagUris: hundredTags }, "hc_collection_tags"],
  [{ tagUris: collectionTag("missing") }, "hc_collection_tags"],
];
const collectionCustomCases = [
  // A custom plan for an item and a tag with 2,000 collections, 100 items and
  // two tags 1,000 collections share.
  [{ itemUris: collectionItem("popular") }, "hc_collection_items"],
  [{ itemUris: hundredItems }, "hc_collection_items"],
  [{ tagUris: collectionTag("popular") }, "hc_collection_tags"],
  [{ tagUris: [collectionTag("common"), collectionTag("popular")] }, "hc_collection_tags"],
];
for (const [endpoint, extra, counted] of [
  ["listCollections", {}, { includeTotal: true }],
  ["searchCollections", { search: "" }, {}],
]) {
  const generic = [...collectionCases];
  if (counted.includeTotal) {
    generic.push([{ itemUris: hundredItems, ...counted }, "hc_collection_items"]);
    generic.push([{ tagUris: hundredTags, ...counted }, "hc_collection_tags"]);
  }
  for (const [filters, index] of generic) {
    test(`${endpoint} ${describe(filters)} uses ${index}`, async () => {
      await assertPlan(
        contextDb,
        source(endpoint),
        { ...filters, ...extra },
        {
          indexes: [index],
          seqScan: false,
        },
      );
    });
  }
  for (const [filters, index] of collectionCustomCases) {
    test(`${endpoint} ${describe(filters)} custom plan uses ${index}`, async () => {
      await assertPlan(
        contextDb,
        source(endpoint),
        { ...filters, ...extra },
        {
          indexes: [index],
          seqScan: false,
          generic: false,
        },
      );
    });
  }
  // Each containment parses each candidate collection once, also for 100 values.
  for (const filters of [{ itemUris: hundredItems }, { tagUris: hundredTags }]) {
    test(`${endpoint} ${describe(filters)} parses each record once`, async () => {
      await assertPlan(contextDb, source(endpoint), { ...filters, ...extra }, { parsesOnce: true });
    });
  }
}

// Activities by contributor (activity-contributors.sql), on listActivities and
// on searchActivities without a search term: an inline DID with one or two
// activities, 100 of them, an AT-URI identity's account, a linked
// contributorInformation identifier and an AT-URI identifier's account, a
// miss, and involvedActors for a publisher with 40 activities and for 100
// DIDs with a total; custom plans for a DID with 2,000 activities and 100 DIDs.
// The linked branch finds contributorInformation records through
// hc_contributor_information_identifier, except in custom plans for many DIDs,
// which read that (smaller) collection instead, as for evaluation subjects.
const contributor = (key) => `did:plc:${key}`;
const hundredContributors = Array.from({ length: 100 }, (_, i) => contributor(`m${2001 + i}`));
const contributorIndexes = ["hc_activity_contributors", "hc_contributor_information_identifier"];
const contributorCases = [
  [{ contributors: contributor("m100") }, contributorIndexes],
  [{ contributors: hundredContributors }, contributorIndexes],
  [{ contributors: contributor("u99") }, contributorIndexes],
  [{ contributors: contributor("l500") }, contributorIndexes],
  [{ contributors: contributor("l505") }, contributorIndexes],
  [{ contributors: contributor("missing") }, contributorIndexes],
  [
    { involvedActors: contributor("a7") },
    [...contributorIndexes, "happyview_records_did_collection_idx"],
  ],
  [{ involvedActors: hundredContributors }, contributorIndexes],
];
const contributorCustomCases = [
  [{ contributors: contributor("popular") }, contributorIndexes],
  [{ contributors: hundredContributors }, ["hc_activity_contributors"]],
  [{ involvedActors: hundredContributors }, ["hc_activity_contributors"]],
];
for (const [endpoint, extra, counted] of [
  ["listActivities", {}, { includeTotal: true }],
  ["searchActivities", { search: "" }, {}],
]) {
  const generic = [...contributorCases];
  if (counted.includeTotal) {
    generic.push([{ contributors: contributor("missing"), ...counted }, contributorIndexes]);
    generic.push([{ involvedActors: hundredContributors, ...counted }, contributorIndexes]);
  }
  for (const [filters, indexes] of generic) {
    test(`${endpoint} ${describe(filters)} uses ${indexes.join(", ")}`, async () => {
      await assertPlan(
        contextDb,
        source(endpoint),
        { ...filters, ...extra },
        { indexes, seqScan: false },
      );
    });
  }
  for (const [filters, indexes] of contributorCustomCases) {
    test(`${endpoint} ${describe(filters)} custom plan uses ${indexes.join(", ")}`, async () => {
      await assertPlan(
        contextDb,
        source(endpoint),
        { ...filters, ...extra },
        { indexes, seqScan: false, generic: false },
      );
    });
  }
  test(`${endpoint} with 100 contributors parses each record once`, async () => {
    await assertPlan(
      contextDb,
      source(endpoint),
      {
        contributors: hundredContributors,
        involvedActors: hundredContributors,
        ...extra,
        ...counted,
      },
      { parsesOnce: true },
    );
  });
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

// searchActors (TECH-908) finds accounts by profile displayName through
// hc_profile_search_trgm and by organization legalName through
// hc_organization_search_trgm, merges the two by DID, then reads each account's
// two records through (did, collection). A common term (10,000 personal
// profiles), a rare one (10 profiles and 10 organizations), a miss, both sort
// modes, a later page and 100 actors, with and without a total.
const actorTrigrams = [
  "hc_profile_search_trgm",
  "hc_organization_search_trgm",
  "happyview_records_did_collection_idx",
];
const hundredActors = Array.from({ length: 100 }, (_, i) => `did:web:actor${i + 1}.invalid`);
const actorCursor = (ranked) =>
  hexCursor({
    v: ranked ? 2 : 1,
    ...(ranked && { s: "relevance", r: 4 }),
    d: "desc",
    t: "2025-01-01T00:00:00.000000Z",
    u: "did:web:actor500.invalid",
  });
const actorSearches = [
  [{ search: "person" }, true],
  [{ search: "person", includeTotal: true }, true],
  [{ search: "person", sortBy: "relevance", includeTotal: true }, true],
  [{ search: "wetland" }, true],
  [{ search: "wetland", sortBy: "relevance" }, true],
  [{ search: "wetland", includeTotal: true, cursor: actorCursor(false) }, true],
  [{ search: "wetland", sortBy: "relevance", includeTotal: true, cursor: actorCursor(true) }, true],
  [{ search: "zqxjv", includeTotal: true }, true],
  [{ search: "wetland", actors: hundredActors, includeTotal: true }, true],
  [{ search: "person" }, false],
  [{ search: "wetland", sortBy: "relevance" }, false],
];
for (const [params, generic] of actorSearches) {
  const label = describe({ ...params, ...(params.cursor && { cursor: "later page" }) });
  test(`searchActors ${label} ${generic ? "" : "custom plan "}uses both name indexes and parses once`, async () => {
    await assertPlan(db, source("searchActors"), params, {
      indexes: actorTrigrams,
      seqScan: false,
      parsesOnce: true,
      generic,
    });
  });
}
// Without a term, 100 actors read only their own records.
test("searchActors for 100 actors without a term uses (did, collection) and parses once", async () => {
  await assertPlan(
    db,
    source("searchActors"),
    { search: "", actors: hundredActors, includeTotal: true },
    { indexes: ["happyview_records_did_collection_idx"], seqScan: false, parsesOnce: true },
  );
});

// getProfile and getOrganization (TECH-1063) resolve a handle to a DID before
// querying, so a handle runs the same statements as its DID. Each of their
// queries reads the account's own records through (did, collection), for an
// indexed account and a miss.
for (const endpoint of ["getProfile", "getOrganization"]) {
  for (const [label, actor] of [
    ["an indexed account", "did:web:actor20.invalid"],
    ["a miss", "did:web:absent.invalid"],
  ]) {
    test(`${endpoint} for ${label} reads (did, collection) in every query`, async () => {
      const [{ calls }] = await runHandler(db, source(endpoint), [
        { name: label, params: { actor } },
      ]);
      assert.equal(calls.length, endpoint === "getProfile" ? 1 : 2);
      for (const call of calls.keys()) {
        await assertPlan(
          db,
          source(endpoint),
          { actor },
          {
            call,
            indexes: ["happyview_records_did_collection_idx"],
            seqScan: false,
            parsesOnce: true,
          },
        );
      }
    });
  }
}
