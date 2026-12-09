import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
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

/** The expression filters through hc_validation.invalid_records and is aliased `alias`. */
const assertFiltered = (sql, alias, message) => {
  assert.match(sql, /hc_validation\.invalid_records/, message);
  assert.ok(sql.endsWith(` AS ${alias}`), message ?? `${sql} must end with AS ${alias}`);
};

test("filtering is on by default, with no env table or no setting", () => {
  for (const env of ["nil", "{}", "'not a table'", "{ HYPERCERTS_HIDE_INVALID_RECORDS = nil }"]) {
    assertFiltered(visibleRecords(env), "happyview_records");
    assertFiltered(visibleRecords(env, '"award"'), "award");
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
    assertFiltered(visibleRecords(env), "happyview_records", `value ${JSON.stringify(value)}`);
  }
  assertFiltered(
    visibleRecords("{ HYPERCERTS_HIDE_INVALID_RECORDS = false }"),
    "happyview_records",
    "a non-string value does not switch filtering off",
  );
  assert.doesNotMatch(
    visibleRecords('{ HYPERCERTS_HIDE_INVALID_RECORDS = "false" }'),
    /hc_validation/,
  );
});

test("no Lua source reads happyview_records except through visible_records()", () => {
  const luaRoot = fileURLToPath(new URL("../../../lua/", import.meta.url));
  const offenders = [];
  for (const directory of ["src", "shared"]) {
    for (const file of readdirSync(`${luaRoot}${directory}`)) {
      if (file === "recordVisibility.lua") continue;
      const source = readFileSync(`${luaRoot}${directory}/${file}`, "utf8");
      if (/(FROM|JOIN)\s+happyview_records\b/i.test(source)) offenders.push(`${directory}/${file}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "read happyview_records through visible_records() so invalid records stay hidden",
  );
});
