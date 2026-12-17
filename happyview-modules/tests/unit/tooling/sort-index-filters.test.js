// sort_index_filters (lua/shared/sortIndexFilters.lua) lets a page walk the
// sort index only when every filter is on a column PostgreSQL has statistics
// for. Anything else must keep the parsed path (see query-paths.md,
// "Chronological pages").
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  new URL("../../../lua/shared/sortIndexFilters.lua", import.meta.url),
  "utf8",
);

function classify(conditions) {
  const program = `${source}
local results = {}
for _, condition in ipairs(${JSON.stringify(conditions).replace(/^\[/, "{").replace(/\]$/, "}")}) do
  results[#results + 1] = sort_index_filter(condition) and "1" or "0"
end
io.write(table.concat(results))`;
  const run = spawnSync("lua5.4", ["-"], { input: program, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return [...run.stdout].map((flag) => flag === "1");
}

test("collection and rkey filters, with or without an alias, may walk the sort index", () => {
  const conditions = [
    "collection = 'app.certified.actor.profile'",
    "award.collection = 'app.certified.badge.award'",
    "rkey = 'self'",
    "FALSE",
  ];
  assert.deepEqual(
    classify(conditions),
    conditions.map(() => true),
  );
});

test("URI lists, author DIDs, JSON fields, EXISTS, OR groups, other columns and nested names keep the parsed path", () => {
  const conditions = [
    "attachment.uri IN ($4, $5)",
    "uri IN ($1)",
    "receipt.did IN ($1)",
    "award.did IN ($1,$2,$3)",
    "award.record::jsonb->'badge'->>'uri' IN ($1)",
    "attachment.record::jsonb->'subjects' @> ANY (ARRAY(SELECT 1))",
    "NOT EXISTS (SELECT 1 FROM happyview_records AS organization WHERE organization.did = happyview_records.did)",
    "(activity.did IN ($1) OR EXISTS (SELECT 1))",
    "parent_collection = 'app.certified.actor.profile'",
    "a.b.uri IN ($1)",
    "did = $1",
    "uri IN (SELECT uri FROM x)",
  ];
  assert.deepEqual(
    classify(conditions),
    conditions.map(() => false),
  );
});
