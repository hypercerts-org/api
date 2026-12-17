// Response parity gate. Each request below runs on the base ref's handlers and
// the working tree's, and any difference in a response fails the run:
//   1. every request the HTTP suites make, on the HTTP suites' seeded dataset;
//   2. up to three pages of every list, in both directions and with totals;
//   3. the list cases in tests/unit/list-cases/fixtures.js (limits, malformed and
//      oversized cursors, every filter, repeated parameters), once on the seeded
//      dataset and once on the rows each case supplies, which a database would
//      not return (negative counts, missing columns).
// A request using a parameter that is new in the working tree is not compared.
// Intended differences are listed in expected-differences.json.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { loadAssets } from "../../tooling/installer.js";
import { checkLuaBundles } from "../../tooling/lua-bundles.js";
import { sharedSeedRows } from "../../tooling/seed.js";
import { runQuiet } from "../../tooling/task-compose.js";
import {
  createDatabase,
  hideRecords,
  queryParams,
  runHandler,
  seedRecords,
} from "../pglite/happyview.js";
import { casesFor } from "../unit/list-cases/fixtures.js";
import { listCursorEndpoints, luaPool } from "../unit/list-cases/harness.js";

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const httpRoot = path.join(packageRoot, "tests", "http");
const { values } = parseArgs({ options: { base: { type: "string", default: "HEAD" } } });

const stale = await checkLuaBundles(packageRoot);
assert.equal(stale.length, 0, `Stale Lua bundles (${stale.join(", ")}); run build:lua first.`);
const baseCommit = runQuiet("git", [
  "rev-parse",
  "--verify",
  "--end-of-options",
  `${values.base}^{commit}`,
]);

/** A file's contents at the base ref, or null if the base does not have it. */
function atBase(file) {
  try {
    return runQuiet("git", ["show", `${baseCommit}:happyview-modules/${file}`]);
  } catch {
    return null;
  }
}

const { assets } = await loadAssets(path.join(packageRoot, "manifest.json"));
const lexicons = new Map(assets.map((asset) => [asset.id, asset.lexicon_json]));
const endpoints = new Map(
  assets
    .filter(({ kind, id }) => kind === "script" && id.startsWith("xrpc.query:"))
    .map(({ id, body, path: file }) => {
      const nsid = id.slice("xrpc.query:".length);
      const baseLexicon = atBase(`lexicons/${nsid}.json`);
      const baseProperties = baseLexicon
        ? JSON.parse(baseLexicon).defs?.main?.parameters?.properties
        : undefined;
      return [
        nsid,
        {
          parameters: lexicons.get(nsid)?.defs?.main?.parameters,
          baseParameters: new Set(Object.keys(baseProperties ?? {})),
          head: body,
          base: atBase(`lua/endpoints/${path.basename(file)}`),
        },
      ];
    }),
);

const expectedPath = fileURLToPath(new URL("./expected-differences.json", import.meta.url));
const expected = JSON.parse(readFileSync(expectedPath, "utf8")).map((entry) => ({
  ...entry,
  matched: 0,
}));
for (const entry of expected) {
  assert.ok(endpoints.has(entry.endpoint), `expected-differences.json: no query ${entry.endpoint}`);
  assert.ok(entry.reason, `expected-differences.json: ${entry.endpoint} needs a reason`);
}

// The HTTP suites' dataset: shared rows, every fixture module and its hidden records.
const db = await createDatabase();
const fixtures = await Promise.all(
  readdirSync(path.join(httpRoot, "fixtures"))
    .filter((name) => name.endsWith(".fixture.js"))
    .toSorted()
    .map((name) => import(pathToFileURL(path.join(httpRoot, "fixtures", name)).href)),
);
await seedRecords(db, [...sharedSeedRows, ...fixtures.flatMap(({ seedRows }) => seedRows)]);
await hideRecords(
  db,
  fixtures.flatMap(({ invalidRecords = [] }) => invalidRecords),
);

const lua = luaPool(availableParallelism());
let scriptVariables;
const called = new Set();
const differences = [];
let compared = 0;
let newParameters = 0;

/** A handler's outcome, or the harness error when the handler crashed. */
async function outcomesOf(run) {
  try {
    return await run();
  } catch (error) {
    return { crashed: error.message.slice(0, 500) };
  }
}

/** False when the request uses a parameter the working tree declares and the base does not. */
function baseDeclares(endpoint, names) {
  const head = endpoint.parameters?.properties ?? {};
  return names.every((name) => !Object.hasOwn(head, name) || endpoint.baseParameters.has(name));
}

function record(nsid, label, head, base) {
  compared += 1;
  if (isDeepStrictEqual(head, base)) return;
  let diff;
  try {
    assert.deepStrictEqual(head, base);
  } catch (error) {
    diff = error.message.replace("+ actual - expected", "+ working tree - base");
  }
  differences.push({ endpoint: nsid, label: label.slice(0, 300), diff });
}

/** The working tree's outcome; with `{ minted: "base" }`, the base's outcome once both ran. */
async function call(nsid, search, { minted = "head" } = {}) {
  const endpoint = endpoints.get(nsid);
  const params = queryParams(search, endpoint.parameters);
  // A Lua runtime error is a 500 in HappyView, so it compares as an error.
  const run = async (source) => {
    const ran = await outcomesOf(() =>
      runHandler(db, source, [{ name: nsid, params }], scriptVariables, lua.run),
    );
    return ran.crashed ? { error: ran.crashed } : ran[0].outcome;
  };
  const head = await run(endpoint.head);
  called.add(nsid);
  if (endpoint.base === null) return head;
  if (!baseDeclares(endpoint, [...new Set(search.keys())])) {
    newParameters += 1;
    return head;
  }
  const label = `${nsid}?${search}${scriptVariables ? " (switch-off)" : ""}`;
  const base = await run(endpoint.base);
  record(nsid, label, head, base);
  return minted === "base" ? base : head;
}

// HappyView's answers: the handler's result, or its 500 for a Lua error.
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const nsid = url.pathname.replace(/^\/xrpc\//, "");
  if (!endpoints.has(nsid)) return response.writeHead(404).end();
  const outcome = await call(nsid, url.searchParams);
  const body = outcome.error
    ? {
        error: "script_error",
        errorType: "runtime",
        method: nsid,
        message: `runtime error: ${outcome.error}`,
      }
    : outcome.result;
  response.writeHead(outcome.error ? 500 : 200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

async function runSuites(files) {
  // The suites only read, so they can run side by side; each handler runs in its own Lua process.
  const concurrency = `--test-concurrency=${availableParallelism()}`;
  const args = ["--test", concurrency, "--test-reporter=spec", ...files];
  const env = { ...process.env, HAPPYVIEW_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  // A failing suite still made its requests; its own result is only reported.
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    cwd: packageRoot,
    env,
    maxBuffer: 64 << 20,
  }).catch((error) => error);
  const summary = stdout.match(/^ℹ (pass|fail) \d+$/gm) ?? [];
  const failed = new Set(stdout.match(/^✖ (?!failing tests).*$/gm));
  process.stdout.write(`HTTP suites on the working tree: ${summary.join(", ")}\n`);
  for (const line of failed) process.stdout.write(`  ${line}\n`);
}

// Up to three pages each way, with totals where a list has them. Each next
// page uses the cursor the base minted, so both handlers answer a cursor from
// the base: a cursor issued before a deploy must keep working after it.
async function walk(nsid, { properties }) {
  for (const sortDirection of properties.sortDirection ? ["desc", "asc"] : [undefined]) {
    let cursor;
    for (let page = 0; page < 3 && (page === 0 || cursor); page += 1) {
      const search = new URLSearchParams({ limit: "2" });
      if (sortDirection) search.set("sortDirection", sortDirection);
      if (properties.includeTotal) search.set("includeTotal", "true");
      if (cursor) search.set("cursor", cursor);
      cursor = (await call(nsid, search, { minted: "base" })).result?.cursor;
    }
  }
}

/** Each list case on the seeded dataset, then on the rows the case supplies. */
async function listCases(endpoint, { id, ...listEndpoint }) {
  const cases = casesFor({ id, ...listEndpoint }).filter((testCase) => {
    const declared = baseDeclares(endpoint, Object.keys(testCase.params));
    if (!declared) newParameters += 1;
    return declared;
  });
  const requests = cases.map(({ name, params }) => ({ name, params }));
  for (const [rows, run] of [
    ["seeded", (source) => runHandler(db, source, requests, undefined, lua.run)],
    ["supplied", (source) => lua.run(source, cases)],
  ]) {
    const [head, base] = await Promise.all(
      [endpoint.head, endpoint.base].map((source) => outcomesOf(() => run(source))),
    );
    if (head.crashed || base.crashed) {
      record(id, `${id} (all cases, ${rows} rows)`, head, base);
      continue;
    }
    cases.forEach(({ name }, index) => {
      record(id, `${id} [${name}] (${rows} rows)`, head[index].outcome, base[index].outcome);
    });
  }
}

/** Runs `task` over `items`, a few at a time. */
async function inPool(items, task) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length) await task(queue.shift());
  };
  await Promise.all(Array.from({ length: availableParallelism() }, worker));
}

try {
  const suites = readdirSync(httpRoot).filter((name) => name.endsWith(".http.test.js"));
  const switchOff = suites.filter((name) => name.endsWith(".switch-off.http.test.js"));
  await runSuites(
    suites.filter((name) => !switchOff.includes(name)).map((name) => `tests/http/${name}`),
  );
  for (const [nsid, { parameters }] of endpoints) {
    if (parameters?.properties?.cursor && !parameters.required?.length)
      await walk(nsid, parameters);
  }
  const lists = (await listCursorEndpoints()).filter(({ id }) => endpoints.get(id).base !== null);
  await inPool(lists, (list) => listCases(endpoints.get(list.id), list));
  // As in pnpm test:http, the switch-off suites run last with hiding disabled.
  scriptVariables = { HYPERCERTS_HIDE_INVALID_RECORDS: "false" };
  await runSuites(switchOff.map((name) => `tests/http/${name}`));
} finally {
  server.close();
  lua.close();
  await db.close();
}

// Sort differences into intended (listed in expected-differences.json) and not.
const unexpected = new Map();
for (const difference of differences) {
  const entry = expected.find(
    ({ endpoint, request }) =>
      endpoint === difference.endpoint && (!request || difference.label.includes(request)),
  );
  if (entry) {
    entry.matched += 1;
    continue;
  }
  const list = unexpected.get(difference.endpoint) ?? [];
  list.push(difference);
  unexpected.set(difference.endpoint, list);
}

const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const missing = [...endpoints.keys()].filter((nsid) => !called.has(nsid));
const added = [...endpoints].filter(([, { base }]) => base === null).map(([nsid]) => nsid);
const unexpectedCount = differences.length - expected.reduce((sum, e) => sum + e.matched, 0);
process.stdout.write(
  `Compared ${compared} responses: ${baseCommit.slice(0, 8)} → working tree, ` +
    `${differences.length} differ, ${unexpectedCount} unexpectedly.\n`,
);
if (added.length) process.stdout.write(`New queries, not compared: ${added.join(", ")}\n`);
if (newParameters) {
  process.stdout.write(
    `Not compared: ${newParameters} requests using a parameter the base does not declare.\n`,
  );
}
for (const entry of expected) {
  const where = entry.request ? `${entry.endpoint} "${entry.request}"` : entry.endpoint;
  process.stdout.write(
    entry.matched
      ? `Expected: ${plural(entry.matched, "difference")} in ${where} (${entry.reason}).\n`
      : `Warning: no difference in ${where}; remove it from expected-differences.json.\n`,
  );
}
// Up to three diffs per query, so one broad change does not bury the rest.
for (const [nsid, list] of unexpected) {
  process.stdout.write(`\n${nsid}: ${plural(list.length, "unexpected difference")}\n`);
  for (const { label, diff } of list.slice(0, 3)) {
    process.stdout.write(`\n${label}\n${diff.slice(0, 3000)}\n`);
  }
}
assert.deepEqual(missing, [], "Queries no request reached; add an HTTP test case for each");
if (unexpected.size) process.exitCode = 1;
