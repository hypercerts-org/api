import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { runQuiet } from "../../tooling/task-compose.js";
import { hexCursor, runCases } from "../unit/list-golden/harness.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { explain: { type: "boolean" } },
});
assert.ok(positionals.length <= 1, "Usage: pnpm bench:sql [base-ref] [--explain]");
const base = runQuiet("git", [
  "rev-parse",
  "--verify",
  "--end-of-options",
  `${positionals[0] ?? "HEAD"}^{commit}`,
]);
const db = new PGlite({ extensions: { pg_trgm } });

// Capture the primary SQL and bind values from the actual generated handler.
// No page rows: the fake db supplies only the count sentinel when needed.
function queries(source, cases) {
  return runCases(source, cases).map(({ name, calls, outcome }) => {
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
  const baseline = cases.map(({ name, params, baseParams }) => ({
    name,
    params: baseParams ?? params,
  }));
  const before = queries(runQuiet("git", ["show", `${base}:${file}`]), baseline);
  const after = queries(readFileSync(file, "utf8"), cases);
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

// Measure the extra cost over the same page, including on refs predating includeTotal.
function countedPage(name, baseParams, expected) {
  return {
    name,
    baseParams,
    params: { ...baseParams, includeTotal: true },
    rows: [{ total_count: 0 }],
    check(after, before) {
      assert.equal(String(after[0].total_count), String(expected));
      if (!before.length) {
        assert.equal(after.length, 1);
        assert.equal(after[0].uri, null);
      } else {
        assert.deepEqual(
          after.map(({ total_count, ...row }) => row),
          before,
        );
      }
    },
  };
}

async function compareFollowing() {
  await db.exec(readFileSync(new URL("./following.sql", import.meta.url), "utf8"));
  const actor = "did:web:follower.invalid";
  const follow = (key) => `at://${actor}/app.certified.graph.entityFollow/${key}`;
  const first = { actor, limit: 1 };
  const cursor = hexCursor({
    v: 1,
    d: "desc",
    t: "2025-01-01T00:00:00.000000Z",
    u: follow("r0500"),
  });
  // The base has no type filter. Compare its unfiltered page cost and check
  // the new ordered rows (including the two scan lookaheads) independently.
  const filtered = (name, baseParams, kind, expected, keys) => ({
    name,
    baseParams,
    params: { ...baseParams, collectionTypes: [kind], includeTotal: expected !== undefined },
    rows: expected === undefined ? [] : [{ total_count: 0 }],
    check(after) {
      if (expected !== undefined) assert.equal(Number(after[0].total_count), expected);
      else assert.ok(!("total_count" in after[0]));
      assert.deepEqual(
        after.map(({ uri }) => uri),
        keys.length ? keys.map(follow) : [null],
      );
    },
  });
  const projects = ["r0797", "r0796", "r0794"];
  await compare("listEntityFollowing", [
    { name: "page", params: first },
    countedPage("total", first, 999),
    filtered("projects", first, "project", undefined, projects),
    filtered("projects + total", first, "project", 638, projects),
    filtered("later projects", { ...first, cursor }, "project", 638, ["r0499", "r0498", "r0497"]),
    filtered("rare", first, "program", 1, ["r0799"]),
    filtered("miss", first, "absent", 0, []),
  ]);
}

const actorPage = { name: "page", params: { limit: 1 } };
const pastProfiles = hexCursor({
  v: 1,
  d: "desc",
  t: "1900-01-01T00:00:00.000000Z",
  u: "at://did:web:actor500.invalid/app.certified.actor.profile/self",
});
const orgFilters = { visibility: "public", organizationTypes: ["association", "cooperative"] };
const orgCursor = hexCursor({
  v: 1,
  d: "desc",
  t: "2025-01-01T00:00:00.000000Z",
  u: "at://did:web:actor500.invalid/app.certified.actor.organization/self",
});

const publisher = "did:web:actor20.invalid";
const subject = `at://${publisher}/org.hypercerts.claim.activity/selected`;
const recordFilters = {
  listBadgeDefinitions: { badgeTypes: ["selected"] },
  listBadgeResponses: { badgeAward: `at://${publisher}/app.certified.badge.award/selected` },
  listLocations: { locationTypes: ["point"] },
  listAttachments: { subjects: [subject], contentTypes: ["comment"] },
  listAcknowledgements: { subjects: [subject] },
  listMeasurements: { subjects: [subject] },
  listEvaluations: { evaluators: [publisher], subjects: [subject] },
  listFeatures: { types: ["selected"], hasOrganizationRecord: true },
  listEvmLinks: { actors: [publisher], addresses: [`0x${"a".repeat(40)}`] },
  listContributions: { authors: [publisher] },
  listContributorInformation: { authors: [publisher] },
  listRights: { authors: [publisher] },
  listVocabTags: { authors: [publisher] },
  listWorkscopeTags: { authors: [publisher] },
};

try {
  await db.exec(readFileSync(new URL("./search.sql", import.meta.url), "utf8"));
  // The validator's migrate runs this outside a transaction, one statement at a time.
  const trigrams = new URL(
    "../../../packages/record-validator/migrations/003_search_trigrams.sql",
    import.meta.url,
  );
  for (const statement of readFileSync(trigrams, "utf8").split(/;[ \t]*$/m)) {
    if (statement.trim()) await db.exec(statement); // NOSONAR: statements run in order
  }
  process.stdout.write(`PGlite SQL medians, 10 samples: ${base.slice(0, 8)} → working tree\n`);
  await compare("searchActivities", searches);
  await compare("searchCollections", searches);
  await compareFollowing();
  await db.exec(readFileSync(new URL("./actors.sql", import.meta.url), "utf8"));
  await compare("listProfiles", [
    actorPage,
    countedPage("total", actorPage.params, 1999),
    countedPage("past end", { cursor: pastProfiles, limit: 1 }, 1999),
  ]);
  await compare("listOrganizations", [
    actorPage,
    countedPage("total", actorPage.params, 999),
    countedPage("filtered later page", { ...orgFilters, cursor: orgCursor, limit: 5 }, 49),
    countedPage("no matches", { visibility: "absent", limit: 1 }, 0),
  ]);
  await db.exec(readFileSync(new URL("./records.sql", import.meta.url), "utf8"));
  for (const [endpoint, filters] of Object.entries(recordFilters)) {
    // One oversized evaluation is omitted by the view, independently of validation.
    const total = endpoint === "listEvaluations" ? 498 : 499;
    await compare(endpoint, [
      actorPage,
      countedPage("total", actorPage.params, total),
      countedPage("filtered", { ...filters, limit: 5, sortDirection: "asc" }, 49),
    ]);
  }
} finally {
  await db.close();
}
