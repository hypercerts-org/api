// A handler's fixed collection is an SQL literal (collectionLiteral.lua), so a
// partial index on that collection is usable in a generic plan. Each case adds
// a probe index for the collection and checks the reused prepared statement
// picks it; with a bound collection name PostgreSQL cannot prove the predicate.
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { assertPlan, createPlanDatabase } from "../../pglite/plans.js";

const db = await createPlanDatabase();
after(() => db.close());

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

const actor = "did:web:actor20.invalid";
const authors = { authors: actor };
const cases = [
  ["listActivities", "org.hypercerts.claim.activity", authors],
  ["listCollections", "org.hypercerts.collection", authors],
  ["listEvaluations", "org.hypercerts.context.evaluation", authors],
  ["listAttachments", "org.hypercerts.context.attachment", authors],
  ["listMeasurements", "org.hypercerts.context.measurement", authors],
  ["listAcknowledgements", "org.hypercerts.context.acknowledgement", authors],
  ["listContributions", "org.hypercerts.claim.contribution", authors],
  ["listContributorInformation", "org.hypercerts.claim.contributorInformation", authors],
  ["listRights", "org.hypercerts.claim.rights", authors],
  ["listVocabTags", "org.hypercerts.vocab.tag", authors],
  ["listWorkscopeTags", "org.hypercerts.workscope.tag", authors],
  ["listLocations", "app.certified.location", authors],
  ["listFeatures", "org.hypercerts.entity.feature", authors],
  ["listBadgeDefinitions", "app.certified.badge.definition", authors],
  ["listEvmLinks", "app.certified.link.evm", { actors: actor }],
  ["listActorFollowing", "app.certified.graph.follow", { actor }],
  ["listEntityFollowing", "app.certified.graph.entityFollow", { actor }],
  ["getActorLikes", "app.certified.feed.like", { actor }],
  ["getActorReposts", "app.certified.feed.repost", { actor }],
  ["getProfile", "app.certified.actor.profile", { actor }],
  ["getFollow", "app.certified.graph.follow", { actor, subject: "did:web:other.invalid" }],
  [
    "getEntityFollow",
    "app.certified.graph.entityFollow",
    { actor, entity: "at://did:web:other.invalid/org.hypercerts.claim.activity/1" },
  ],
];

for (const [endpoint, collection, params] of cases) {
  test(`${endpoint} can use a partial index on ${collection}`, async () => {
    const index = `probe_${endpoint.toLowerCase()}`;
    await db.exec(
      `CREATE INDEX ${index} ON happyview_records (did) WHERE collection = '${collection}'`,
    );
    try {
      await assertPlan(db, source(endpoint), params, { indexes: [index], seqScan: false });
    } finally {
      await db.exec(`DROP INDEX ${index}`);
    }
  });
}
