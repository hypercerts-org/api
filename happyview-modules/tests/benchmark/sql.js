import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { runQuiet } from "../../tooling/task-compose.js";
import { runCases } from "../unit/list-golden/harness.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { explain: { type: "boolean" }, trigrams: { type: "boolean" } },
});
assert.ok(positionals.length <= 1, "Usage: pnpm bench:sql [base-ref] [--explain] [--trigrams]");
const base = runQuiet("git", [
  "rev-parse",
  "--verify",
  "--end-of-options",
  `${positionals[0] ?? "HEAD"}^{commit}`,
]);
const db = new PGlite({ extensions: { pg_trgm } });

// Capture the primary SQL and bind values from the actual generated handler.
// The fake db returns no rows, so this intentionally excludes page hydration.
function queries(source, cases, scriptVariables) {
  return runCases(source, cases, scriptVariables).map(({ name, calls, outcome }) => {
    assert.ok(!outcome.error, `${name}: ${outcome.error}`);
    assert.equal(calls.length, 1, `${name}: expected one primary query`);
    return calls[0];
  });
}

async function medians(pair) {
  const times = [[], []];
  // Alternate execution order on the same warmed database.
  await Array.fromAsync({ length: 10 }, async (_, round) => {
    await Array.fromAsync(round % 2 ? [1, 0] : [0, 1], async (side) => {
      const { sql, binds } = pair[side];
      const start = performance.now();
      await db.query(sql, binds);
      times[side].push(performance.now() - start);
    });
  });
  return times.map((samples) => {
    const sorted = samples.toSorted((x, y) => x - y);
    return (sorted[4] + sorted[5]) / 2;
  });
}

async function compare(endpoint, cases) {
  const file = `happyview-modules/lua/endpoints/${endpoint}.lua`;
  const before = queries(runQuiet("git", ["show", `${base}:${file}`]), cases);
  const settings = values.trigrams ? { HYPERCERTS_SEARCH_TRIGRAMS: "true" } : undefined;
  const after = queries(readFileSync(file, "utf8"), cases, settings);
  await Array.fromAsync(cases, async ({ name, check = assert.deepEqual }, index) => {
    const pair = [before[index], after[index]];
    const execute = ({ sql, binds }) => db.query(sql, binds);
    const [left, right] = await Array.fromAsync(pair, execute);
    check(right.rows, left.rows);
    const [a, b] = await medians(pair);
    process.stdout.write(
      `${endpoint} ${name}: ${left.rows.length} → ${right.rows.length} rows, ${a.toFixed(2)} → ${b.toFixed(2)} ms (${((b / a - 1) * 100).toFixed(1)}%)\n`,
    );
    if (values.explain) {
      await Array.fromAsync(pair, async ({ sql, binds }, side) => {
        process.stdout.write(`${side ? "Working tree" : "Base"} plan:\n`);
        const { rows } = await db.query(`EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) ${sql}`, binds);
        process.stdout.write(`${rows.map((row) => row["QUERY PLAN"]).join("\n")}\n`);
      });
    }
  });
}

function checkInline(after, before) {
  // Allow the transition from no results to just the ten inline hits, never Leaflet.
  if (before.length) assert.deepEqual(after, before);
  const keys = after.map(({ uri }) => Number(uri.split("/").at(-1)));
  assert.deepEqual(
    keys.toSorted((a, b) => a - b),
    Array.from({ length: 10 }, (_, i) => (i + 1) * 200),
  );
}

const searches = [
  {
    name: "title",
    params: { search: "wetland" },
    check: (after, before) => {
      assert.equal(after.length, 10);
      assert.deepEqual(after, before);
    },
  },
  { name: "miss", params: { search: "absent" } },
  { name: "inline", params: { search: "kenya" }, check: checkInline },
  { name: "short", params: { search: "ke" }, check: checkInline },
  { name: "common", params: { search: "survey" } },
  {
    name: "literal",
    params: { search: String.raw`  rATe %_!\  ` },
    check: (after, before) => {
      assert.equal(after.length, 1);
      assert.deepEqual(after, before);
    },
  },
];

try {
  await db.exec(readFileSync(new URL("./search.sql", import.meta.url), "utf8"));
  if (values.trigrams) {
    await db.exec("CREATE EXTENSION pg_trgm");
    await db.exec(readFileSync(new URL("../../sql/search-trigrams.sql", import.meta.url), "utf8"));
    await db.exec("ANALYZE happyview_records");
    process.stdout.write("Trigram index installed; only the working tree uses indexed search.\n");
  }
  process.stdout.write(`PGlite SQL medians, 10 samples: ${base.slice(0, 8)} → working tree\n`);
  await compare("searchActivities", searches);
  await compare("searchCollections", searches);
} finally {
  await db.close();
}
