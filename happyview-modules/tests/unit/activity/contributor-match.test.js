// Runs the generated listActivities and searchActivities handlers on PGlite
// (with the validator's migrations, so the contributor indexes and functions
// of migration 011 exist) against activities whose `contributors` take every
// shape the indexed filter must handle. Each result must equal what the
// previous filter selects: an EXISTS over jsonb_array_elements matching each
// contributor's inline identity, the authority of an AT-URI identity, and the
// identifier (or its authority) of a linked visible contributorInformation
// record. involvedActors also matches the publisher.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import {
  applyMigrations,
  createDatabase,
  hideRecords,
  migrationSources,
  runHandler,
} from "../../pglite/happyview.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const INFORMATION = "org.hypercerts.claim.contributorInformation";
const PROFILE = "app.certified.actor.profile";
const D1 = "did:plc:contributor1";
const D2 = "did:web:contributor2.example";
const D3 = "did:plc:contributor3";
const OWNER = "did:plc:informationowner";
const MISSING = "did:plc:missing";
const PUBLISHER = "did:plc:publisher";

const informationUri = (key) => `at://${OWNER}/${INFORMATION}/${key}`;
// contributorInformation records by key: their identifier, and whether hidden.
const information = {
  d2: { identifier: D2 },
  uriD1: { identifier: `at://${D1}/org.hypercerts.claim.activity/x` },
  noPath: { identifier: `at://${D1}` },
  number: { identifier: 7 },
  object: { identifier: { did: D1 } },
  hiddenD1: { identifier: D1 },
  d3: { identifier: D3 },
};
// A record outside contributorInformation that carries an identifier.
const profileUri = `at://${OWNER}/${PROFILE}/self`;

const inline = (identity) => ({ contributorIdentity: { identity } });
const linked = (uri, cid = "c") => ({ contributorIdentity: { uri, cid } });

// Activity bodies per key: shapes that match for some DID first, then shapes
// that never match.
const shapes = {
  inline: { contributors: [inline(D1)] },
  inlineBoth: { contributors: [inline(D1), inline(D2)] },
  repeated: { contributors: [inline(D1), inline(D1)] },
  extraKeys: { contributors: [{ ...inline(D2), contributionWeight: "2", role: { identity: D1 } }] },
  escaped: `{"contributors":[{"contributorIdentity":{"identity":"did:plc:contributor\\u0031"}}]}`,
  atUri: { contributors: [inline(`at://${D1}/app.certified.actor.profile/self`)] },
  mixed: { contributors: [inline("https://example.org/someone"), inline(D2)] },
  linkedD2: { contributors: [linked(informationUri("d2"))] },
  linkedUriIdentifier: { contributors: [linked(informationUri("uriD1"))] },
  linkedAndInline: { contributors: [linked(informationUri("d3")), inline(D1)] },
  identityAndLink: {
    contributors: [{ contributorIdentity: { identity: "x", uri: informationUri("d2"), cid: "c" } }],
  },
  // The identity is a contributorInformation URI: only its authority counts.
  identityIsInformationUri: { contributors: [inline(informationUri("d2"))] },
  atUriNoPath: { contributors: [inline(`at://${D1}`)] },
  identityNumber: { contributors: [inline(7)] },
  identityObject: { contributors: [inline({ did: D1 })] },
  identityArray: { contributors: [inline([D1])] },
  linkedNoCid: { contributors: [{ contributorIdentity: { uri: informationUri("d2") } }] },
  linkedCidNumber: { contributors: [linked(informationUri("d2"), 5)] },
  linkedHidden: { contributors: [linked(informationUri("hiddenD1"))] },
  linkedMissing: { contributors: [linked(informationUri("missing"))] },
  linkedNoPath: { contributors: [linked(informationUri("noPath"))] },
  linkedNumber: { contributors: [linked(informationUri("number"))] },
  linkedObject: { contributors: [linked(informationUri("object"))] },
  linkedOtherCollection: { contributors: [linked(profileUri)] },
  linkedDid: { contributors: [linked(D1)] },
  linkedUriArray: { contributors: [linked([informationUri("d2")])] },
  contributorsObject: { contributors: inline(D1) },
  contributorsString: { contributors: D1 },
  contributorStrings: { contributors: [D1] },
  nested: { contributors: [[inline(D1)]] },
  nullContributors: { contributors: null },
  missingKey: {},
  hidden: { contributors: [inline(D1), linked(informationUri("d2"))] },
};
const matching = {
  [D1]: [
    "inline",
    "inlineBoth",
    "repeated",
    "escaped",
    "atUri",
    "linkedUriIdentifier",
    "linkedAndInline",
  ],
  [D2]: ["inlineBoth", "extraKeys", "mixed", "linkedD2", "identityAndLink"],
  [D3]: ["linkedAndInline"],
  [OWNER]: ["identityIsInformationUri"],
};
// Activities published by a requested DID match involvedActors only.
const published = { [D3]: ["ownActivity"] };

const activityUri = (key, did = PUBLISHER) => `at://${did}/${ACTIVITY}/${key}`;
const db = await createDatabase();
after(() => db.close());

async function insertInto(target, uri, did, collection, key, body, stamp) {
  const record =
    typeof body === "string"
      ? `{"$type":"${collection}","title":"${key}","createdAt":"${stamp}",${body.slice(1)}`
      : JSON.stringify({ $type: collection, title: key, createdAt: stamp, ...body });
  await target.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
    uri,
    did,
    collection,
    key,
    record,
    `cid-${key}`,
    stamp,
    stamp,
  ]);
}
const insert = (...row) => insertInto(db, ...row);
const stampOf = (index) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
for (const [index, [key, body]] of Object.entries(shapes).entries()) {
  await insert(activityUri(key), PUBLISHER, ACTIVITY, key, body, stampOf(index));
}
await insert(activityUri("ownActivity", D3), D3, ACTIVITY, "ownActivity", {}, stampOf(100));
for (const [index, [key, body]] of Object.entries(information).entries()) {
  await insert(informationUri(key), OWNER, INFORMATION, key, body, stampOf(200 + index));
}
await insert(profileUri, OWNER, PROFILE, "self", { identifier: D1 }, stampOf(300));
await hideRecords(db, [
  { uri: activityUri("hidden"), cid: "cid-hidden", collection: ACTIVITY },
  { uri: informationUri("hiddenD1"), cid: "cid-hiddenD1", collection: INFORMATION },
]);

// The filter these lists used before migration 011, on visible records.
async function previousMatches({ contributors, involvedActors }) {
  const visible = (alias) =>
    `(SELECT r.* FROM happyview_records AS r WHERE NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i
       WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)) AS ${alias}`;
  const match = (bind) => {
    const identity = "contributor.value->'contributorIdentity'->>'identity'";
    const identifier = "ci.record::jsonb->>'identifier'";
    return `EXISTS (SELECT 1 FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(activity.record::jsonb->'contributors') = 'array'
                   THEN activity.record::jsonb->'contributors' ELSE '[]'::jsonb END) AS contributor(value)
            LEFT JOIN ${visible("ci")} ON ci.collection = '${INFORMATION}'
              AND jsonb_typeof(contributor.value->'contributorIdentity'->'cid') = 'string'
              AND ci.uri = (contributor.value->'contributorIdentity'->>'uri')
            WHERE ${identity} = ANY(${bind})
               OR substring(${identity} from '^at://([^/]+)/') = ANY(${bind})
               OR ${identifier} = ANY(${bind})
               OR substring(${identifier} from '^at://([^/]+)/') = ANY(${bind}))`;
  };
  const where = [];
  const binds = [];
  if (contributors) {
    binds.push(contributors);
    where.push(match(`$${binds.length}`));
  }
  if (involvedActors) {
    binds.push(involvedActors);
    where.push(`(activity.did = ANY($${binds.length}) OR ${match(`$${binds.length}`)})`);
  }
  const { rows } = await db.query(
    `SELECT activity.uri FROM ${visible("activity")}
      WHERE activity.collection = '${ACTIVITY}' AND ${where.join(" AND ")}`,
    binds,
  );
  return rows.map(({ uri }) => uri).toSorted();
}

function expected({ contributors, involvedActors }) {
  const keys = (dids, withPublished) =>
    new Set(
      dids.flatMap((did) => [
        ...(matching[did] ?? []).map((key) => activityUri(key)),
        ...(withPublished ? (published[did] ?? []).map((key) => activityUri(key, did)) : []),
      ]),
    );
  let uris = [
    ...Object.keys(shapes).map((key) => activityUri(key)),
    activityUri("ownActivity", D3),
  ];
  if (contributors) uris = uris.filter((uri) => keys(contributors, false).has(uri));
  if (involvedActors) uris = uris.filter((uri) => keys(involvedActors, true).has(uri));
  return uris.toSorted();
}

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

const filterCases = [
  { contributors: [D1] },
  { contributors: [D2] },
  { contributors: [D3] },
  { contributors: [OWNER] },
  { contributors: [D1, D2, D1] },
  { contributors: [MISSING] },
  { contributors: [D1, MISSING] },
  { involvedActors: [D3] },
  { involvedActors: [D1, D3] },
  { involvedActors: [MISSING] },
  { contributors: [D1], involvedActors: [D2] },
  { contributors: [D2, D3], involvedActors: [D3] },
];
const describe = (filters) =>
  Object.entries(filters)
    .map(([key, dids]) => `${key} ${dids.join(" ")}`)
    .join(", ");

for (const [endpoint, extra] of [
  ["listActivities", { includeTotal: true }],
  ["searchActivities", { search: "" }],
]) {
  const list = async (params) => {
    const [{ outcome }] = await runHandler(db, source(endpoint), [{ name: endpoint, params }]);
    assert.ifError(outcome.error);
    return outcome.result;
  };

  for (const filters of filterCases) {
    test(`${endpoint} ${describe(filters)} matches the previous filter, once per record`, async () => {
      const result = await list({ ...filters, ...extra, limit: 100 });
      const uris = result.activities.map(({ uri }) => uri);
      assert.equal(new Set(uris).size, uris.length);
      assert.deepEqual(uris.toSorted(), expected(filters));
      assert.deepEqual(uris.toSorted(), await previousMatches(filters));
      if (extra.includeTotal) assert.equal(result.totalCount, uris.length);
    });
  }
}

test("listActivities contributor pages and totals agree with a full walk", async () => {
  for (const filters of [{ contributors: [D1, D2] }, { involvedActors: [D1, D3] }]) {
    const walked = [];
    let cursor;
    do {
      const [{ outcome }] = await runHandler(db, source("listActivities"), [
        {
          name: "listActivities",
          params: { ...filters, includeTotal: true, limit: 2, ...(cursor && { cursor }) },
        },
      ]);
      assert.ifError(outcome.error);
      assert.equal(outcome.result.totalCount, expected(filters).length);
      walked.push(...outcome.result.activities.map(({ uri }) => uri));
      cursor = outcome.result.cursor;
    } while (cursor);
    assert.deepEqual(walked.toSorted(), expected(filters));
    assert.equal(new Set(walked).size, walked.length);
  }
});

test("contributor values of any length neither fail a write nor migration 011, and still match", async () => {
  const sources = migrationSources();
  const at = sources.findIndex((sql) => sql.includes("hc_activity_contributor_keys"));
  const longDb = await createDatabase(sources.slice(0, at));
  // Longer than a GIN or B-tree key may be: an inline identity, and a link to a
  // contributorInformation record whose URI is that long. The longest valid
  // DID, and an identity spelling the GIN key of a long link, which must not
  // pose as that link.
  const longIdentity = `did:web:${"a".repeat(3000)}`;
  const longestDid = `did:web:${"b".repeat(2040)}`;
  const longInformationUri = (key) => informationUri(`${key}${"k".repeat(3000)}`);
  const ginKey = (value) => `md5:${createHash("md5").update(value).digest("hex")}`;
  const addActivities = async (when, offset) => {
    const add = (key, body, index) =>
      insertInto(
        longDb,
        activityUri(`${key}${when}`),
        PUBLISHER,
        ACTIVITY,
        `${key}${when}`,
        body,
        stampOf(offset + index),
      );
    await insertInto(
      longDb,
      longInformationUri(when),
      OWNER,
      INFORMATION,
      `info${when}`,
      { identifier: D1 },
      stampOf(offset),
    );
    await add("inline", { contributors: [inline(longIdentity), inline(D1)] }, 1);
    await add("linked", { contributors: [linked(longInformationUri(when))] }, 2);
    await add("longest", { contributors: [inline(longestDid)] }, 3);
    await add("posing", { contributors: [inline(ginKey(longInformationUri(when)))] }, 4);
  };
  try {
    await addActivities("Before", 0);
    await applyMigrations(longDb, sources.slice(at));
    await addActivities("After", 10);
    for (const [endpoint, extra] of [
      ["listActivities", {}],
      ["searchActivities", { search: "" }],
    ]) {
      const list = async (contributors) => {
        const [{ outcome }] = await runHandler(longDb, source(endpoint), [
          { name: endpoint, params: { contributors, ...extra, limit: 100 } },
        ]);
        assert.ifError(outcome.error);
        return outcome.result.activities.map(({ uri }) => uri).toSorted();
      };
      assert.deepEqual(
        await list([D1]),
        ["inlineAfter", "inlineBefore", "linkedAfter", "linkedBefore"]
          .map((key) => activityUri(key))
          .toSorted(),
      );
      assert.deepEqual(
        await list([longestDid]),
        ["longestAfter", "longestBefore"].map((key) => activityUri(key)).toSorted(),
      );
      assert.deepEqual(await list([MISSING]), []);
    }
  } finally {
    await longDb.close();
  }
});
