// Runs the generated listEvaluations handler on PGlite (with the validator's
// migrations, so the evaluators GIN index exists) against evaluations whose
// `evaluators` take every shape the containment filter must handle. Each
// result must equal what the previous filter, an EXISTS over
// jsonb_array_elements comparing each element's ->>'did', selects.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler } from "../../pglite/happyview.js";

const EVALUATION = "org.hypercerts.context.evaluation";
const D1 = "did:plc:evaluator1";
const D2 = "did:web:evaluator2.example";
const MISSING = "did:plc:missing";

// Record bodies per key: matching shapes first, then shapes that never match.
const evaluatorShapes = {
  one: { evaluators: [{ did: D1 }] },
  both: { evaluators: [{ did: D1 }, { did: D2 }] },
  repeated: { evaluators: [{ did: D1 }, { did: D1 }] },
  extraKeys: { evaluators: [{ did: D2, role: "reviewer", note: { did: MISSING } }] },
  escaped: `{"evaluators":[{"did":"did:plc:evaluator\\u0031"}]}`,
  object: { evaluators: { did: D1 } },
  string: { evaluators: D1 },
  strings: { evaluators: [D1] },
  noDid: { evaluators: [{ handle: "evaluator1.example" }] },
  didArray: { evaluators: [{ did: [D1] }] },
  didObject: { evaluators: [{ did: { did: D1 } }] },
  nested: { evaluators: [[{ did: D1 }]] },
  missingKey: {},
  nullEvaluators: { evaluators: null },
  hidden: { evaluators: [{ did: D1 }] },
};
const matching = { [D1]: ["one", "both", "repeated", "escaped"], [D2]: ["both", "extraKeys"] };

const did = "did:plc:publisher";
const uriOf = (key) => `at://${did}/${EVALUATION}/${key}`;

const db = await createDatabase();
after(() => db.close());
for (const [index, [key, body]] of Object.entries(evaluatorShapes).entries()) {
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  const record =
    typeof body === "string"
      ? `{"$type":"${EVALUATION}","createdAt":"${stamp}",${body.slice(1)}`
      : JSON.stringify({ $type: EVALUATION, createdAt: stamp, ...body });
  await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
    uriOf(key),
    did,
    EVALUATION,
    key,
    record,
    `cid-${key}`,
    stamp,
    stamp,
  ]);
}
await hideRecords(db, [{ uri: uriOf("hidden"), cid: "cid-hidden", collection: EVALUATION }]);

// The filter listEvaluations used before migration 010, on visible records.
async function previousMatches(evaluators) {
  const { rows: found } = await db.query(
    `SELECT r.uri FROM happyview_records AS r
      WHERE r.collection = $1
        AND NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i
                         WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(r.record::jsonb->'evaluators') = 'array'
                   THEN r.record::jsonb->'evaluators' ELSE '[]'::jsonb END) AS evaluator(value)
            WHERE evaluator.value->>'did' = ANY($2))`,
    [EVALUATION, evaluators],
  );
  return found.map(({ uri }) => uri).toSorted();
}

const source = readFileSync(
  new URL("../../../lua/endpoints/listEvaluations.lua", import.meta.url),
  "utf8",
);
const list = async (params) => {
  const [{ outcome }] = await runHandler(db, source, [{ name: "listEvaluations", params }]);
  assert.ifError(outcome.error);
  return outcome.result;
};
const expected = (...evaluators) =>
  [...new Set(evaluators.flatMap((evaluator) => matching[evaluator] ?? []))]
    .map((key) => uriOf(key))
    .toSorted();

for (const evaluators of [[D1], [D2], [D1, D2, D1], [MISSING], [D1, MISSING]]) {
  test(`listEvaluations evaluators ${evaluators.length} values matches the previous filter, once per record`, async () => {
    const result = await list({ evaluators, includeTotal: true, limit: 100 });
    const uris = result.evaluations.map(({ uri }) => uri);
    assert.equal(new Set(uris).size, uris.length);
    assert.deepEqual(uris.toSorted(), expected(...evaluators));
    assert.deepEqual(uris.toSorted(), await previousMatches(evaluators));
    assert.equal(result.totalCount, uris.length);
  });
}

test("listEvaluations evaluators pages and totals agree with a full walk", async () => {
  const evaluators = [D1, D2];
  const walked = [];
  let cursor;
  do {
    const page = await list({
      evaluators,
      includeTotal: true,
      limit: 2,
      ...(cursor && { cursor }),
    });
    assert.equal(page.totalCount, expected(...evaluators).length);
    walked.push(...page.evaluations.map(({ uri }) => uri));
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual(walked.toSorted(), expected(...evaluators));
  assert.equal(new Set(walked).size, walked.length);
});
