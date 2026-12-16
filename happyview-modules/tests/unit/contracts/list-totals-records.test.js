// The opt-in totals of the standard record lists (TECH-962), run with the real
// handlers on PGlite. A total counts the visible records that match every
// filter, before cursor and limit, so it is the same on every page of a walk,
// and turning it on changes nothing but the added totalCount.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#135.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";
import { luaPool } from "../list-cases/harness.js";

const AUTHOR = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const SUBJECT = { uri: `at://${OTHER}/org.hypercerts.claim.activity/subject`, cid: "cid-subject" };
const awardUri = (rkey) => `at://${OTHER}/app.certified.badge.award/${rkey}`;
const AWARD = awardUri("award");

// Per list: record collection, page key, the filter that selects AUTHOR's
// records, and a record body. Badge responses are filtered by award instead:
// all of AUTHOR's responses answer AWARD, so the total counts response
// records, of which one recipient has several (135-15).
const lists = {
  listBadgeDefinitions: {
    collection: "app.certified.badge.definition",
    key: "badgeDefinitions",
    body: (n) => ({ title: `Badge ${n}`, badgeType: "volunteer" }),
  },
  listBadgeResponses: {
    collection: "app.certified.badge.response",
    key: "badgeResponses",
    filter: { badgeAward: AWARD },
    body: (n, did) => ({
      badgeAward: { uri: did === AUTHOR ? AWARD : awardUri("other"), cid: "cid-award" },
      response: n % 2 ? "rejected" : "accepted",
    }),
  },
  listLocations: {
    collection: "app.certified.location",
    key: "locations",
    body: (n) => ({
      lpVersion: "1.0.0",
      srs: "https://www.opengis.net/def/crs/OGC/1.3/CRS84",
      locationType: "coordinate-decimal",
      location: { $type: "app.certified.location#string", string: `${n}, 2` },
      name: `Location ${n}`,
    }),
  },
  listAttachments: {
    collection: "org.hypercerts.context.attachment",
    key: "attachments",
    body: (n) => ({ title: `Attachment ${n}`, subjects: [SUBJECT], contentType: "text/plain" }),
  },
  listAcknowledgements: {
    collection: "org.hypercerts.context.acknowledgement",
    key: "acknowledgements",
    body: () => ({ subject: SUBJECT, acknowledged: true }),
  },
  listMeasurements: {
    collection: "org.hypercerts.context.measurement",
    key: "measurements",
    body: (n) => ({ metric: `Metric ${n}`, unit: "t", value: String(n), subjects: [SUBJECT] }),
  },
  listEvaluations: {
    collection: "org.hypercerts.context.evaluation",
    key: "evaluations",
    body: (n) => ({ summary: `Evaluation ${n}`, evaluators: [{ did: OTHER }], subject: SUBJECT }),
  },
  listFeatures: {
    collection: "org.hypercerts.entity.feature",
    key: "features",
    body: (n) => ({ type: "forest", title: `Feature ${n}` }),
  },
  listEvmLinks: {
    collection: "app.certified.link.evm",
    key: "evmLinks",
    filter: { actors: [AUTHOR] },
    body: (n) => ({ address: `0x${String(n + 1).repeat(40)}` }),
  },
  listContributions: {
    collection: "org.hypercerts.claim.contribution",
    key: "contributions",
    body: (n) => ({ role: `Role ${n}` }),
  },
  listContributorInformation: {
    collection: "org.hypercerts.claim.contributorInformation",
    key: "contributorInformation",
    body: (n) => ({ identifier: OTHER, displayName: `Contributor ${n}` }),
  },
  listRights: {
    collection: "org.hypercerts.claim.rights",
    key: "rights",
    body: (n) => ({ rightsName: `Rights ${n}`, rightsType: "license", rightsDescription: "d" }),
  },
  listVocabTags: {
    collection: "org.hypercerts.vocab.tag",
    key: "vocabTags",
    body: (n) => ({ key: `tag-${n}`, label: `Tag ${n}` }),
  },
  listWorkscopeTags: {
    collection: "org.hypercerts.workscope.tag",
    key: "workscopeTags",
    body: (n) => ({ key: `scope-${n}`, label: `Scope ${n}` }),
  },
};

// Per list: three visible records by AUTHOR, one by OTHER, and one by AUTHOR
// that fails validation. The hidden record is the newest, so an unhidden
// record would lead every page.
const VISIBLE_BY_AUTHOR = 3;
const tick = clock();
const rows = [];
const hidden = {};
for (const [name, { collection, body }] of Object.entries(lists)) {
  const add = (did, rkey, n) => {
    const row = recordRow(did, collection, rkey, body(n, did), { at: tick().at });
    rows.push(row);
    return row;
  };
  for (let n = 0; n < VISIBLE_BY_AUTHOR; n += 1) add(AUTHOR, `visible${n}`, n);
  add(OTHER, "other", 7);
  hidden[name] = add(AUTHOR, "hidden", 8);
}
const db = await createDatabase();
const lua = luaPool(1);
after(async () => {
  lua.close();
  await db.close();
});
await seedRecords(db, rows);
await hideRecords(db, Object.values(hidden));

async function list(name, params) {
  const [{ outcome }] = await runHandler(
    db,
    handlerSource(name),
    [{ name, params }],
    undefined,
    lua.run,
  );
  assert.ifError(outcome.error);
  return outcome.result;
}

const urisOf = (page, key) => page[key].map(({ uri }) => uri);

for (const [name, { key, filter = { authors: [AUTHOR] } }] of Object.entries(lists)) {
  test(`${name} totals exclude hidden records and leave the page unchanged (135-12)`, async () => {
    const plain = await list(name, { limit: 100 });
    const counted = await list(name, { limit: 100, includeTotal: true });
    assert.ok(!urisOf(plain, key).includes(hidden[name].uri), "hidden record is listed");
    assert.equal(plain[key].length, VISIBLE_BY_AUTHOR + 1);
    assert.deepEqual(counted, { ...plain, totalCount: VISIBLE_BY_AUTHOR + 1 });
  });

  test(`${name} omitted and false includeTotal return the same page with no totalCount (135-1, 135-2)`, async () => {
    const omitted = await list(name, { ...filter, limit: 2 });
    assert.equal(Object.hasOwn(omitted, "totalCount"), false);
    assert.deepEqual(await list(name, { ...filter, limit: 2, includeTotal: false }), omitted);
  });

  test(`${name} counts filtered matches the same on every page of a walk (135-6, 135-7, 135-8, 135-11)`, async () => {
    const plain = await list(name, { ...filter, limit: 100 });
    assert.equal(plain[key].length, VISIBLE_BY_AUTHOR);
    assert.deepEqual(await list(name, { ...filter, limit: 100, includeTotal: true }), {
      ...plain,
      totalCount: VISIBLE_BY_AUTHOR,
    });
    const pages = await walk((params) => list(name, params), {
      ...filter,
      limit: 1,
      includeTotal: true,
    });
    for (const [index, page] of pages.entries()) {
      assert.equal(page.totalCount, VISIBLE_BY_AUTHOR, `page ${index + 1}`);
    }
    assert.deepEqual(
      pages.flatMap((page) => page[key]),
      plain[key],
    );
  });
}

test("listBadgeResponses counts response records, not recipients (135-15)", async () => {
  // AUTHOR is the one recipient behind every response to AWARD.
  const page = await list("listBadgeResponses", { badgeAward: AWARD, includeTotal: true });
  assert.deepEqual(
    new Set(page.badgeResponses.map(({ uri }) => uri.split("/")[2])),
    new Set([AUTHOR]),
  );
  assert.equal(page.totalCount, VISIBLE_BY_AUTHOR);
});
