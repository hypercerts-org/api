// Runs the generated listAttachments and listMeasurements handlers on PGlite
// (with the validator's migrations, so the subjects GIN indexes exist) against
// records whose `subjects` take every shape the containment filter must handle.
// Each result must equal what the previous filter, an EXISTS over
// jsonb_array_elements comparing each element's ->>'uri', selects.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler } from "../../pglite/happyview.js";

const ATTACHMENT = "org.hypercerts.context.attachment";
const MEASUREMENT = "org.hypercerts.context.measurement";
const S1 = "at://did:plc:subject1/org.hypercerts.claim.activity/a";
const S2 = "at://did:plc:subject2/org.hypercerts.collection/b";
const MISSING = "at://did:plc:missing/org.hypercerts.claim.activity/z";

// Record bodies per key: matching shapes first, then shapes that never match.
const subjectShapes = {
  one: { subjects: [{ uri: S1, cid: "c1" }] },
  both: {
    subjects: [
      { uri: S1, cid: "c1" },
      { uri: S2, cid: "c2" },
    ],
  },
  repeated: { subjects: [{ uri: S1 }, { uri: S1 }] },
  extraKeys: { subjects: [{ uri: S2, cid: "c2", note: { uri: MISSING } }] },
  escaped: `{"subjects":[{"uri":"at://did:plc:subject1/org.hypercerts.claim.activity/\\u0061"}]}`,
  object: { subjects: { uri: S1 } },
  string: { subjects: S1 },
  strings: { subjects: [S1] },
  noUri: { subjects: [{ cid: "c1" }] },
  uriArray: { subjects: [{ uri: [S1] }] },
  uriObject: { subjects: [{ uri: { uri: S1 } }] },
  nested: { subjects: [[{ uri: S1 }]] },
  missingKey: {},
  nullSubjects: { subjects: null },
  hidden: { subjects: [{ uri: S1 }] },
};
const matching = { [S1]: ["one", "both", "repeated", "escaped"], [S2]: ["both", "extraKeys"] };

const did = "did:plc:publisher";
const uriOf = (collection, key) => `at://${did}/${collection}/${key}`;

function rows(collection) {
  return Object.entries(subjectShapes).map(([key, body], index) => {
    const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    const record =
      typeof body === "string"
        ? `{"$type":"${collection}","createdAt":"${stamp}",${body.slice(1)}`
        : JSON.stringify({ $type: collection, createdAt: stamp, ...body });
    return [uriOf(collection, key), did, collection, key, record, `cid-${key}`, stamp, stamp];
  });
}

const db = await createDatabase();
after(() => db.close());
for (const collection of [ATTACHMENT, MEASUREMENT]) {
  for (const row of rows(collection)) {
    await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", row);
  }
  await hideRecords(db, [{ uri: uriOf(collection, "hidden"), cid: "cid-hidden", collection }]);
}

// The filter these lists used before migration 008, on visible records.
async function previousMatches(collection, subjects) {
  const { rows: found } = await db.query(
    `SELECT r.uri FROM happyview_records AS r
      WHERE r.collection = $1
        AND NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i
                         WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(r.record::jsonb->'subjects') = 'array'
                   THEN r.record::jsonb->'subjects' ELSE '[]'::jsonb END) AS subject(value)
            WHERE subject.value->>'uri' = ANY($2))`,
    [collection, subjects],
  );
  return found.map(({ uri }) => uri).toSorted();
}

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

for (const [endpoint, collection, key] of [
  ["listAttachments", ATTACHMENT, "attachments"],
  ["listMeasurements", MEASUREMENT, "measurements"],
]) {
  const list = async (params) => {
    const [{ outcome }] = await runHandler(db, source(endpoint), [{ name: endpoint, params }]);
    assert.ifError(outcome.error);
    return outcome.result;
  };
  const expected = (...subjects) =>
    [...new Set(subjects.flatMap((subject) => matching[subject] ?? []))]
      .map((name) => uriOf(collection, name))
      .toSorted();

  for (const subjects of [[S1], [S2], [S1, S2, S1], [MISSING], [S1, MISSING]]) {
    test(`${endpoint} subjects ${subjects.length} values matches the previous filter, once per record`, async () => {
      const result = await list({ subjects, includeTotal: true, limit: 100 });
      const uris = result[key].map(({ uri }) => uri);
      assert.equal(new Set(uris).size, uris.length);
      assert.deepEqual(uris.toSorted(), expected(...subjects));
      assert.deepEqual(uris.toSorted(), await previousMatches(collection, subjects));
      assert.equal(result.totalCount, uris.length);
    });
  }

  test(`${endpoint} subjects pages and totals agree with a full walk`, async () => {
    const subjects = [S1, S2];
    const walked = [];
    let cursor;
    do {
      const page = await list({
        subjects,
        includeTotal: true,
        limit: 2,
        ...(cursor && { cursor }),
      });
      assert.equal(page.totalCount, expected(...subjects).length);
      walked.push(...page[key].map(({ uri }) => uri));
      cursor = page.cursor;
    } while (cursor);
    assert.deepEqual(walked.toSorted(), expected(...subjects));
    assert.equal(new Set(walked).size, walked.length);
  });
}
