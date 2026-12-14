import assert from "node:assert/strict";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withHttpRuntime } from "../../tooling/run-http-tests.js";
import { runQuiet } from "../../tooling/task-compose.js";
import { seedBenchmark } from "./fixtures.js";
import { full, measure, quick, report } from "./measure.js";

const mode = process.env.BENCHMARK_FULL === "1" ? full : quick;
const scale = Number(process.env.BENCHMARK_SCALE ?? 1);
assert.ok(scale === 1 || scale === 10, "BENCHMARK_SCALE must be 1 or 10");
const candidateRoot = fileURLToPath(new URL("../../", import.meta.url));
const baseRoot = process.argv[2]
  ? path.resolve(process.argv[2], "happyview-modules")
  : candidateRoot;

async function runCases(baseUrl) {
  const results = {};
  const values = {};
  async function page(endpoint, field, limit, { filters = {}, label = "", expectedTotal } = {}) {
    const name = `${endpoint} ${limit}${label}`;
    process.stdout.write(`Measuring ${name}\n`);
    const url = new URL(`/xrpc/${endpoint}`, baseUrl);
    url.search = new URLSearchParams({ limit: String(limit), ...filters });
    const { value, stats } = await measure(
      url,
      (body) => {
        assert.ok(Array.isArray(body[field]));
        assert.equal(body[field].length, limit, name);
        assert.ok(body.cursor, name);
        if (expectedTotal !== undefined) assert.equal(body.totalCount, expectedTotal);
        else assert.ok(!("totalCount" in body));
      },
      mode,
    );
    values[name] = value;
    results[name] = stats;
    return value;
  }

  const endpoints = [
    ["app.certified.actor.listProfiles", "profiles"],
    ["app.certified.actor.listOrganizations", "actors"],
    ["app.certified.badge.listBadgeAwards", "badgeAwards"],
  ];
  const limits = mode === full ? [1, 25, 100] : [25];
  const cases = endpoints.flatMap(([endpoint, field]) =>
    limits.map((limit) => ({ endpoint, field, limit })),
  );
  await Array.fromAsync(cases, async ({ endpoint, field, limit }) => {
    const first = await page(endpoint, field, limit);
    const next = await page(endpoint, field, limit, {
      filters: { cursor: first.cursor },
      label: " page 2",
    });
    assert.notEqual(first.cursor, next.cursor);
  });
  await page("app.certified.actor.listOrganizations", "actors", 25, {
    filters: { organizationTypes: "community" },
    label: " filtered",
  });
  await page("app.certified.badge.listBadgeAwards", "badgeAwards", 1, {
    filters: { includeTotal: "true" },
    label: " total",
    expectedTotal: 17_000 * scale - 1,
  });
  return { results, values };
}

async function benchmark(root) {
  const sha = runQuiet("git", ["rev-parse", "HEAD"], { cwd: root });
  process.stdout.write(`Benchmarking ${sha} at ${scale}×\n`);
  return withHttpRuntime(root, async (runtime) => {
    await seedBenchmark(runtime, scale);
    return { sha, ...(await runCases(runtime.baseUrl)) };
  });
}

const { values: before, ...base } = await benchmark(baseRoot);
const { values: after, ...candidate } = await benchmark(candidateRoot);
assert.deepEqual(after, before, "The same requests returned different results across revisions");
const comparison = { scale, mode, base, candidate };
const summary = report(comparison);
process.stdout.write(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
const directory = await mkdtemp(
  path.join(process.env.RUNNER_TEMP || os.tmpdir(), "api-benchmark-"),
);
const file = path.join(directory, "samples.json");
await writeFile(file, JSON.stringify(comparison, null, 2));
process.stdout.write(`Raw samples: ${file}\n`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `samples=${file}\n`);
