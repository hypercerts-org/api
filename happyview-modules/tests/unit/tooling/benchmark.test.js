import assert from "node:assert/strict";
import { test } from "node:test";
import { full, measure, quick, report, summarize } from "../../benchmark/measure.js";

test("latency summary uses nearest-rank p95 and preserves sample order", () => {
  const times = Array.from({ length: 50 }, (_, i) => 50 - i);
  assert.deepEqual(summarize(times), { median: 25.5, p95: 48 });
  assert.equal(times[0], 50);
});

test("report calls out slowdowns only above both thresholds", () => {
  const result = (p95) => ({ p95, median: 5, bytes: 42 });
  const base = { sha: "abc", results: { fast: result(5), slow: result(100), flag: result(50) } };
  const candidate = {
    sha: "def",
    results: { fast: result(9), slow: result(119), flag: result(65) },
  };
  const summary = report({ base, candidate, scale: 1, mode: full });
  assert.match(summary, /flag .*30\.0%\s+\*\*review\*\*/);
  assert.doesNotMatch(summary, /(?:fast|slow) .*review/);
});

test("quick comparison excludes the initial request and reports only medians", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ rows: [1] }));
  const { stats } = await measure(new URL("http://127.0.0.1/xrpc/example"), () => {}, quick);
  assert.equal(mock.mock.callCount(), 8);
  assert.equal(stats.times.length, 7);
  assert.ok(!("p95" in stats));
  const base = { sha: "abc", results: { query: { ...stats, median: 50 } } };
  const candidate = { sha: "def", results: { query: { ...stats, median: 65 } } };
  const summary = report({ base, candidate, scale: 1, mode: quick });
  assert.doesNotMatch(summary, /p95/);
  assert.match(summary, /query .*30\.0%\s+\*\*review\*\*/);
});

test("a fast but incorrect response cannot pass as a speedup", async (t) => {
  const url = new URL("http://127.0.0.1/xrpc/example");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ rows: ++requests > 10 ? [] : [1] }),
  );
  await assert.rejects(
    measure(url, () => {}, full),
    /Unstable results/,
  );
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }));
  await assert.rejects(
    measure(url, () => {}, quick),
    /HTTP 500/,
  );
});
