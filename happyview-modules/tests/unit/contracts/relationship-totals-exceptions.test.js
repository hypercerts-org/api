// listRecentFollows and listCollectionItems are the documented exceptions to the
// relationship-list total convention (TECH-1061). They have no includeTotal
// parameter, reject it as an unknown query parameter before any query, and their
// Lexicons say why.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#153.
import assert from "node:assert/strict";
import test from "node:test";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { runCases } from "../list-cases/harness.js";

const COLLECTION = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/org.hypercerts.collection/project";

const exceptions = [
  { id: "app.certified.graph.listRecentFollows", handler: "listRecentFollows", base: {} },
  {
    id: "org.hypercerts.collection.listCollectionItems",
    handler: "listCollectionItems",
    base: { collection: COLLECTION },
  },
];

// HappyView passes an undeclared parameter through as the string it received.
const flagValues = ["true", "false"];

for (const { id, handler, base } of exceptions) {
  test(`${handler} rejects includeTotal as an unknown parameter before querying (153-15)`, () => {
    const results = runCases(handlerSource(handler), [
      { name: "control", params: base },
      ...flagValues.map((value) => ({ name: value, params: { ...base, includeTotal: value } })),
    ]);
    const [control, ...flagged] = results;
    // Without the flag the same request reaches the database, so the rejection
    // below is caused by includeTotal alone.
    assert.ok(Object.keys(control.calls).length > 0, `${handler}: control request should query`);
    for (const { name, calls, outcome } of flagged) {
      assert.match(
        outcome.error ?? "",
        /^InvalidRequest: unknown query parameter/,
        `${handler}: includeTotal=${name}`,
      );
      assert.equal(Object.keys(calls).length, 0, `${handler}: includeTotal=${name} must not query`);
    }
  });

  test(`${handler} Lexicon has no includeTotal or totalCount and explains the exception (153-15)`, () => {
    const { main, output } = queryLexicon(id).defs;
    assert.equal(Object.hasOwn(main.parameters.properties, "includeTotal"), false);
    assert.equal(Object.hasOwn(output.properties, "totalCount"), false);
    assert.match(main.description, /includeTotal/);
  });
}
