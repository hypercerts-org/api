import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const helper = readFileSync(
  fileURLToPath(new URL("../../../lua/shared/recordVisibility.lua", import.meta.url)),
  "utf8",
);

/** Calls visible_records(...) with the given HappyView `env` global (a Lua expression). */
function visibleRecords(envExpression, args = "") {
  const program = `env = ${envExpression}\n${helper}\nio.write(visible_records(${args}))`;
  return execFileSync("lua5.4", ["-"], { input: program, encoding: "utf8" });
}

const FILTER = (alias) =>
  `(SELECT r.* FROM happyview_records AS r WHERE NOT EXISTS (SELECT 1 FROM hc_validation.invalid_records AS i WHERE i.uri = r.uri AND i.cid = r.cid AND i.collection = r.collection)) AS ${alias}`;

test("filtering is on by default, with no env table or no setting", () => {
  for (const env of ["nil", "{}", "'not a table'", "{ HYPERCERTS_HIDE_INVALID_RECORDS = nil }"]) {
    assert.equal(visibleRecords(env), FILTER("happyview_records"));
    assert.equal(visibleRecords(env, '"award"'), FILTER("award"));
  }
});

test("only the value false, ignoring case and surrounding space, turns filtering off", () => {
  for (const value of ["false", "FALSE", "False", "  false\\n"]) {
    const env = `{ HYPERCERTS_HIDE_INVALID_RECORDS = "${value}" }`;
    assert.equal(visibleRecords(env), "happyview_records");
    assert.equal(visibleRecords(env, '"award"'), "happyview_records AS award");
    assert.equal(visibleRecords(env, '"reaction", " "'), "happyview_records reaction");
  }
  for (const value of ["true", "0", "no", "off", "", "falsey", "fal se"]) {
    const env = `{ HYPERCERTS_HIDE_INVALID_RECORDS = "${value}" }`;
    assert.equal(
      visibleRecords(env),
      FILTER("happyview_records"),
      `value ${JSON.stringify(value)}`,
    );
  }
  assert.equal(
    visibleRecords("{ HYPERCERTS_HIDE_INVALID_RECORDS = false }"),
    FILTER("happyview_records"),
    "a non-string value does not switch filtering off",
  );
});
