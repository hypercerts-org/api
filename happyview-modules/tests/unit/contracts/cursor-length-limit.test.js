// Every cursor endpoint that uses the shared decoder declares
// `cursor.maxLength: 8192` and rejects longer tokens. listVocabTags and
// listRecentFollows keep their own cursor formats, which can legitimately exceed
// 8192 characters, so they declare no limit and do not reject a token for its
// length. list-cases/cursor-size.test.js proves the API never issues a cursor the
// cap rejects (141-4) and that listVocabTags replays its own long cursor.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#141.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { casesFor } from "../list-cases/fixtures.js";
import { listCursorEndpoints, runCases } from "../list-cases/harness.js";

const CURSOR_CAP = 8192;
const UNCAPPED = new Set([
  "app.certified.graph.listRecentFollows",
  "org.hypercerts.vocab.listVocabTags",
]);

const endpoints = await listCursorEndpoints();
const openapi = JSON.parse(
  readFileSync(new URL("../../../../docs/openapi.json", import.meta.url), "utf8"),
);

/**
 * The list-case fixture's valid cursor (`plain`) and the same cursor padded with
 * trailing JSON whitespace to exactly 8192 (`atCap`) and 8194 (`aboveCap`) hex characters.
 */
function runCursorLengths(endpoint) {
  const cases = casesFor(endpoint);
  const direction = endpoint.properties.sortDirection ? "desc" : "default";
  const named = (name) => {
    const found = cases.find((item) => item.name === name);
    assert.ok(found, `${endpoint.id}: no ${name} case`);
    return found;
  };
  const [plain, atCap, aboveCap] = runCases(endpoint.source, [
    named(`cursor:valid:${direction}`),
    named("cursor:length-at-cap"),
    named("cursor:length-above-cap"),
  ]);
  return { plain, atCap, aboveCap };
}

const isRejection = (outcome) => /^InvalidRequest:/.test(outcome.error ?? "");

test("every paged query declares a string cursor, capped at 8192 unless it has its own format (141-1)", () => {
  assert.equal(endpoints.length, 36);
  for (const { id, properties } of endpoints) {
    const { description, ...schema } = properties.cursor;
    assert.equal(typeof description, "string", `${id}: cursor description`);
    const expected = UNCAPPED.has(id)
      ? { type: "string" }
      : { type: "string", maxLength: CURSOR_CAP };
    assert.deepEqual(schema, expected, `${id}: cursor schema`);
  }
  const found = endpoints.filter(({ id }) => UNCAPPED.has(id)).map(({ id }) => id);
  assert.deepEqual(found.sort(), [...UNCAPPED].sort(), "both uncapped endpoints exist");
});

test("the OpenAPI document declares the same cursor limit as each Lexicon (141-1)", () => {
  for (const { id, properties } of endpoints) {
    const operation = openapi.paths[`/xrpc/${id}`]?.get;
    assert.ok(operation, `${id}: missing from docs/openapi.json`);
    const cursor = operation.parameters.find((parameter) => parameter.name === "cursor");
    assert.equal(cursor?.schema?.type, "string", `${id}: OpenAPI cursor type`);
    assert.equal(cursor.schema.maxLength, properties.cursor.maxLength, `${id}: OpenAPI maxLength`);
  }
});

test("a valid cursor of exactly 8192 characters is accepted on every cursor endpoint (141-2)", () => {
  for (const endpoint of endpoints) {
    const { plain, atCap } = runCursorLengths(endpoint);
    assert.ok(!isRejection(plain.outcome), `${endpoint.id}: fixture cursor rejected`);
    assert.deepEqual(atCap.outcome, plain.outcome, `${endpoint.id}: 8192-character cursor`);
    assert.deepEqual(atCap.calls, plain.calls, `${endpoint.id}: 8192-character cursor queries`);
  }
});

test("a cursor over 8192 characters is rejected exactly where the Lexicon declares the cap (141-3)", () => {
  let capped = 0;
  for (const endpoint of endpoints) {
    const { plain, aboveCap } = runCursorLengths(endpoint);
    if (endpoint.properties.cursor.maxLength === CURSOR_CAP) {
      capped += 1;
      assert.equal(
        aboveCap.outcome.error,
        "InvalidRequest: cursor is malformed",
        `${endpoint.id}: an 8194-character cursor must be rejected`,
      );
      assert.equal(
        Object.keys(aboveCap.calls).length,
        0,
        `${endpoint.id}: rejected before querying`,
      );
    } else {
      // No declared limit: the long token decodes to the same page as the short one.
      assert.deepEqual(aboveCap.outcome, plain.outcome, `${endpoint.id}: 8194 accepted`);
      assert.deepEqual(aboveCap.calls, plain.calls, `${endpoint.id}: 8194 queries`);
    }
  }
  assert.equal(capped, 34);
});
