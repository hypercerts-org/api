// listEntityFollowing's collectionTypes (TECH-962) takes 1 to 100 repeated
// values of 1 to 64 UTF-8 bytes each. Anything else is an InvalidRequest raised
// before any query. Run on the list-case harness.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#135.
import assert from "node:assert/strict";
import test from "node:test";
import { handlerSource } from "../helpers/endpoints.js";
import { LuaTable, runCases } from "../list-cases/harness.js";

const source = handlerSource("listEntityFollowing");
const ACTOR = "did:plc:abcdefghijklmnopqrstuvwx";

const run = (collectionTypes) =>
  runCases(source, [{ name: "collectionTypes", params: { actor: ACTOR, collectionTypes } }])[0];

for (const [label, collectionTypes] of [
  ["101 values", Array(101).fill("project")],
  ["a 65-byte value", ["project", "a".repeat(65)]],
  ["a value of 33 two-byte characters (66 bytes)", ["é".repeat(33)]],
  ["an empty string", ""],
  ["an empty string among values", ["project", ""]],
  ["a non-string value", ["project", 7]],
  [
    "a keyed table",
    new LuaTable([
      [1, "project"],
      ["x", "program"],
    ]),
  ],
  ["a string-keyed table", new LuaTable([["x", "project"]])],
  [
    "a sparse table",
    new LuaTable([
      [1, "project"],
      [3, "program"],
    ]),
  ],
]) {
  test(`listEntityFollowing rejects collectionTypes with ${label} before querying (135-22)`, () => {
    const { calls, outcome } = run(collectionTypes);
    assert.match(outcome.error ?? "", /^InvalidRequest: /);
    assert.equal(Object.keys(calls).length, 0);
  });
}

test("listEntityFollowing accepts 100 collectionTypes values of up to 64 bytes (135-22)", () => {
  const values = Array.from({ length: 100 }, (_, n) => `${n}`.padEnd(64, "x"));
  const { calls, outcome } = run(values);
  assert.ifError(outcome.error);
  assert.ok(Object.keys(calls).length > 0);
});
