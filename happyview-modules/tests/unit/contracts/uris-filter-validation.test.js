// The `uris` declaration on the 13 lists and searchBadgeDefinitions that gained
// it (TECH-962), and the bounded AT-URI check on the four lists that had it.
// The shared parser's messages and limits on all 21 endpoints are in
// uris-filter-shared-parser.test.js.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#136.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { baseParams } from "../list-cases/fixtures.js";
import { runCases } from "../list-cases/harness.js";
import { ADDED, endpointsFor, OLDER } from "./uris-filter-dataset.js";

const added = endpointsFor(ADDED);
const older = endpointsFor(OLDER);
const DID = "did:plc:abcdefghijklmnopqrstuvwx";

const recordUri = (endpoint, rkey = "3kabcdefghijk", did = DID) =>
  `at://${did}/${OLDER[endpoint.id]}/${rkey}`;

function run(endpoint, cases) {
  return runCases(
    endpoint.source,
    cases.map(({ name, uris }) => ({ name, params: { ...baseParams(endpoint), uris } })),
  );
}

test("all 14 Lexicons declare an optional uris array of at most 100 AT-URIs, repeated in OpenAPI (136-2)", () => {
  const openapi = JSON.parse(
    readFileSync(new URL("../../../../docs/openapi.json", import.meta.url), "utf8"),
  );
  assert.equal(added.length, 14);
  for (const endpoint of added) {
    const { uris } = endpoint.properties;
    assert.equal(uris?.type, "array", endpoint.id);
    assert.equal(uris.maxLength, 100, endpoint.id);
    assert.deepEqual(uris.items, { type: "string", format: "at-uri" }, endpoint.id);
    assert.ok(!endpoint.required.includes("uris"), endpoint.id);
    const parameter = openapi.paths[`/xrpc/${endpoint.id}`].get.parameters.find(
      ({ name }) => name === "uris",
    );
    assert.equal(parameter?.required, false, endpoint.id);
    assert.equal(parameter.style, "form", endpoint.id);
    assert.equal(parameter.explode, true, endpoint.id);
    assert.equal(parameter.schema.maxItems, 100, endpoint.id);
    assert.equal(parameter.schema.items.format, "at-uri", endpoint.id);
  }
});

test("the four older uris lists reject an over-long but well-formed URI like the new ones (136-22)", () => {
  for (const endpoint of older) {
    const good = recordUri(endpoint);
    const expected = `InvalidRequest: each uris value must be a full ${OLDER[endpoint.id]} AT-URI with a DID authority`;
    const [longKey, longDid, keyAtLimit] = run(endpoint, [
      {
        name: "record key over 512 characters",
        uris: [good, recordUri(endpoint, "k".repeat(513))],
      },
      {
        name: "DID over 2048 characters",
        uris: [good, recordUri(endpoint, "r", `did:web:${"a".repeat(2041)}`)],
      },
      { name: "record key of 512 characters", uris: [recordUri(endpoint, "k".repeat(512))] },
    ]);
    for (const { name, calls, outcome } of [longKey, longDid]) {
      assert.equal(outcome.error, expected, `${endpoint.id}: ${name}`);
      assert.equal(Object.keys(calls).length, 0, `${endpoint.id}: ${name} queried the database`);
    }
    assert.equal(keyAtLimit.outcome.error, undefined, `${endpoint.id}: ${keyAtLimit.name}`);
  }
});
