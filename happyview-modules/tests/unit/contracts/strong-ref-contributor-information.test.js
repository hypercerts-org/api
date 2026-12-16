// An activity contributor's contributorIdentity strong reference (AT-URI plus
// pinned CID) resolves to the contributorInformation record currently indexed
// at the URI (TECH-920), both in the activity views and in the contributors and
// involvedActors filters. Runs the generated handlers on PGlite with the record
// validator's migrations.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#137.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const INFORMATION = "org.hypercerts.claim.contributorInformation";
const ENTITY_FOLLOW = "app.certified.graph.entityFollow";
const PUBLISHER = "did:plc:activitypublisher";
const OWNER = "did:plc:informationowner";
const FOLLOWER = "did:plc:follower";
// The DID each contributorInformation record identifies today.
const EDITED_DID = "did:plc:editedcontributor";
const NON_STRING_DID = "did:plc:nonstringcid";
const NO_CID_DID = "did:plc:nocid";
const INVALID_NOW_DID = "did:plc:invalidnow";
const INVALID_BEFORE_DID = "did:plc:invalidbefore";

const cidOf = (rkey) => `cid-current-${rkey}`;
const pinnedOf = (rkey) => `cid-pinned-${rkey}`;
const rkeyOf = (uri) => uri.split("/").at(-1);

// Rows to seed, indexed one minute apart in the order they are added.
const rows = [];
const tick = clock();

/** Adds a record titled <rkey> whose current CID is cid-current-<rkey>; returns its URI. */
function put(did, collection, rkey, body) {
  const at = tick().at;
  const row = recordRow(did, collection, rkey, { title: rkey, ...body }, { at, cid: cidOf(rkey) });
  rows.push(row);
  return row.uri;
}

const information = {
  edited: put(OWNER, INFORMATION, "edited", { identifier: EDITED_DID }),
  nonString: put(OWNER, INFORMATION, "non-string", { identifier: NON_STRING_DID }),
  noCid: put(OWNER, INFORMATION, "no-cid", { identifier: NO_CID_DID }),
  invalidNow: put(OWNER, INFORMATION, "invalid-now", { identifier: INVALID_NOW_DID }),
  invalidBefore: put(OWNER, INFORMATION, "invalid-before", {
    identifier: INVALID_BEFORE_DID,
  }),
  deleted: `at://${OWNER}/${INFORMATION}/deleted`,
};

// Every link is pinned to an older version than the indexed one (edited since).
const linked = (uri, cid = pinnedOf(rkeyOf(uri))) => ({ contributorIdentity: { uri, cid } });
const activity = {
  edited: put(PUBLISHER, ACTIVITY, "with-edited", {
    contributors: [linked(information.edited)],
  }),
  deleted: put(PUBLISHER, ACTIVITY, "with-deleted", {
    contributors: [linked(information.edited), linked(information.deleted)],
  }),
  nonString: put(PUBLISHER, ACTIVITY, "with-non-string-cid", {
    contributors: [linked(information.nonString, 42)],
  }),
  noCid: put(PUBLISHER, ACTIVITY, "with-no-cid", {
    contributors: [{ contributorIdentity: { uri: information.noCid } }],
  }),
  invalid: put(PUBLISHER, ACTIVITY, "with-invalid", {
    contributors: [linked(information.invalidNow), linked(information.invalidBefore)],
  }),
};
put(FOLLOWER, ENTITY_FOLLOW, "follow-edited", { subject: { uri: activity.edited } });
put(FOLLOWER, ENTITY_FOLLOW, "follow-deleted", { subject: { uri: activity.deleted } });

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);
// The current version of invalidNow fails validation; invalidBefore's pinned
// (older) version failed, and its current version is valid.
await hideRecords(db, [
  { uri: information.invalidNow, cid: cidOf("invalid-now"), collection: INFORMATION },
  { uri: information.invalidBefore, cid: pinnedOf("invalid-before"), collection: INFORMATION },
]);

async function call(endpoint, params) {
  const [{ outcome }] = await runHandler(db, handlerSource(endpoint), [{ name: endpoint, params }]);
  assert.ifError(outcome.error);
  return outcome.result;
}

const getActivity = async (uri) => (await call("getActivity", { uri })).activity;

/** The activity URIs each contributor filter returns on both lists. */
async function matches(filter, dids) {
  const found = {};
  for (const [endpoint, extra] of [
    ["listActivities", {}],
    ["searchActivities", { search: "" }],
  ]) {
    const result = await call(endpoint, { [filter]: dids, ...extra, limit: 100 });
    found[endpoint] = result.activities.map(({ uri }) => uri).toSorted();
  }
  return found;
}

const both = (uris) => ({ listActivities: uris, searchActivities: uris });

test("getActivity nulls only the contributor whose contributorInformation record is deleted (137-14)", async () => {
  const view = await getActivity(activity.deleted);
  assert.equal(view.uri, activity.deleted);
  assert.equal(view.contributors.length, 2);
  const [kept, deleted] = view.contributors;
  assert.equal(kept.contributorInformation?.uri, information.edited);
  assert.deepEqual(deleted.contributorIdentity, linked(information.deleted).contributorIdentity);
  assert.equal(deleted.contributorInformation, null);
  assert.equal(deleted.actor, null);
});

test("searchActivities matches a contributor DID through the current version of an edited contributorInformation record, as listActivities does (137-16)", async () => {
  assert.deepEqual(
    await matches("contributors", [EDITED_DID]),
    both([activity.deleted, activity.edited].toSorted()),
  );
  assert.deepEqual(
    await matches("involvedActors", [EDITED_DID]),
    both([activity.deleted, activity.edited].toSorted()),
  );
});

test("a contributorIdentity whose cid is not a string is not a strong reference and does not match by URI (137-17)", async () => {
  assert.deepEqual(await matches("contributors", [NON_STRING_DID]), both([]));
  assert.deepEqual(await matches("contributors", [NO_CID_DID]), both([]));
  assert.deepEqual(await matches("involvedActors", [NON_STRING_DID, NO_CID_DID]), both([]));
});

test("getActivity nulls a contributorInformation record whose current version is invalid, and resolves one whose pinned version was invalid (137-20)", async () => {
  const [invalidNow, invalidBefore] = (await getActivity(activity.invalid)).contributors;
  assert.equal(invalidNow.contributorInformation, null);
  assert.equal(invalidNow.contributorIdentity.cid, pinnedOf("invalid-now"));
  assert.equal(invalidBefore.contributorInformation?.uri, information.invalidBefore);
  assert.equal(invalidBefore.contributorInformation?.cid, cidOf("invalid-before"));
  assert.equal(invalidBefore.contributorIdentity.cid, pinnedOf("invalid-before"));
  assert.equal(invalidBefore.actor?.did, INVALID_BEFORE_DID);
});

test("contributor filters skip a contributorInformation record whose current version is invalid, and match one whose pinned version was invalid (137-20)", async () => {
  assert.deepEqual(await matches("contributors", [INVALID_NOW_DID]), both([]));
  assert.deepEqual(await matches("contributors", [INVALID_BEFORE_DID]), both([activity.invalid]));
});

test("listEntityFollowing hydrates a followed activity's contributors as getActivity does, by URI with the pinned cid kept (137-12)", async () => {
  const { entities } = await call("listEntityFollowing", { actor: FOLLOWER, limit: 100 });
  const following = new Map(entities.map(({ entity }) => [entity.uri, entity]));
  for (const uri of [activity.edited, activity.deleted]) {
    assert.deepEqual(following.get(uri)?.contributors, (await getActivity(uri)).contributors, uri);
  }
  const [contributor] = following.get(activity.edited).contributors;
  assert.equal(contributor.contributorIdentity.cid, pinnedOf("edited"));
  assert.equal(contributor.contributorInformation.cid, cidOf("edited"));
  assert.equal(contributor.actor.did, EDITED_DID);
});
