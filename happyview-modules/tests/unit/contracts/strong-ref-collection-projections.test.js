// Collection items, collection `location` and collection `tags` are strong
// references (AT-URI plus pinned CID) that resolve to the version currently
// indexed at the URI (TECH-920). The pinned CID stays next to the resolved
// record's CID. Runs the generated handlers on PGlite with the record
// validator's migrations.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#137.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";

const COLLECTION = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const FEATURE = "org.hypercerts.entity.feature";
const LOCATION = "app.certified.location";
const TAG = "org.hypercerts.vocab.tag";
const ENTITY_FOLLOW = "app.certified.graph.entityFollow";
const OWNER = "did:plc:collectionowner";
const TARGETS = "did:plc:targetauthor";
const FOLLOWER = "did:plc:follower";

const uriOf = (did, collection, rkey) => `at://${did}/${collection}/${rkey}`;
const cidOf = (rkey) => `cid-current-${rkey}`;
const pinnedOf = (rkey) => `cid-pinned-${rkey}`;

// Rows to seed, indexed one minute apart in the order they are added.
const rows = [];
const tick = clock();

/** Adds a record whose current CID is cid-current-<rkey>; returns its URI. */
function put(did, collection, rkey, body) {
  const row = recordRow(did, collection, rkey, body, { at: tick().at, cid: cidOf(rkey) });
  rows.push(row);
  return row.uri;
}

// A reference pinned to an older version (the target was edited since), or to
// the version that is still current.
const edited = (uri) => ({ uri, cid: pinnedOf(uri.split("/").at(-1)) });
const unedited = (uri) => ({ uri, cid: cidOf(uri.split("/").at(-1)) });
const item = (reference) => ({ itemIdentifier: reference });

// Targets, all in another repository than the collections that reference them.
const activity = {
  unedited: put(TARGETS, ACTIVITY, "activity-unedited", { title: "Unedited" }),
  edited: put(TARGETS, ACTIVITY, "activity-edited", { title: "Edited" }),
  invalidNow: put(TARGETS, ACTIVITY, "activity-invalid-now", { title: "Invalid now" }),
  invalidBefore: put(TARGETS, ACTIVITY, "activity-invalid-before", { title: "Valid now" }),
  missing: uriOf(TARGETS, ACTIVITY, "activity-missing"),
};
const feature = put(TARGETS, FEATURE, "feature-edited", { name: "Edited feature" });
const nested = put(TARGETS, COLLECTION, "nested-edited", { title: "Edited nested" });
const location = {
  edited: put(TARGETS, LOCATION, "location-edited", { name: "Edited location" }),
  unedited: put(TARGETS, LOCATION, "location-unedited", { name: "Unedited location" }),
  invalidNow: put(TARGETS, LOCATION, "location-invalid-now", { name: "Invalid now" }),
  invalidBefore: put(TARGETS, LOCATION, "location-invalid-before", { name: "Valid now" }),
};
const tag = {
  edited: put(TARGETS, TAG, "tag-edited", { key: "edited" }),
  unedited: put(TARGETS, TAG, "tag-unedited", { key: "unedited" }),
  invalidNow: put(TARGETS, TAG, "tag-invalid-now", { key: "invalid-now" }),
  invalidBefore: put(TARGETS, TAG, "tag-invalid-before", { key: "valid-now" }),
};

// The current version of each *invalidNow target fails validation. Each
// *invalidBefore target's pinned (older) version failed validation, and its
// current version is valid.
const invalidRow = (uri, collection, cid) => ({ uri, cid, collection });
const rkeyOf = (uri) => uri.split("/").at(-1);
const invalid = [
  invalidRow(activity.invalidNow, ACTIVITY, cidOf(rkeyOf(activity.invalidNow))),
  invalidRow(activity.invalidBefore, ACTIVITY, pinnedOf(rkeyOf(activity.invalidBefore))),
  invalidRow(location.invalidNow, LOCATION, cidOf(rkeyOf(location.invalidNow))),
  invalidRow(location.invalidBefore, LOCATION, pinnedOf(rkeyOf(location.invalidBefore))),
  invalidRow(tag.invalidNow, TAG, cidOf(rkeyOf(tag.invalidNow))),
  invalidRow(tag.invalidBefore, TAG, pinnedOf(rkeyOf(tag.invalidBefore))),
];

const collections = {
  items: put(OWNER, COLLECTION, "items", {
    title: "Items",
    items: [
      item(unedited(activity.unedited)),
      item(edited(activity.edited)),
      item(edited(nested)),
      item(edited(feature)),
      item(edited(activity.invalidNow)),
      item(edited(activity.invalidBefore)),
    ],
  }),
  edited: put(OWNER, COLLECTION, "edited", {
    title: "Forest edited",
    location: edited(location.edited),
    tags: [edited(tag.edited), unedited(tag.unedited)],
  }),
  // Two more collections pin the same location at two other versions.
  sharedA: put(OWNER, COLLECTION, "shared-a", {
    title: "Forest shared A",
    location: { uri: location.edited, cid: "cid-version-a" },
  }),
  sharedB: put(OWNER, COLLECTION, "shared-b", {
    title: "Forest shared B",
    location: { uri: location.edited, cid: "cid-version-b" },
  }),
  invalidNow: put(OWNER, COLLECTION, "invalid-now", {
    title: "Forest invalid now",
    location: unedited(location.invalidNow),
    tags: [unedited(tag.invalidNow)],
  }),
  invalidBefore: put(OWNER, COLLECTION, "invalid-before", {
    title: "Forest invalid before",
    location: edited(location.invalidBefore),
    tags: [edited(tag.invalidBefore)],
  }),
  malformed: put(OWNER, COLLECTION, "malformed", {
    title: "Forest malformed",
    location: { uri: "not-an-at-uri", cid: "cid-x" },
    tags: [{ uri: tag.edited }, edited(tag.edited), { uri: tag.unedited, cid: 7 }],
  }),
};

// FOLLOWER follows the collections whose references were edited, are invalid or
// are malformed (137-12).
const followed = [
  collections.edited,
  collections.invalidNow,
  collections.invalidBefore,
  collections.malformed,
];
for (const [index, uri] of followed.entries()) {
  put(FOLLOWER, ENTITY_FOLLOW, `follow-${index}`, { subject: { uri } });
}

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);
await hideRecords(db, invalid);

/** Runs one request and returns its result and every query it made. */
async function call(endpoint, params) {
  const [{ outcome, calls }] = await runHandler(db, handlerSource(endpoint), [
    { name: endpoint, params },
  ]);
  assert.ifError(outcome.error);
  return { result: outcome.result, calls };
}

const itemsOf = async (uri) => (await call("listCollectionItems", { collection: uri })).result;
const byUri = (views) => new Map(views.map((view) => [view.uri, view]));

// The projection a collection's reference must have: its own URI and pinned
// CID, and the current record at that URI.
function resolved(reference, uri) {
  assert.equal(reference.uri, uri);
  assert.ok(reference.record, `${uri} resolves`);
  assert.equal(reference.record.uri, uri);
  assert.equal(reference.record.cid, cidOf(rkeyOf(uri)));
  return reference;
}

test("listCollectionItems resolves an unedited item with record.cid equal to the pinned cid (137-2)", async () => {
  const { items } = await itemsOf(collections.items);
  const [first] = items;
  assert.deepEqual(first.itemIdentifier, unedited(activity.unedited));
  assert.equal(first.record.$type, "org.hypercerts.claim.getActivity#activityView");
  assert.equal(first.record.uri, activity.unedited);
  assert.equal(first.record.cid, first.itemIdentifier.cid);
  assert.equal(first.record.record.title, "Unedited");
});

test("listCollectionItems keeps an edited activity, nested collection and feature in source order, resolved by URI with the pinned cid kept (137-1, 137-3, 137-5)", async () => {
  const { items } = await itemsOf(collections.items);
  assert.deepEqual(
    items.map(({ itemIdentifier }) => itemIdentifier.uri),
    [
      activity.unedited,
      activity.edited,
      nested,
      feature,
      activity.invalidNow,
      activity.invalidBefore,
    ],
  );
  const expectations = [
    [items[1], activity.edited, "org.hypercerts.claim.getActivity#activityView"],
    [items[2], nested, "org.hypercerts.collection.listCollectionItems#collectionSummaryView"],
    [items[3], feature, "org.hypercerts.collection.listCollectionItems#featureView"],
  ];
  for (const [entry, uri, type] of expectations) {
    assert.deepEqual(entry.itemIdentifier, edited(uri));
    assert.equal(entry.record.$type, type);
    assert.equal(entry.record.uri, uri);
    assert.equal(entry.record.cid, cidOf(rkeyOf(uri)));
    assert.notEqual(entry.record.cid, entry.itemIdentifier.cid);
  }
  assert.equal(items[2].record.title, "Edited nested");
  assert.equal(items[3].record.record.name, "Edited feature");
});

test("listCollectionItems nulls an item whose current version is invalid, and resolves one whose pinned version was invalid (137-20)", async () => {
  const { items } = await itemsOf(collections.items);
  const [invalidNow, invalidBefore] = items.slice(4);
  assert.deepEqual(invalidNow.itemIdentifier, edited(activity.invalidNow));
  assert.equal(invalidNow.record, null);
  assert.deepEqual(invalidBefore.itemIdentifier, edited(activity.invalidBefore));
  assert.equal(invalidBefore.record?.uri, activity.invalidBefore);
  assert.equal(invalidBefore.record?.cid, cidOf(rkeyOf(activity.invalidBefore)));
});

test("getCollection resolves an edited location to its current record and keeps the pinned cid (137-8)", async () => {
  const { collection } = (await call("getCollection", { uri: collections.edited })).result;
  const projected = resolved(collection.location, location.edited);
  assert.equal(projected.cid, pinnedOf(rkeyOf(location.edited)));
  assert.notEqual(projected.cid, projected.record.cid);
  assert.equal(projected.record.record.name, "Edited location");
  // Tags in the same collection: the edited one differs, the unedited one matches.
  const [editedTag, uneditedTag] = collection.tags;
  assert.equal(resolved(editedTag, tag.edited).cid, pinnedOf(rkeyOf(tag.edited)));
  assert.equal(resolved(uneditedTag, tag.unedited).cid, uneditedTag.record.cid);
});

test("listCollections and searchCollections resolve an edited location by URI and keep the pinned cid (137-8)", async () => {
  for (const [endpoint, params] of [
    ["listCollections", { uris: [collections.edited] }],
    ["searchCollections", { search: "Forest edited" }],
  ]) {
    const { collections: found } = (await call(endpoint, params)).result;
    const view = byUri(found).get(collections.edited);
    assert.ok(view, `${endpoint} returns the collection`);
    const projected = resolved(view.location, location.edited);
    assert.equal(projected.cid, pinnedOf(rkeyOf(location.edited)), endpoint);
  }
});

test("listCollections and searchCollections look up a location shared at different pinned cids once and give each collection its own pinned cid (137-11)", async () => {
  const pinned = {
    [collections.edited]: pinnedOf(rkeyOf(location.edited)),
    [collections.sharedA]: "cid-version-a",
    [collections.sharedB]: "cid-version-b",
  };
  for (const [endpoint, params] of [
    ["listCollections", { uris: Object.keys(pinned) }],
    ["searchCollections", { search: "Forest", limit: 100 }],
  ]) {
    const { result, calls } = await call(endpoint, params);
    const views = byUri(result.collections);
    for (const [uri, cid] of Object.entries(pinned)) {
      const projected = resolved(views.get(uri).location, location.edited);
      assert.equal(projected.cid, cid, `${endpoint} ${uri}`);
    }
    const lookups = calls.filter(
      ({ sql }) => sql.includes(`'${LOCATION}'`) && /\buri IN \(/.test(sql),
    );
    const bound = lookups.flatMap(({ binds }) => binds);
    assert.equal(bound.filter((uri) => uri === location.edited).length, 1, endpoint);
  }
});

test("collection location and tags null a target whose current version is invalid, and resolve one whose pinned version was invalid (137-20)", async () => {
  const { collection: now } = (await call("getCollection", { uri: collections.invalidNow })).result;
  assert.deepEqual(now.location, { ...unedited(location.invalidNow), record: null });
  assert.deepEqual(now.tags, [{ ...unedited(tag.invalidNow), record: null }]);

  const { collection: before } = (await call("getCollection", { uri: collections.invalidBefore }))
    .result;
  assert.equal(
    resolved(before.location, location.invalidBefore).cid,
    edited(location.invalidBefore).cid,
  );
  assert.equal(resolved(before.tags[0], tag.invalidBefore).cid, edited(tag.invalidBefore).cid);
});

test("listEntityFollowing hydrates a followed collection's location and tags as listCollections does (137-12)", async () => {
  const { entities } = (await call("listEntityFollowing", { actor: FOLLOWER, limit: 100 })).result;
  const following = byUri(entities.map(({ entity }) => entity));
  const listed = byUri((await call("listCollections", { uris: followed })).result.collections);
  for (const uri of followed) {
    const entity = following.get(uri);
    assert.ok(entity, `${uri} is hydrated`);
    assert.deepEqual(entity.location, listed.get(uri).location, `${uri} location`);
    assert.deepEqual(entity.tags, listed.get(uri).tags, `${uri} tags`);
  }
  // The edited references resolve by URI with the pinned cid kept.
  const editedEntity = following.get(collections.edited);
  assert.equal(
    resolved(editedEntity.location, location.edited).cid,
    pinnedOf(rkeyOf(location.edited)),
  );
  assert.equal(resolved(editedEntity.tags[0], tag.edited).cid, pinnedOf(rkeyOf(tag.edited)));
  // The followed collection with malformed references is still returned, without them.
  const malformed = following.get(collections.malformed);
  assert.ok(malformed, "the collection with malformed references is hydrated");
  // Its location is not an AT-URI, so it is left out; of its three tags only the
  // one with a string cid is a strong reference.
  assert.equal(Object.hasOwn(malformed, "location"), false);
  assert.deepEqual(
    malformed.tags.map(({ uri, cid }) => ({ uri, cid })),
    [edited(tag.edited)],
  );
  assert.equal(resolved(malformed.tags[0], tag.edited).cid, pinnedOf(rkeyOf(tag.edited)));
});
