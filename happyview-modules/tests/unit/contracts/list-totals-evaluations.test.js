// listEvaluations totals (TECH-962), run with the real handler on PGlite. An
// evaluation that matches several filter values counts once, and one over the
// 1,000-evaluator limit is left out of both the page and the total while the
// walk still continues past it.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#135.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { recordRow, stamp } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";
import { luaPool } from "../list-cases/harness.js";

const EVALUATION = "org.hypercerts.context.evaluation";
const PUBLISHER = "did:plc:publisher";
const D1 = "did:plc:evaluator1";
const D2 = "did:plc:evaluator2";
const S1 = "at://did:plc:subject/org.hypercerts.claim.activity/one";
const S2 = "at://did:plc:subject/org.hypercerts.claim.activity/two";
const OVER_LIMIT = Array.from({ length: 1001 }, (_, n) => ({ did: `did:plc:many${n}` }));

// Oldest first. `overLimit` is the newest, so it leads every descending scan.
const evaluations = {
  bothEvaluators: { evaluators: [{ did: D1 }, { did: D2 }], subject: { uri: S1, cid: "c" } },
  repeatedEvaluator: { evaluators: [{ did: D1 }, { did: D1 }], subject: { uri: S2, cid: "c" } },
  oneEvaluator: { evaluators: [{ did: D2 }], subject: { uri: S1, cid: "c" } },
  atLimit: { evaluators: OVER_LIMIT.slice(0, 1000), subject: { uri: S1, cid: "c" } },
  overLimit: { evaluators: [{ did: D1 }, ...OVER_LIMIT], subject: { uri: S1, cid: "c" } },
};
const db = await createDatabase();
const lua = luaPool(1);
after(async () => {
  lua.close();
  await db.close();
});
await seedRecords(
  db,
  Object.entries(evaluations).map(([key, body], index) =>
    recordRow(PUBLISHER, EVALUATION, key, { summary: key, ...body }, { at: stamp(index) }),
  ),
);

const source = handlerSource("listEvaluations");
async function list(params) {
  const [{ calls, outcome }] = await runHandler(
    db,
    source,
    [{ name: "listEvaluations", params }],
    undefined,
    lua.run,
  );
  assert.ifError(outcome.error);
  return { calls, result: outcome.result };
}
const keysOf = ({ evaluations: views }) => views.map(({ uri }) => uri.split("/").at(-1));

test("an evaluation matching several evaluator and subject values is counted once (135-13)", async () => {
  const { result } = await list({
    evaluators: [D1, D2, D1],
    subjects: [S1, S2, S1],
    includeTotal: true,
    limit: 100,
  });
  assert.deepEqual(keysOf(result), ["oneEvaluator", "repeatedEvaluator", "bothEvaluators"]);
  assert.equal(result.totalCount, 3);
});

test("an evaluation over the evaluator limit is in neither page nor total, and the walk continues past it (135-14)", async () => {
  const expected = ["atLimit", "oneEvaluator", "repeatedEvaluator", "bothEvaluators"];
  const { result: all } = await list({ includeTotal: true, limit: 100 });
  assert.deepEqual(keysOf(all), expected);
  assert.equal(all.totalCount, expected.length);

  // limit=1: the first batch scans only the over-limit row, so the page comes
  // from a second batch; the total is counted once, in the first.
  const { calls, result: first } = await list({ includeTotal: true, limit: 1 });
  assert.deepEqual(keysOf(first), ["atLimit"]);
  assert.equal(first.totalCount, expected.length);
  assert.ok(first.cursor, "unscanned rows remain, so a cursor is emitted");
  assert.equal(calls.filter(({ sql }) => /\bcount\s*\(/i.test(sql)).length, 1);

  const pages = await walk(async (params) => (await list(params)).result, {
    includeTotal: true,
    limit: 1,
  });
  for (const page of pages) assert.equal(page.totalCount, expected.length);
  assert.deepEqual(pages.flatMap(keysOf), expected);
});
