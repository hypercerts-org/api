import assert from "node:assert/strict";
import test from "node:test";
import { seedRows } from "../../http/fixtures/vocab-tags.fixture.js";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { maximalCursorCase } from "./fixtures.js";
import { listCursorEndpoints, runCases } from "./harness.js";

// Lists using the shared decoder have an 8192-character cursor cap. This proves
// the cap cannot reject a cursor the API itself issued: it builds the largest page
// cursor each endpoint can emit (longest DID and record key the handlers accept),
// checks it against the cap with the longest possible collection NSID instead of the
// endpoint's real one, and replays it as the next request.
const CURSOR_CAP = 8192;
const MAX_NSID_LENGTH = 317;

test("the largest cursor each bounded list issues is below the decode cap and is accepted on replay", async () => {
  const endpoints = await listCursorEndpoints();
  let checked = 0;
  for (const endpoint of endpoints) {
    const big = maximalCursorCase(endpoint);
    if (!big) continue;
    const [issued] = runCases(endpoint.source, [big]);
    const cursor = issued.outcome.result?.cursor;
    assert.equal(
      typeof cursor,
      "string",
      `${endpoint.id}: no cursor issued (${JSON.stringify(issued.outcome).slice(0, 200)})`,
    );
    // The NSID appears once in the URI, so each extra character adds two hex
    // characters. An account cursor carries a DID and no NSID.
    const nsid = big.collection ? 2 * (MAX_NSID_LENGTH - big.collection.length) : 0;
    const worstCase = cursor.length + nsid;
    assert.ok(
      worstCase < CURSOR_CAP,
      `${endpoint.id}: worst-case cursor is ${worstCase} characters, cap is ${CURSOR_CAP}`,
    );

    const [replay] = runCases(endpoint.source, [
      { name: "replay", params: { ...big.params, cursor } },
    ]);
    // A later failure (e.g. a count query the fake db cannot answer) is fine; a cursor rejection is not.
    assert.doesNotMatch(
      replay.outcome.error ?? "",
      /^InvalidRequest/,
      `${endpoint.id}: own cursor rejected on replay: ${replay.outcome.error}`,
    );
    checked += 1;
  }
  assert.ok(checked >= 30, `only ${checked} endpoints checked`);
});

test("listVocabTags can replay a cursor longer than the shared cap with 100 publishers", async (t) => {
  const { source, properties } = (await listCursorEndpoints()).find(
    (endpoint) => endpoint.id === "org.hypercerts.vocab.listVocabTags",
  );
  const db = await createDatabase();
  t.after(() => db.close());
  await seedRecords(db, seedRows);
  const authors = [
    "did:web:vocab-author-a.example",
    ...Array.from({ length: 99 }, (_, i) => `did:web:research-project-${i}.example.com`),
  ];
  const filters = { authors, limit: 1, includeTotal: true };
  const page = async (params) => {
    const [{ outcome }] = await runHandler(db, source, [{ name: "listVocabTags", params }]);
    assert.ifError(outcome.error);
    return outcome.result;
  };
  const first = await page(filters);
  assert.ok(first.cursor.length > CURSOR_CAP);
  assert.equal(properties.cursor.maxLength, undefined);
  const second = await page({ ...filters, cursor: first.cursor });
  assert.deepEqual([first.totalCount, second.totalCount], [2, 2]);
  assert.deepEqual(
    [first, second].flatMap((p) => p.vocabTags.map((tag) => tag.record.name)),
    ["Freshwater", "Forest cover"],
  );
  assert.equal(second.cursor, undefined);
});
