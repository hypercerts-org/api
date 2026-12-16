// Runs the generated listCollections and searchCollections handlers on PGlite
// (with the validator's migrations, so the items and tags GIN indexes exist)
// against collections whose `items` and `tags` take every shape the containment
// filters must handle. Each result must equal what the previous filters select:
// an EXISTS over jsonb_array_elements comparing each item's
// ->'itemIdentifier'->>'uri' with any requested item, and one such EXISTS per
// requested tag comparing each tag's ->>'uri'.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler } from "../../pglite/happyview.js";

const COLLECTION = "org.hypercerts.collection";
const I1 = "at://did:plc:item1/org.hypercerts.claim.activity/a";
const I2 = "at://did:plc:item2/org.hypercerts.collection/b";
const T1 = "at://did:plc:tagger/org.hypercerts.vocab.tag/t1";
const T2 = "at://did:plc:tagger/org.hypercerts.vocab.tag/t2";
const MISSING_ITEM = "at://did:plc:missing/org.hypercerts.claim.activity/z";
const MISSING_TAG = "at://did:plc:tagger/org.hypercerts.vocab.tag/missing";
const item = (uri) => ({ itemIdentifier: { uri, cid: "ci" } });

// Record bodies per key: matching shapes first, then shapes that never match.
const shapes = {
  itemOne: { items: [item(I1)] },
  itemBoth: { items: [item(I1), { ...item(I2), itemWeight: "2" }] },
  itemRepeated: { items: [item(I1), item(I1)] },
  itemExtraKeys: { items: [{ itemIdentifier: { uri: I2, cid: "ci", note: { uri: I1 } } }] },
  itemEscaped: `{"items":[{"itemIdentifier":{"uri":"at://did:plc:item1/org.hypercerts.claim.activity/\\u0061"}}]}`,
  itemsObject: { items: item(I1) },
  itemsString: { items: I1 },
  itemStrings: { items: [I1] },
  itemFlatUri: { items: [{ uri: I1 }] },
  itemIdentifierString: { items: [{ itemIdentifier: I1 }] },
  itemIdentifierArray: { items: [{ itemIdentifier: [{ uri: I1 }] }] },
  itemUriArray: { items: [{ itemIdentifier: { uri: [I1] } }] },
  itemUriObject: { items: [{ itemIdentifier: { uri: { uri: I1 } } }] },
  itemNested: { items: [[item(I1)]] },
  itemNull: { items: null },
  tagOne: { tags: [{ uri: T1, cid: "ct" }] },
  tagBoth: { tags: [{ uri: T1 }, { uri: T2, cid: "ct" }] },
  tagRepeated: { tags: [{ uri: T1 }, { uri: T1 }] },
  tagOther: { tags: [{ uri: T2, note: { uri: T1 } }] },
  tagEscaped: `{"tags":[{"uri":"at://did:plc:tagger/org.hypercerts.vocab.tag/t\\u0031"}]}`,
  tagsObject: { tags: { uri: T1 } },
  tagStrings: { tags: [T1, T2] },
  tagUriArray: { tags: [{ uri: [T1] }, { uri: T2 }] },
  tagNested: { tags: [[{ uri: T1 }], { uri: T2 }] },
  tagNull: { tags: null },
  itemAndTag: { items: [item(I1)], tags: [{ uri: T1 }] },
  missingKeys: {},
  hidden: { items: [item(I1)], tags: [{ uri: T1 }, { uri: T2 }] },
};
const matchingItems = {
  [I1]: ["itemOne", "itemBoth", "itemRepeated", "itemEscaped", "itemAndTag"],
  [I2]: ["itemBoth", "itemExtraKeys"],
};
const tagged = {
  [T1]: ["tagOne", "tagBoth", "tagRepeated", "tagEscaped", "itemAndTag"],
  [T2]: ["tagBoth", "tagOther", "tagUriArray", "tagNested"],
};

const did = "did:plc:publisher";
const uriOf = (key) => `at://${did}/${COLLECTION}/${key}`;

const db = await createDatabase();
after(() => db.close());
for (const [index, [key, body]] of Object.entries(shapes).entries()) {
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  const record =
    typeof body === "string"
      ? `{"$type":"${COLLECTION}","title":"${key}","createdAt":"${stamp}",${body.slice(1)}`
      : JSON.stringify({ $type: COLLECTION, title: key, createdAt: stamp, ...body });
  await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
    uriOf(key),
    did,
    COLLECTION,
    key,
    record,
    `cid-${key}`,
    stamp,
    stamp,
  ]);
}
await hideRecords(db, [{ uri: uriOf("hidden"), cid: "cid-hidden", collection: COLLECTION }]);

// The filters these lists used before migration 009, on visible records.
async function previousMatches({ itemUris, tagUris = [] }) {
  const elements = (field) =>
    `jsonb_array_elements(CASE WHEN jsonb_typeof(r.record::jsonb->'${field}') = 'array' ` +
    `THEN r.record::jsonb->'${field}' ELSE '[]'::jsonb END)`;
  const where = [];
  const binds = [tagUris];
  if (itemUris) {
    binds.push(itemUris);
    where.push(
      `EXISTS (SELECT 1 FROM ${elements("items")} AS item(value)
                WHERE item.value->'itemIdentifier'->>'uri' = ANY($2))`,
    );
  }
  // Every requested tag, as one EXISTS per tag did.
  where.push(
    `NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS wanted(uri)
                  WHERE NOT EXISTS (SELECT 1 FROM ${elements("tags")} AS tag(value)
                                     WHERE tag.value->>'uri' = wanted.uri))`,
  );
  const { rows } = await db.query(
    `SELECT r.uri FROM happyview_records AS r
      WHERE r.collection = '${COLLECTION}'
        AND NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i
                         WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)
        AND ${where.join(" AND ")}`,
    binds,
  );
  return rows.map(({ uri }) => uri).toSorted();
}

function expected({ itemUris, tagUris = [] }) {
  let keys = Object.keys(shapes).filter((key) => key !== "hidden");
  if (itemUris) {
    const found = new Set(itemUris.flatMap((uri) => matchingItems[uri] ?? []));
    keys = keys.filter((key) => found.has(key));
  }
  for (const tag of tagUris) keys = keys.filter((key) => (tagged[tag] ?? []).includes(key));
  return keys.map(uriOf).toSorted();
}

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

const filterCases = [
  { itemUris: [I1] },
  { itemUris: [I2] },
  { itemUris: [I1, I2, I1] },
  { itemUris: [MISSING_ITEM] },
  { itemUris: [I1, MISSING_ITEM] },
  { tagUris: [T1] },
  { tagUris: [T2] },
  { tagUris: [T1, T2] },
  { tagUris: [T2, T1, T2] },
  { tagUris: [MISSING_TAG] },
  { tagUris: [T1, MISSING_TAG] },
  { itemUris: [I1], tagUris: [T1] },
  { itemUris: [I1, I2], tagUris: [T1, T2] },
];
const describe = (filters) =>
  Object.entries(filters)
    .map(([key, uris]) => `${key} ${uris.length}`)
    .join(", ");

for (const [endpoint, extra] of [
  ["listCollections", { includeTotal: true }],
  ["searchCollections", { search: "" }],
]) {
  const list = async (params) => {
    const [{ outcome }] = await runHandler(db, source(endpoint), [{ name: endpoint, params }]);
    assert.ifError(outcome.error);
    return outcome.result;
  };

  for (const filters of filterCases) {
    test(`${endpoint} ${describe(filters)} matches the previous filters, once per record`, async () => {
      const result = await list({ ...filters, ...extra, limit: 100 });
      const uris = result.collections.map(({ uri }) => uri);
      assert.equal(new Set(uris).size, uris.length);
      assert.deepEqual(uris.toSorted(), expected(filters));
      assert.deepEqual(uris.toSorted(), await previousMatches(filters));
      if (extra.includeTotal) assert.equal(result.totalCount, uris.length);
    });
  }
}

test("listCollections item and tag pages and totals agree with a full walk", async () => {
  for (const filters of [{ itemUris: [I1, I2] }, { tagUris: [T2] }]) {
    const walked = [];
    let cursor;
    do {
      const [{ outcome }] = await runHandler(db, source("listCollections"), [
        {
          name: "listCollections",
          params: { ...filters, includeTotal: true, limit: 2, ...(cursor && { cursor }) },
        },
      ]);
      assert.ifError(outcome.error);
      assert.equal(outcome.result.totalCount, expected(filters).length);
      walked.push(...outcome.result.collections.map(({ uri }) => uri));
      cursor = outcome.result.cursor;
    } while (cursor);
    assert.deepEqual(walked.toSorted(), expected(filters));
    assert.equal(new Set(walked).size, walked.length);
  }
});
