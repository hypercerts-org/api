import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { runQuiet } from "../../tooling/task-compose.js";
import { createDatabase, loadSql, migrationSources, runHandler } from "../pglite/happyview.js";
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
// The validator's migration files at the base ref, in apply order.
function baseMigrations() {
  const dir = "packages/record-validator/migrations/";
  const files = runQuiet("git", ["ls-tree", "--name-only", base, "--", dir])
    .split("\n")
    .filter(Boolean);
  return files.toSorted().map((file) => runQuiet("git", ["show", `${base}:${file}`]));
}

// HappyView's tables with the validator's indexes, as in production. Each side
// runs on its own migrations, so a new index is measured against its absence.
const migrations = [baseMigrations(), migrationSources()];
// git show output arrives trimmed.
const sameSchema = isDeepStrictEqual(
  migrations[0],
  migrations[1].map((source) => source.trim()),
);
const db = await createDatabase(migrations[1]);
const dbs = [sameSchema ? db : await createDatabase(migrations[0]), db];

// Loads seed files into each side's database.
async function load(file) {
  await Array.fromAsync(new Set(dbs), (each) => loadSql(each, file));
}

// Capture the primary SQL and bind values from the actual generated handler.
// No page rows: the fake db supplies only the count sentinel when needed.
function queries(source, cases) {
  return runCases(source, cases).map(({ name, calls, outcome }) => {
    assert.ok(!outcome.error, `${name}: ${outcome.error}`);
    assert.equal(calls.length, 1, `${name}: expected one primary query`);
    return calls[0];
  });
}

// Runs one side's statements on that side's database.
async function execute(statements, side) {
  const results = await Array.fromAsync(statements, ({ sql, binds }) =>
    dbs[side].query(sql, binds),
  );
  return results.flatMap(({ rows }) => rows);
}

async function medians(pair) {
  const times = [[], []];
  // Alternate execution order on the same warmed database.
  await Array.fromAsync({ length: 10 }, async (_, round) => {
    await Array.fromAsync(round % 2 ? [1, 0] : [0, 1], async (side) => {
      const start = performance.now();
      await execute(pair[side], side);
      times[side].push(performance.now() - start);
    });
  });
  return times.map((samples) => {
    const sorted = samples.toSorted((x, y) => x - y);
    return (sorted[4] + sorted[5]) / 2;
  });
}

async function measure(label, pair, check) {
  const [left, right] = await Array.fromAsync(pair, execute);
  check(right, left);
  const [a, b] = await medians(pair);
  process.stdout.write(
    `${label}: ${left.length} → ${right.length} rows, ${a.toFixed(2)} → ${b.toFixed(2)} ms (${((b / a - 1) * 100).toFixed(1)}%)\n`,
  );
  if (values.explain) {
    // A series of single-record lookups has one SQL shape; show the first.
    await Array.fromAsync(pair, async ([{ sql, binds }], side) => {
      process.stdout.write(`${side ? "Working tree" : "Base"} plan:\n`);
      const { rows } = await dbs[side].query(
        `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) ${sql}`,
        binds,
      );
      process.stdout.write(`${rows.map((row) => row["QUERY PLAN"]).join("\n")}\n`);
    });
  }
}

async function compare(endpoint, cases) {
  const file = `happyview-modules/lua/endpoints/${endpoint}.lua`;
  const baseline = cases.map(({ name, params, baseParams, baseRows }) => ({
    name,
    params: baseParams ?? params,
    rows: baseRows ?? ((baseParams ?? params).includeTotal ? [{ total_count: 0 }] : []),
  }));
  const before = queries(runQuiet("git", ["show", `${base}:${file}`]), baseline);
  const after = queries(readFileSync(file, "utf8"), cases);
  await Array.fromAsync(cases, async ({ name, check = assert.deepEqual }, index) => {
    return measure(`${endpoint} ${name}`, [[before[index]], [after[index]]], check);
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

// Searches count on request (CONTRIBUTING.md "Search endpoints"): a broad term
// and a term too short for the trigram indexes, in both sort modes, against
// the same page without a count on the base.
function countedSearches(broad, counts) {
  return [
    ["broad", broad, counts.broad],
    ["short", "ke", counts.short],
  ].flatMap(([name, search, expected]) => [
    countedPage(`${name} + total`, { search }, expected),
    countedPage(`${name} + total by relevance`, { search, sortBy: "relevance" }, expected),
  ]);
}

// Rows must match the base and number `count` (lookahead included).
const rowCount = (count) => (after, before) => {
  assert.equal(after.length, count);
  assert.deepEqual(after, before);
};

// Name searches over actors.sql and records.sql: a selective name, a
// description word, the same word as a two-letter term (no trigram), a word in
// almost every name, a miss, literal wildcards and a selective relevance page.
function nameSearches(common, counts) {
  return [
    { name: "selective", params: { search: "wetland" }, check: rowCount(counts.selective) },
    { name: "description", params: { search: "kenya" }, check: rowCount(counts.description) },
    { name: "short", params: { search: "ke" }, check: rowCount(counts.description) },
    { name: "common", params: { search: common }, check: rowCount(26) },
    { name: "miss", params: { search: "absent" }, check: rowCount(0) },
    { name: "literal", params: { search: String.raw`  rATe %_!\  ` }, check: rowCount(1) },
    {
      name: "relevance",
      params: { search: "wetland", sortBy: "relevance" },
      check: rowCount(counts.selective),
    },
  ];
}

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

// searchActors is new (TECH-908), so each case runs against what a client
// sends today for the same accounts: searchProfiles and searchOrganizations on
// the base, with the same parameters. The check counts the accounts (lookahead
// included) or the total; the base's rows differ, since it also matches
// profile descriptions and returns one row per record.
async function compareActorSearch(cases) {
  const endpoints = ["searchProfiles", "searchOrganizations"];
  // The fake db's count sentinel, for counted queries only.
  const rows = (params) => (params.includeTotal ? [{ total_count: 0 }] : []);
  const sources = endpoints.map((endpoint) =>
    runQuiet("git", ["show", `${base}:happyview-modules/lua/endpoints/${endpoint}.lua`]),
  );
  const source = readFileSync("happyview-modules/lua/endpoints/searchActors.lua", "utf8");
  await Array.fromAsync(cases, async ({ name, params, expected }) => {
    const before = sources.map((each) => queries(each, [{ name, params, rows: rows(params) }])[0]);
    const [after] = queries(source, [{ name, params, rows: rows(params) }]);
    await measure(`searchActors ${name}`, [before, [after]], (found) => {
      if (params.includeTotal) assert.equal(String(found[0].total_count), String(expected));
      else assert.equal(found.length, expected);
      assert.equal(new Set(found.map(({ uri }) => uri)).size, found.length);
    });
  });
}

// Account getters by DID (TECH-1063): every query the handler makes, each side
// answered by its own database, for an indexed account and a miss. A handle
// resolves to the same DID before these queries, so they cover it too.
async function compareAccountGetters(endpoint) {
  const file = `happyview-modules/lua/endpoints/${endpoint}.lua`;
  const sources = [runQuiet("git", ["show", `${base}:${file}`]), readFileSync(file, "utf8")];
  for (const [name, actor] of [
    ["indexed", "did:web:actor20.invalid"],
    ["miss", "did:web:absent.invalid"],
  ]) {
    const pair = await Array.fromAsync(sources, async (source, side) => {
      const [{ calls }] = await runHandler(dbs[side], source, [{ name, params: { actor } }]);
      return calls;
    });
    await measure(`${endpoint} ${name}`, pair, assert.deepEqual);
  }
}

async function compareFollowing() {
  await load(new URL("./following.sql", import.meta.url));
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
// The default page (25 rows), and with a total on both sides.
const defaultPages = [
  { name: "default", params: {} },
  { name: "default + total", params: { includeTotal: true }, rows: [{ total_count: 0 }] },
];

// A relationship list that always counts: both sides get the count sentinel.
function counted(name, params) {
  const rows = [{ total_count: 0 }];
  return { name, params, rows, baseRows: rows };
}

// The same counted page with includeTotal=true, which such a list accepts and ignores.
function countedFlag(name, params) {
  return { ...counted(name, { ...params, includeTotal: true }), baseParams: params };
}

// A cursor halfway through the fan's reactions, descending.
function actorCursor(endpoint) {
  const collection =
    endpoint === "getActorLikes" ? "app.certified.feed.like" : "app.certified.feed.repost";
  return hexCursor({
    v: 1,
    d: "desc",
    t: "2025-01-01T00:00:30.000000Z",
    u: `at://did:web:fan.invalid/${collection}/r1000`,
  });
}

async function compareRelationships() {
  await load(new URL("./relationships.sql", import.meta.url));
  const actor = "did:web:fan.invalid";
  const star = "did:web:star.invalid";
  const subject = `at://${star}/org.hypercerts.claim.activity/1`;
  await compare("listActorFollowing", [
    counted("default", { actor }),
    countedFlag("default + includeTotal", { actor }),
  ]);
  // Popular, single-follower and missing subjects.
  const account = "did:web:account5.invalid";
  const project = `at://${account}/org.hypercerts.claim.activity/1`;
  const missing = "did:web:missing.invalid";
  await compare("listActorFollowers", [
    counted("default", { actor: star }),
    counted("one", { actor: account }),
    counted("miss", { actor: missing }),
    countedFlag("default + includeTotal", { actor: star }),
  ]);
  await compare("listEntityFollowers", [
    counted("default", { entity: subject }),
    counted("one", { entity: project }),
    countedFlag("default + includeTotal", { entity: subject }),
  ]);
  const accounts = Array.from({ length: 25 }, (_, i) => `did:web:account${i + 1}.invalid`);
  await compare("getFollowerCounts", [
    { name: "popular", params: { subjects: [star, subject] } },
    { name: "25 accounts", params: { subjects: accounts } },
    { name: "miss", params: { subjects: missing } },
  ]);
  await compare("listRecentFollows", [{ name: "default", params: {} }]);
  // An actor's likes and reposts, with the opt-in total: 1,800 distinct
  // subjects for the fan, one for a single account and none for a miss.
  for (const endpoint of ["getActorLikes", "getActorReposts"]) {
    await compare(endpoint, [
      { name: "default", params: { actor } },
      countedPage("total", { actor }, 1800),
      countedPage("later total", { actor, cursor: actorCursor(endpoint) }, 1800),
      countedPage("one + total", { actor: account }, 1),
      countedPage("miss + total", { actor: missing }, 0),
    ]);
  }
  // Popular, single-reaction and missing subjects.
  const missingSubject = `at://${missing}/org.hypercerts.claim.activity/1`;
  for (const endpoint of ["getLikes", "getReposts"]) {
    await compare(endpoint, [
      counted("default", { subject }),
      counted("one", { subject: project }),
      counted("miss", { subject: missingSubject }),
      countedFlag("default + includeTotal", { subject }),
    ]);
  }
}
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
  listBadgeAwards: { authors: [publisher] },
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

// Compare the previous one-get-per-record workflow with one list call.
// The seed has a timestamp tie, so descending URI order is the list order.
async function compareUris(endpoint, collection) {
  const single =
    endpoint === "listRights" ? "getRights" : endpoint.replace(/^list/, "get").replace(/s$/, "");
  const source = runQuiet("git", ["show", `${base}:happyview-modules/lua/endpoints/${single}.lua`]);
  const list = readFileSync(`happyview-modules/lua/endpoints/${endpoint}.lua`, "utf8");
  const fixtureUri = (i) => {
    const did = i % 10 === 0 ? publisher : `did:web:author${i}.invalid`;
    return `at://${did}/${collection}/r${i}`;
  };
  const uris = Array.from({ length: 100 }, (_, i) => fixtureUri(i + 1));
  const misses = [fixtureUri(500), fixtureUri(501)];
  const cases = [1, 10, 50, 100].map((limit) => ({
    name: `uris=${limit}`,
    params: { limit, uris: uris.slice(0, limit) },
  }));
  cases.push({ name: "hidden + missing", params: { limit: 2, uris: misses } });
  const singles = runCases(
    source,
    [...uris, ...misses].map((uri) => ({
      name: uri,
      params: { uri },
    })),
  ).map(({ name, calls, outcome }) => {
    // An empty fake database should produce exactly one get lookup.
    assert.match(outcome.error, /^RecordNotFound:/);
    assert.equal(calls.length, 1);
    return [name, calls[0]];
  });
  const byUri = new Map(singles);
  const batches = queries(list, cases);
  await Array.fromAsync(cases, ({ name, params }, index) => {
    const before = params.uris.map((uri) => byUri.get(uri));
    return measure(`${endpoint} ${name}`, [before, [batches[index]]], (after, rows) => {
      assert.equal(rows.length, params.uris === misses ? 0 : params.limit);
      const ordered = rows.toSorted((a, b) => (a.uri < b.uri ? 1 : -1));
      assert.deepEqual(
        after.map(({ sort_timestamp, ...row }) => row),
        ordered,
      );
    });
  });
}

try {
  await load(new URL("./search.sql", import.meta.url));
  const schema = sameSchema ? "same migrations" : "each side's migrations";
  process.stdout.write(
    `PGlite SQL medians, 10 samples, ${schema}: ${base.slice(0, 8)} → working tree\n`,
  );
  await compare("searchActivities", [
    ...searches,
    ...countedSearches("survey", { broad: 2000, short: 10 }),
  ]);
  await compare("searchCollections", [
    ...searches,
    ...countedSearches("survey", { broad: 2000, short: 10 }),
  ]);
  await compare("searchActivities", [{ name: "blank", params: { search: "" } }]);
  await compare("listActivities", defaultPages);
  await compare("listCollections", defaultPages);
  await compareFollowing();
  await load(new URL("./actors.sql", import.meta.url));
  await compare("listProfiles", [
    ...defaultPages,
    actorPage,
    countedPage("total", actorPage.params, 11999),
    countedPage("past end", { cursor: pastProfiles, limit: 1 }, 11999),
  ]);
  await compare("listOrganizations", [
    ...defaultPages,
    actorPage,
    countedPage("total", actorPage.params, 999),
    countedPage("filtered later page", { ...orgFilters, cursor: orgCursor, limit: 5 }, 49),
    countedPage("no matches", { visibility: "absent", limit: 1 }, 0),
  ]);
  await compareAccountGetters("getProfile");
  await compareAccountGetters("getOrganization");
  // A word in every personal profile and in no organization's names.
  const personal = (count) => ({
    name: "personal",
    params: { search: "hiking" },
    check: rowCount(count),
  });
  await compare("searchProfiles", [
    { name: "blank", params: { search: "" } },
    ...nameSearches("profile", { selective: 10, description: 9 }),
    personal(26),
    ...countedSearches("profile", { broad: 1989, short: 9 }),
  ]);
  await compare("searchOrganizations", [
    { name: "blank", params: { search: "" } },
    // Ten legal names and five profiles; descriptions are on profiles.
    ...nameSearches("organization", { selective: 15, description: 4 }),
    personal(0),
    ...countedSearches("organization", { broad: 988, short: 4 }),
  ]);
  // Names in actors.sql: "Wetland" in 10 profile and 10 legal names, "Person"
  // in 10,000 personal profiles, "Gardener" in 3,333 and "Organization" in 988
  // legal names; "we" and "ga" are too short for the trigram indexes.
  const hundredActors = Array.from({ length: 100 }, (_, i) => `did:web:actor${i * 10 + 7}.invalid`);
  await compareActorSearch([
    { name: "blank", params: { search: "" }, expected: 26 },
    { name: "rare", params: { search: "wetland" }, expected: 20 },
    { name: "rare by relevance", params: { search: "wetland", sortBy: "relevance" }, expected: 20 },
    { name: "common", params: { search: "person" }, expected: 26 },
    { name: "common + total", params: { search: "person", includeTotal: true }, expected: 10000 },
    {
      name: "common + total by relevance",
      params: { search: "gardener", sortBy: "relevance", includeTotal: true },
      expected: 3333,
    },
    { name: "short rare", params: { search: "we" }, expected: 20 },
    { name: "short common + total", params: { search: "ga", includeTotal: true }, expected: 4321 },
    { name: "miss + total", params: { search: "absent", includeTotal: true }, expected: 0 },
    {
      name: "100 actors + total",
      params: { search: "wetland", actors: hundredActors, includeTotal: true },
      expected: 5,
    },
  ]);
  await load(new URL("./records.sql", import.meta.url));
  for (const [endpoint, filters] of Object.entries(recordFilters)) {
    // One oversized evaluation is omitted by the view, independently of validation.
    const total = endpoint === "listEvaluations" ? 498 : 499;
    await compare(endpoint, [
      ...defaultPages,
      actorPage,
      countedPage("total", actorPage.params, total),
      { name: "filtered page", params: { ...filters, limit: 5, sortDirection: "asc" } },
      countedPage("filtered", { ...filters, limit: 5, sortDirection: "asc" }, 49),
    ]);
  }
  const award = (i) => `at://${publisher}/app.certified.badge.award/r${i}`;
  const later = {
    authors: [publisher],
    limit: 5,
    includeTotal: true,
    responses: ["unanswered"],
    cursor: hexCursor({ v: 1, d: "desc", t: "2025-01-01T00:00:00.000000Z", u: award(300) }),
  };
  await compare("listBadgeAwards", [
    {
      name: "later with uris + total",
      baseParams: later,
      rows: [{ total_count: 0 }],
      check(after, before) {
        assert.equal(Number(after[0].total_count), 49);
        assert.deepEqual(after, before);
      },
      params: {
        ...later,
        uris: [...Array.from({ length: 50 }, (_, i) => award((i + 1) * 10)), award(10), award(600)],
      },
    },
    // A definition filter joins only the definition before the page.
    { name: "badgeTypes page", params: { badgeTypes: ["selected"], limit: 5 } },
    {
      name: "badgeTypes + total",
      params: { badgeTypes: ["selected"], limit: 5, includeTotal: true },
      rows: [{ total_count: 0 }],
    },
  ]);
  for (const [endpoint, collection] of Object.entries({
    listBadgeAwards: "app.certified.badge.award",
    listBadgeDefinitions: "app.certified.badge.definition",
    listBadgeResponses: "app.certified.badge.response",
    listEvmLinks: "app.certified.link.evm",
    listAcknowledgements: "org.hypercerts.context.acknowledgement",
    listMeasurements: "org.hypercerts.context.measurement",
    listEvaluations: "org.hypercerts.context.evaluation",
    listFeatures: "org.hypercerts.entity.feature",
    listContributions: "org.hypercerts.claim.contribution",
    listContributorInformation: "org.hypercerts.claim.contributorInformation",
    listRights: "org.hypercerts.claim.rights",
    listVocabTags: "org.hypercerts.vocab.tag",
    listWorkscopeTags: "org.hypercerts.workscope.tag",
  })) {
    await compareUris(endpoint, collection);
  }
  await compare("searchBadgeDefinitions", [
    { name: "blank", params: { search: "" } },
    ...nameSearches("badge", { selective: 5, description: 4 }),
    ...countedSearches("badge", { broad: 494, short: 4 }),
  ]);
  await compareRelationships();
  // 12,000 awards and receipts, as in the plan tests.
  await load(new URL("../pglite/awards-receipts.sql", import.meta.url));
  await compare("listReceipts", defaultPages);
  await compare("listBadgeAwards", defaultPages);
  // 12,000 evaluations and acknowledgements, as in the plan tests: a subject
  // with 2,000 records, one with a single record, 100 subjects and a miss.
  await load(new URL("../pglite/context-subjects.sql", import.meta.url));
  const contextSubject = (key) => `at://did:plc:${key}/org.hypercerts.claim.activity/1`;
  const hundredSubjects = Array.from({ length: 100 }, (_, i) => contextSubject(`s${2001 + i}`));
  // 12,000 attachments and measurements with the same kinds of subjects, in
  // subjects arrays of one or two entries.
  await load(new URL("../pglite/context-subject-arrays.sql", import.meta.url));
  for (const endpoint of [
    "listEvaluations",
    "listAcknowledgements",
    "listAttachments",
    "listMeasurements",
  ]) {
    await compare(endpoint, [
      { name: "popular subject", params: { subjects: [contextSubject("popular")] } },
      counted("popular subject + total", {
        subjects: [contextSubject("popular")],
        includeTotal: true,
      }),
      { name: "one subject", params: { subjects: [contextSubject("s100")] } },
      { name: "100 subjects", params: { subjects: hundredSubjects } },
      counted("100 subjects + total", { subjects: hundredSubjects, includeTotal: true }),
      counted("missing subject + total", {
        subjects: [contextSubject("missing")],
        includeTotal: true,
      }),
    ]);
  }
  // The same evaluations by evaluator DID: one with 2,000 evaluations, a
  // publisher with 40, one with a single evaluation, 100 evaluators and a miss.
  const contextEvaluator = (key) => `did:plc:${key}`;
  const hundredEvaluators = Array.from({ length: 100 }, (_, i) => contextEvaluator(`v${2001 + i}`));
  await compare("listEvaluations", [
    { name: "popular evaluator", params: { evaluators: [contextEvaluator("popular")] } },
    counted("popular evaluator + total", {
      evaluators: [contextEvaluator("popular")],
      includeTotal: true,
    }),
    { name: "publisher evaluator", params: { evaluators: [contextEvaluator("e7")] } },
    { name: "one evaluator", params: { evaluators: [contextEvaluator("v100")] } },
    { name: "100 evaluators", params: { evaluators: hundredEvaluators } },
    counted("100 evaluators + total", { evaluators: hundredEvaluators, includeTotal: true }),
    counted("missing evaluator + total", {
      evaluators: [contextEvaluator("missing")],
      includeTotal: true,
    }),
  ]);
  // 12,000 collections with items and tags, as in the plan tests: an item and a
  // tag with 2,000 collections, single collections, 100 values and misses.
  await load(new URL("../pglite/collection-items-tags.sql", import.meta.url));
  const collectionItem = (key) => `at://did:plc:${key}/org.hypercerts.claim.activity/1`;
  const hundredItems = Array.from({ length: 100 }, (_, i) => collectionItem(`i${2001 + i}`));
  const collectionTag = (key) => `at://did:plc:tagger/org.hypercerts.vocab.tag/${key}`;
  const hundredTags = Array.from({ length: 100 }, (_, i) => collectionTag(`p${i}`));
  const collectionFilters = [
    { name: "popular item", params: { itemUris: [collectionItem("popular")] } },
    { name: "one item", params: { itemUris: [collectionItem("i100")] } },
    { name: "100 items", params: { itemUris: hundredItems } },
    { name: "missing item", params: { itemUris: [collectionItem("missing")] } },
    { name: "popular tag", params: { tagUris: [collectionTag("popular")] } },
    { name: "one tag", params: { tagUris: [collectionTag("p100")] } },
    {
      name: "two shared tags",
      params: { tagUris: [collectionTag("common"), collectionTag("popular")] },
    },
    {
      name: "two unshared tags",
      params: { tagUris: [collectionTag("common"), collectionTag("p101")] },
    },
    { name: "100 tags", params: { tagUris: hundredTags } },
    { name: "missing tag", params: { tagUris: [collectionTag("missing")] } },
  ];
  await compare("listCollections", [
    ...collectionFilters,
    counted("popular item + total", {
      itemUris: [collectionItem("popular")],
      includeTotal: true,
    }),
    counted("100 items + total", { itemUris: hundredItems, includeTotal: true }),
    counted("two shared tags + total", {
      tagUris: [collectionTag("common"), collectionTag("popular")],
      includeTotal: true,
    }),
    counted("missing tag + total", { tagUris: [collectionTag("missing")], includeTotal: true }),
  ]);
  await compare(
    "searchCollections",
    collectionFilters.map(({ name, params }) => ({ name, params: { ...params, search: "" } })),
  );
  // 12,000 activities with contributors, as in the plan tests: a DID with 2,000
  // activities, one with a single inline, AT-URI or linked match, 100 DIDs, a
  // publisher with 40 activities through involvedActors and a miss.
  await load(new URL("../pglite/activity-contributors.sql", import.meta.url));
  const contributor = (key) => `did:plc:${key}`;
  const hundredContributors = Array.from({ length: 100 }, (_, i) => contributor(`m${2001 + i}`));
  const contributorFilters = [
    { name: "popular contributor", params: { contributors: [contributor("popular")] } },
    { name: "one contributor", params: { contributors: [contributor("m100")] } },
    { name: "AT-URI contributor", params: { contributors: [contributor("u99")] } },
    { name: "linked contributor", params: { contributors: [contributor("l500")] } },
    { name: "100 contributors", params: { contributors: hundredContributors } },
    { name: "missing contributor", params: { contributors: [contributor("missing")] } },
    { name: "publisher actor", params: { involvedActors: [contributor("a7")] } },
    { name: "100 actors", params: { involvedActors: hundredContributors } },
  ];
  await compare("listActivities", [
    ...contributorFilters,
    counted("popular contributor + total", {
      contributors: [contributor("popular")],
      includeTotal: true,
    }),
    counted("100 contributors + total", { contributors: hundredContributors, includeTotal: true }),
    counted("missing contributor + total", {
      contributors: [contributor("missing")],
      includeTotal: true,
    }),
  ]);
  await compare(
    "searchActivities",
    contributorFilters.map(({ name, params }) => ({ name, params: { ...params, search: "" } })),
  );
} finally {
  await Array.fromAsync(new Set(dbs), (each) => each.close());
}
