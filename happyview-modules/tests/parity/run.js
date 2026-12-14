// Response parity gate: every request the HTTP suites make, plus a cursor walk
// over each list, runs against the base ref's handlers and the working tree's
// on one seeded PGlite database. Any difference in a response fails the run.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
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

function baseSource(file) {
  try {
    return runQuiet("git", [
      "show",
      `${baseCommit}:happyview-modules/lua/endpoints/${path.basename(file)}`,
    ]);
  } catch {
    return null; // The query is new in the working tree.
  }
}

const { assets } = await loadAssets(path.join(packageRoot, "manifest.json"));
const lexicons = new Map(assets.map((asset) => [asset.id, asset.lexicon_json]));
const endpoints = new Map(
  assets
    .filter(({ kind, id }) => kind === "script" && id.startsWith("xrpc.query:"))
    .map(({ id, body, path: file }) => {
      const nsid = id.slice("xrpc.query:".length);
      const parameters = lexicons.get(nsid)?.defs?.main?.parameters;
      return [nsid, { parameters, head: body, base: baseSource(file) }];
    }),
);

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

let scriptVariables;
const called = new Set();
const differences = [];
let compared = 0;

async function call(nsid, search) {
  const endpoint = endpoints.get(nsid);
  const params = queryParams(search, endpoint.parameters);
  const run = async (source) =>
    (await runHandler(db, source, [{ name: nsid, params }], scriptVariables))[0].outcome;
  const head = await run(endpoint.head);
  called.add(nsid);
  if (endpoint.base === null) return head;
  compared += 1;
  try {
    assert.deepStrictEqual(head, await run(endpoint.base));
  } catch (error) {
    const label = `${nsid}?${search}`.slice(0, 300);
    const diff = error.message.replace("+ actual - expected", "+ working tree - base");
    differences.push(`${label}${scriptVariables ? " (switch-off)" : ""}\n${diff}`);
  }
  return head;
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
  const args = ["--test", "--test-concurrency=1", "--test-reporter=spec", ...files];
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

// Up to three pages each way, with totals where a list has them.
async function walk(nsid, { properties }) {
  for (const sortDirection of properties.sortDirection ? ["desc", "asc"] : [undefined]) {
    let cursor;
    for (let page = 0; page < 3 && (page === 0 || cursor); page += 1) {
      const search = new URLSearchParams({ limit: "2" });
      if (sortDirection) search.set("sortDirection", sortDirection);
      if (properties.includeTotal) search.set("includeTotal", "true");
      if (cursor) search.set("cursor", cursor);
      cursor = (await call(nsid, search)).result?.cursor;
    }
  }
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
  // As in pnpm test:http, the switch-off suites run last with hiding disabled.
  scriptVariables = { HYPERCERTS_HIDE_INVALID_RECORDS: "false" };
  await runSuites(switchOff.map((name) => `tests/http/${name}`));
} finally {
  server.close();
  await db.close();
}

const missing = [...endpoints.keys()].filter((nsid) => !called.has(nsid));
const added = [...endpoints].filter(([, { base }]) => base === null).map(([nsid]) => nsid);
process.stdout.write(
  `Compared ${compared} responses: ${baseCommit.slice(0, 8)} → working tree, ${differences.length} differ.\n`,
);
if (added.length) process.stdout.write(`New queries, not compared: ${added.join(", ")}\n`);
for (const difference of differences) process.stdout.write(`\n${difference}\n`);
assert.deepEqual(missing, [], "Queries no request reached; add an HTTP test case for each");
if (differences.length) process.exitCode = 1;
