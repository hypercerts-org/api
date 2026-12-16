// The always-counted follower lists (TECH-1061, Option B) report the same total
// as getFollowerCounts for the same subject. listActorFollowers matches a
// DID subject, listEntityFollowers an entity AT-URI subject. Runs on PGlite with
// the record validator's migrations, so hidden records and duplicates count as
// in production.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#153.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  createDatabase,
  hideRecords,
  runHandler,
  seedRecords,
  xrpcParams,
} from "../../pglite/happyview.js";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";

const FOLLOW = "app.certified.graph.follow";
const ENTITY_FOLLOW = "app.certified.graph.entityFollow";
const account = (name) => `did:plc:${name}`;
const ENTITY = "at://did:plc:owner/org.hypercerts.collection/project";
const UNFOLLOWED_ENTITY = "at://did:plc:owner/org.hypercerts.collection/quiet";

// Records are created one minute apart in the order they are built.
const tick = clock();
function row(did, collection, value) {
  const { minute, at } = tick();
  return recordRow(did, collection, `r${String(minute).padStart(3, "0")}`, value, { at });
}

const follow = (from, to, extra = {}) => row(from, FOLLOW, { subject: to, ...extra });
const entityFollow = (from, uri, cid = "cid-entity") =>
  row(from, ENTITY_FOLLOW, { subject: { uri, cid } });

const target = account("target");
// A follow whose via names the subject's own collection is a project follow, not
// an account follow.
const projectVia = {
  via: { uri: `at://${target}/org.hypercerts.collection/p`, cid: "cid-via" },
};
const hiddenFollow = follow(account("hidden"), target);
const hiddenEntityFollow = entityFollow(account("hidden"), ENTITY);

const rows = [
  // target: one follow, a duplicate pair, a project-via follow alone, a
  // project-via follow beside a genuine one, a hidden follow, and a follow
  // of someone else.
  follow(account("one"), target),
  follow(account("twice"), target),
  follow(account("twice"), target),
  follow(account("projectonly"), target, projectVia),
  follow(account("both"), target, projectVia),
  follow(account("both"), target),
  hiddenFollow,
  follow(account("one"), account("someone")),
  // ENTITY: a duplicate pair under two CIDs, one follow, a hidden follow, and a
  // follow of another entity.
  entityFollow(account("twice"), ENTITY),
  entityFollow(account("twice"), ENTITY, "cid-entity-edited"),
  entityFollow(account("one"), ENTITY),
  hiddenEntityFollow,
  entityFollow(account("one"), "at://did:plc:owner/org.hypercerts.collection/other"),
];

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);
await hideRecords(db, [hiddenFollow, hiddenEntityFollow]);

async function request(id, query) {
  const params = xrpcParams(query, queryLexicon(id).defs.main.parameters);
  const [{ outcome }] = await runHandler(db, handlerSource(id), [{ name: id, params }]);
  assert.ifError(outcome.error);
  return outcome.result;
}

async function followerCounts(subjects) {
  const { counts } = await request("app.certified.graph.getFollowerCounts", { subjects });
  return counts;
}

const countOf = (entry) => entry.followerCount;

test("listActorFollowers totalCount equals getFollowerCounts for the account (153-13)", async () => {
  const subjects = [target, account("someone"), account("nobody")];
  const counts = await followerCounts(subjects);
  for (const [index, subject] of subjects.entries()) {
    const { totalCount } = await request("app.certified.graph.listActorFollowers", {
      actor: subject,
      limit: "1",
    });
    assert.equal(totalCount, countOf(counts[index]), `${subject}`);
  }
  // one, twice and both; not projectonly, hidden or the duplicate.
  assert.equal(countOf(counts[0]), 3);
});

test("listEntityFollowers totalCount equals getFollowerCounts for the entity (153-13)", async () => {
  const subjects = [ENTITY, UNFOLLOWED_ENTITY];
  const counts = await followerCounts(subjects);
  for (const [index, subject] of subjects.entries()) {
    const { totalCount } = await request("app.certified.graph.listEntityFollowers", {
      entity: subject,
      limit: "1",
    });
    assert.equal(totalCount, countOf(counts[index]), `${subject}`);
  }
  // twice and one; not hidden or the duplicate under another CID.
  assert.equal(countOf(counts[0]), 2);
});
