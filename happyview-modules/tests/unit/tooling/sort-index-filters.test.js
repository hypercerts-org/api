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
const indexMigration = readFileSync(
  new URL(
    "../../../../packages/record-validator/migrations/013_record_sort_index.sql",
    import.meta.url,
  ),
  "utf8",
);

function runLua(body) {
  const run = spawnSync("lua5.4", ["-"], { input: `${source}\n${body}`, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

function classify(conditions) {
  const out = runLua(`local results = {}
for _, condition in ipairs(${JSON.stringify(conditions).replace(/^\[/, "{").replace(/\]$/, "}")}) do
  results[#results + 1] = sort_index_filter(condition) and "1" or "0"
end
io.write(table.concat(results))`);
  return [...out].map((flag) => flag === "1");
}

function classifyAll(whereLists) {
  const luaLists = whereLists
    .map((list) => JSON.stringify(list).replace(/^\[/, "{").replace(/\]$/, "}"))
    .join(", ");
  const out = runLua(`local results = {}
for _, where in ipairs({${luaLists}}) do
  results[#results + 1] = sort_index_filters(where) and "1" or "0"
end
io.write(table.concat(results))`);
  return [...out].map((flag) => flag === "1");
}

test("SORT_INDEX_COLLECTIONS matches migration 013's partial index predicate exactly", () => {
  const migrationCollections = [...indexMigration.matchAll(/'([a-z]+\.[a-zA-Z.]+)'/g)]
    .map((match) => match[1])
    .toSorted();
  const luaCollections = runLua(`local names = {}
for name in pairs(SORT_INDEX_COLLECTIONS) do names[#names + 1] = name end
table.sort(names)
io.write(table.concat(names, "\\n"))`)
    .split("\n")
    .filter(Boolean);
  assert.equal(migrationCollections.length, 20);
  assert.deepEqual(luaCollections, migrationCollections);
});

test("indexed collection and rkey filters, with or without an alias, may walk the sort index", () => {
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
  assert.deepEqual(
    classifyAll([
      ["collection = 'app.certified.actor.profile'", "rkey = 'self'"],
      ["award.collection = 'app.certified.badge.award'"],
      ["collection = 'org.hypercerts.claim.activity'", "FALSE"],
    ]),
    [true, true, true],
  );
});

test("unindexed collections and missing collection filters keep the parsed path", () => {
  assert.deepEqual(
    classify([
      "collection = 'app.bsky.feed.post'",
      "item.collection = 'org.hypercerts.unindexed.record'",
    ]),
    [false, false],
  );
  assert.deepEqual(
    classifyAll([
      [],
      ["rkey = 'self'"],
      ["FALSE"],
      ["collection = 'app.bsky.feed.post'"],
      ["item.collection = 'org.hypercerts.unindexed.record'", "rkey = 'self'"],
    ]),
    [false, false, false, false, false],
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
