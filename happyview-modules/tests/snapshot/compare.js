// Compares a base ref's handlers with the working tree's on a snapshot of real
// data (see export.js). Each side runs on its own copy of the snapshot with its
// own record validator migrations, so new indexes are measured against their
// absence. Requests are built from each endpoint's Lexicon and the snapshot's
// own values. Every response must match; every request is timed on both sides.
// With --fixtures, both sides load the plan tests' seeded records instead.
//
//   pnpm snapshot:compare --snapshot <dir> [--base origin/production] [--out <dir>]
//   pnpm snapshot:compare --fixtures [--base <ref>]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadAssets } from "../../tooling/installer.js";
import { checkLuaBundles } from "../../tooling/lua-bundles.js";
import { runQuiet } from "../../tooling/task-compose.js";
import { migrationSources, queryParams, runHandler } from "../pglite/happyview.js";
import { createPlanDatabase } from "../pglite/plans.js";
import { luaPool } from "../unit/list-cases/harness.js";
import { loadSnapshot } from "./snapshot.js";

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const { values } = parseArgs({
  options: {
    snapshot: { type: "string" },
    fixtures: { type: "boolean" },
    base: { type: "string", default: "origin/production" },
    out: { type: "string", default: "snapshot-report" },
    only: { type: "string" },
    samples: { type: "string", default: "3" },
    "max-requests": { type: "string", default: "30" },
    pages: { type: "string", default: "5" },
  },
});
assert.ok(
  Boolean(values.snapshot) !== Boolean(values.fixtures),
  "Usage: pnpm snapshot:compare (--snapshot <dir> | --fixtures) [--base <ref>]",
);
const SAMPLES = Number(values.samples);
const MAX_REQUESTS = Number(values["max-requests"]);
const PAGES = Number(values.pages);
const only = values.only ? new Set(values.only.split(",")) : null;

const stale = await checkLuaBundles(packageRoot);
assert.equal(stale.length, 0, `Stale Lua bundles (${stale.join(", ")}); run build:lua first.`);
const baseCommit = runQuiet("git", [
  "rev-parse",
  "--verify",
  "--end-of-options",
  `${values.base}^{commit}`,
]);
const headCommit = runQuiet("git", ["rev-parse", "HEAD"]);
const dirty =
  runQuiet("git", [
    "status",
    "--porcelain",
    "--",
    "happyview-modules/lua",
    "packages/record-validator/migrations",
  ]) !== "";

function atBase(file) {
  try {
    return runQuiet("git", ["show", `${baseCommit}:${file}`]);
  } catch {
    return null;
  }
}

function baseMigrations() {
  const dir = "packages/record-validator/migrations/";
  return runQuiet("git", ["ls-tree", "--name-only", baseCommit, "--", dir])
    .split("\n")
    .filter(Boolean)
    .toSorted()
    .map((file) => atBase(file));
}

// Each query endpoint on both sides: handler source and Lexicon parameters.
const { assets } = await loadAssets(path.join(packageRoot, "manifest.json"));
const lexicons = new Map(assets.map((asset) => [asset.id, asset.lexicon_json]));
const endpoints = assets
  .filter(({ kind, id }) => kind === "script" && id.startsWith("xrpc.query:"))
  .map(({ id, body, path: file }) => {
    const nsid = id.slice("xrpc.query:".length);
    const baseLexicon = atBase(`happyview-modules/lexicons/${nsid}.json`);
    return {
      nsid,
      sources: [atBase(`happyview-modules/lua/endpoints/${path.basename(file)}`), body],
      parameters: [
        baseLexicon ? JSON.parse(baseLexicon).defs?.main?.parameters : undefined,
        lexicons.get(nsid)?.defs?.main?.parameters,
      ],
    };
  })
  .filter(({ nsid }) => !only || only.has(nsid))
  .toSorted((left, right) => left.nsid.localeCompare(right.nsid));

const meta = values.fixtures
  ? { exportedAt: null, counts: {} }
  : JSON.parse(readFileSync(path.join(values.snapshot, "meta.json"), "utf8"));
const load = values.fixtures
  ? createPlanDatabase
  : (migrations) => loadSnapshot(values.snapshot, migrations);
log(
  values.fixtures
    ? "Loading the plan tests' records twice: base and working tree migrations"
    : `Loading the snapshot (${JSON.stringify(meta.counts)}) twice: base and working tree migrations`,
);
const dbs = [await load(baseMigrations()), await load(migrationSources())];
if (values.fixtures) {
  const { rows } = await dbs[1].query(
    "SELECT 'happyview_records' AS name, count(*)::int AS n FROM happyview_records UNION ALL SELECT 'happyview_record_refs', count(*)::int FROM happyview_record_refs UNION ALL SELECT 'hc_validation.invalid_records', count(*)::int FROM hc_validation.invalid_records",
  );
  meta.counts = Object.fromEntries(rows.map(({ name, n }) => [name, n]));
}
const lua = luaPool(availableParallelism());
const collections = new Set(
  (await dbs[1].query("SELECT DISTINCT collection FROM happyview_records")).rows.map(
    ({ collection }) => collection,
  ),
);

function log(line) {
  process.stdout.write(`${line}\n`);
}

// ---- Values from the snapshot -------------------------------------------------

const poolCache = new Map();
async function column(sql, params) {
  return (await dbs[1].query(sql, params)).rows.map(({ v }) => v);
}
// Most frequent first, then a stable pseudo-random sample.
async function popularThenSample(fromSql, params) {
  const popular = await column(
    `SELECT v FROM (${fromSql}) s GROUP BY v ORDER BY count(*) DESC, v LIMIT 5`,
    params,
  );
  const sample = await column(
    `SELECT v FROM (${fromSql}) s GROUP BY v ORDER BY md5(v) LIMIT 120`,
    params,
  );
  return [...new Set([...popular, ...sample])];
}

async function pools(ranked) {
  const key = ranked.join(",");
  if (poolCache.has(key)) return poolCache.get(key);
  const all = ranked.length ? ranked : [...collections];
  const inRecords = "FROM happyview_records WHERE collection = ANY($1)";
  const value = {
    own: await popularThenSample(
      `SELECT r.uri AS v FROM happyview_records r LEFT JOIN happyview_record_refs f ON f.target_uri = r.uri WHERE r.collection = $1`,
      [all[0]],
    ),
    inner: await popularThenSample(
      `SELECT m[1] AS v ${inRecords.replace("FROM happyview_records", "FROM happyview_records, regexp_matches(record, '\"(at://[^\"]+)\"', 'g') m")}`,
      [all],
    ),
    authors: await popularThenSample(`SELECT did AS v ${inRecords}`, [all]),
    dids: await popularThenSample(
      `SELECT m[1] AS v ${inRecords.replace("FROM happyview_records", "FROM happyview_records, regexp_matches(record, '\"(did:[a-z]+:[A-Za-z0-9._:%-]{1,200})\"', 'g') m")}`,
      [all],
    ),
    terms: searchTerms(
      await column(
        `SELECT m[1] AS v ${inRecords.replace("FROM happyview_records", 'FROM happyview_records, regexp_matches(record, \'"(?:displayName|title|name|legalName)":"([^"]{1,200})"\', \'g\') m')}`,
        [all],
      ),
    ),
  };
  poolCache.set(key, value);
  return value;
}

// A common, a middling and a rare word from real names, and a two-letter term.
function searchTerms(names) {
  const counts = new Map();
  for (const name of names) {
    for (const word of name.toLowerCase().match(/\p{L}{3,}/gu) ?? []) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const words = [...counts].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!words.length) return ["the", "th"];
  const common = words[0][0];
  return [
    ...new Set([
      common,
      words[Math.floor(words.length / 4)][0],
      words.at(-1)[0],
      common.slice(0, 2),
    ]),
  ];
}

// The collections a handler names: the one its name points at first
// (listBadgeAwards: app.certified.badge.award), then the most named.
function rankedCollections(nsid, source) {
  const counts = new Map();
  for (const [, collection] of source.matchAll(/["']([a-z]+(?:\.[a-zA-Z]+){2,})["']/g)) {
    if (collections.has(collection)) counts.set(collection, (counts.get(collection) ?? 0) + 1);
  }
  const noun = nsid
    .split(".")
    .at(-1)
    .replace(/^(get|list|search)/, "")
    .toLowerCase()
    .replace(/ies$/, "y")
    .replace(/s$/, "");
  const named = (collection) => {
    const parts = collection.toLowerCase().split(".");
    return noun === parts.at(-1) || noun === parts.slice(-2).join("");
  };
  return [...counts]
    .toSorted((a, b) => Number(named(b[0])) - Number(named(a[0])) || b[1] - a[1])
    .map(([collection]) => collection);
}

const OWN = new Set(["uri", "uris", "badgeAward", "collection"]);
const ACCOUNTS = new Set(["authors", "actor", "actors"]);

function candidates(name, definition, pool) {
  const item = definition.type === "array" ? (definition.items ?? {}) : definition;
  const known = item.knownValues ?? item.enum;
  if (name === "search") return pool.terms;
  if (known) return known;
  if (definition.type === "boolean") return [true];
  if (item.format === "did" || item.format === "at-identifier") {
    return ACCOUNTS.has(name) ? [...pool.authors, ...pool.dids] : [...pool.dids, ...pool.authors];
  }
  if (item.format === "at-uri" || item.format === "uri") {
    return OWN.has(name) ? [...pool.own, ...pool.inner] : [...pool.inner, ...pool.own];
  }
  return [];
}

function encode(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const each of Array.isArray(value) ? value : [value]) search.append(key, String(each));
  }
  return search.toString();
}

// Requests both sides accept: the required parameters filled, then one
// parameter varied at a time, with one, 25 and 100 values for arrays.
function requests(common, pool) {
  const { properties, required } = common;
  const valuesOf = (name) => [...new Set(candidates(name, properties[name], pool))];
  const asParam = (name, value) => (properties[name].type === "array" ? [value] : value);
  const base = {};
  for (const name of required) {
    const [first] = valuesOf(name);
    if (first === undefined) return { skipped: `no value for required ${name}` };
    base[name] = asParam(name, first);
  }
  const out = [base];
  for (const [name, definition] of Object.entries(properties)) {
    if (name === "cursor" || name === "limit") continue;
    const options = valuesOf(name);
    const isRequired = required.includes(name);
    const single = isRequired ? options.slice(1, 4) : options.slice(0, 2);
    if (definition.type === "boolean" || definition.knownValues || definition.enum) {
      for (const value of options) out.push({ ...base, [name]: value });
      continue;
    }
    for (const value of single) out.push({ ...base, [name]: asParam(name, value) });
    if (definition.type === "array" && options.length > 1) {
      const most = definition.maxLength ?? 100;
      for (const size of [25, 100].filter((n) => n <= most)) {
        out.push({ ...base, [name]: options.slice(0, size) });
      }
    }
  }
  if (properties.limit?.maximum) out.push({ ...base, limit: properties.limit.maximum });
  const unique = [...new Map(out.map((params) => [encode(params), params])).values()];
  return { list: unique.slice(0, MAX_REQUESTS), base };
}

// Parameters both sides declare with the same type.
function commonParameters([base, head]) {
  if (!base || !head) return null;
  const properties = Object.fromEntries(
    Object.entries(head.properties ?? {}).filter(
      ([name, definition]) => base.properties?.[name]?.type === definition.type,
    ),
  );
  const required = [...new Set([...(base.required ?? []), ...(head.required ?? [])])];
  if (required.some((name) => !properties[name])) return null;
  return { properties, required };
}

// ---- Running and timing -------------------------------------------------------

async function runBoth(endpoint, searches) {
  return Promise.all(
    [0, 1].map((side) =>
      runHandler(
        dbs[side],
        endpoint.sources[side],
        searches.map((search) => ({
          name: endpoint.nsid,
          params: queryParams(new URLSearchParams(search), endpoint.parameters[side]),
        })),
        undefined,
        lua.run,
      ),
    ),
  );
}

async function replay(side, calls) {
  const start = performance.now();
  // A handler that made no query reports no list of calls.
  for (const { sql, binds } of Array.isArray(calls) ? calls : []) {
    await dbs[side].query(sql, Array.isArray(binds) ? binds : []).catch(() => {});
  }
  return performance.now() - start;
}

function median(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function time(callsPair) {
  const samples = [[], []];
  for (let round = 0; round < SAMPLES; round += 1) {
    for (const side of round % 2 ? [1, 0] : [0, 1]) {
      samples[side].push(await replay(side, callsPair[side]));
    }
  }
  return samples.map(median);
}

function difference(baseOutcome, headOutcome) {
  try {
    assert.deepStrictEqual(headOutcome, baseOutcome);
    return null;
  } catch (error) {
    return error.message.replace("+ actual - expected", "+ working tree - base").slice(0, 4000);
  }
}

const results = [];
const skipped = [];
const added = [];
for (const endpoint of endpoints) {
  if (endpoint.sources[0] === null) {
    added.push(endpoint.nsid);
    continue;
  }
  const common = commonParameters(endpoint.parameters);
  if (!common) {
    skipped.push({
      nsid: endpoint.nsid,
      reason: "required parameters differ between base and working tree",
    });
    continue;
  }
  const pool = await pools(rankedCollections(endpoint.nsid, endpoint.sources[1]));
  const built = requests(common, pool);
  if (built.skipped) {
    skipped.push({ nsid: endpoint.nsid, reason: built.skipped });
    continue;
  }
  const started = performance.now();
  const rows = [];
  try {
    // First pages of every request, then cursor walks from the base request in
    // each direction, following the working tree's cursors.
    const walks = common.properties.cursor
      ? (common.properties.sortDirection ? ["desc", "asc"] : [null]).map((direction) => ({
          ...built.base,
          ...(direction ? { sortDirection: direction } : {}),
        }))
      : [];
    const firstPages = [...new Set([...built.list, ...walks].map(encode))];
    let pending = firstPages.map((search) => ({
      search,
      walk: walks.find((w) => encode(w) === search),
    }));
    for (let page = 0; page < PAGES && pending.length; page += 1) {
      const [baseRecords, headRecords] = await runBoth(
        endpoint,
        pending.map(({ search }) => search),
      );
      const next = [];
      pending.forEach(({ search, walk }, index) => {
        const [b, h] = [baseRecords[index], headRecords[index]];
        rows.push({ nsid: endpoint.nsid, search, page, b, h });
        const cursor = h.outcome.result?.cursor;
        if (walk && cursor) next.push({ search: encode({ ...walk, cursor }), walk });
      });
      pending = next;
    }
    for (const { nsid, search, page, b, h } of rows) {
      const [baseMs, headMs] = await time([b.calls, h.calls]);
      results.push({
        nsid,
        search,
        page,
        baseMs,
        headMs,
        queries: [b, h].map(({ calls }) => (Array.isArray(calls) ? calls.length : 0)),
        difference: difference(b.outcome, h.outcome),
      });
    }
  } catch (error) {
    skipped.push({
      nsid: endpoint.nsid,
      reason: `run failed: ${String(error.message).slice(0, 300)}`,
    });
  }
  const mine = results.filter((row) => row.nsid === endpoint.nsid);
  log(
    `${endpoint.nsid}: ${mine.length} requests, ${mine.filter((row) => row.difference).length} differ (${Math.round((performance.now() - started) / 1000)} s)`,
  );
}
lua.close();
await Promise.all(dbs.map((db) => db.close()));

// ---- Report -------------------------------------------------------------------

const fmt = (ms) => (ms >= 100 ? ms.toFixed(0) : ms.toFixed(1));
const change = (before, after) =>
  before > 0 ? `${(((after - before) / before) * 100).toFixed(0)}%` : "";
const byEndpoint = Map.groupBy(results, ({ nsid }) => nsid);
const summaryRows = [...byEndpoint].map(([nsid, rows]) => {
  const base = rows.map(({ baseMs }) => baseMs);
  const head = rows.map(({ headMs }) => headMs);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  return {
    nsid,
    requests: rows.length,
    differ: rows.filter(({ difference: d }) => d).length,
    baseMedian: median(base),
    headMedian: median(head),
    baseMax: Math.max(...base),
    headMax: Math.max(...head),
    baseTotal: sum(base),
    headTotal: sum(head),
  };
});
summaryRows.sort((a, b) => b.baseTotal - a.baseTotal);
const totals = summaryRows.reduce(
  (acc, row) => ({ base: acc.base + row.baseTotal, head: acc.head + row.headTotal }),
  { base: 0, head: 0 },
);
const differing = results.filter(({ difference: d }) => d);

const summary = [
  "# Snapshot comparison",
  "",
  `- ${values.fixtures ? "Data: the plan tests' seeded records (`tests/pglite/*.sql`)" : `Snapshot: exported ${meta.exportedAt} from PostgreSQL ${meta.serverVersion}`}; ${Object.entries(
    meta.counts,
  )
    .map(([table, count]) => `${table} ${count}`)
    .join(", ")}.`,
  `- Base: \`${values.base}\` (${baseCommit.slice(0, 8)}). Working tree: ${headCommit.slice(0, 8)}${dirty ? " with uncommitted changes" : ""}.`,
  `- ${results.length} requests on ${byEndpoint.size} endpoints; **${differing.length} responses differ**.`,
  `- Total query time: ${fmt(totals.base)} ms on the base, ${fmt(totals.head)} ms on the working tree (${change(totals.base, totals.head)}).`,
  `- Times are the medians of ${SAMPLES} runs of each request's SQL on PGlite (in-process PostgreSQL 17), base and working tree alternating. Compare them with each other; absolute times on production PostgreSQL differ.`,
  "",
  "| Endpoint | Requests | Differ | Base median ms | New median ms | Change | Base max ms | New max ms | Change |",
  "| -- | --: | --: | --: | --: | --: | --: | --: | --: |",
  ...summaryRows.map(
    (row) =>
      `| ${row.nsid} | ${row.requests} | ${row.differ || ""} | ${fmt(row.baseMedian)} | ${fmt(row.headMedian)} | ${change(row.baseMedian, row.headMedian)} | ${fmt(row.baseMax)} | ${fmt(row.headMax)} | ${change(row.baseMax, row.headMax)} |`,
  ),
  "",
  added.length ? `New endpoints, not compared: ${added.join(", ")}.` : "",
  ...(skipped.length
    ? ["", "Not compared:", "", ...skipped.map(({ nsid, reason }) => `- ${nsid}: ${reason}`)]
    : []),
  "",
].join("\n");

const differences = [
  "# Differing responses",
  "",
  ...[...Map.groupBy(differing, ({ nsid }) => nsid)].flatMap(([nsid, rows]) => [
    `## ${nsid} (${rows.length})`,
    "",
    ...rows
      .slice(0, 5)
      .flatMap(({ search, difference: d }) => [
        `\`?${search.slice(0, 300)}\``,
        "",
        "```diff",
        d,
        "```",
        "",
      ]),
  ]),
].join("\n");

mkdirSync(values.out, { recursive: true });
writeFileSync(path.join(values.out, "summary.md"), summary);
writeFileSync(path.join(values.out, "differences.md"), `${differences}\n`);
writeFileSync(
  path.join(values.out, "results.json"),
  `${JSON.stringify({ base: baseCommit, head: headCommit, dirty, meta, skipped, added, results }, null, 1)}\n`,
);
log(
  `\n${results.length} requests, ${differing.length} differ. Report: ${path.resolve(values.out, "summary.md")}`,
);
if (differing.length) process.exitCode = 1;
