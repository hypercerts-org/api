import assert from "node:assert/strict";

const warmups = 5;
const samples = 50;

export function summarize(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    median: (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

// Time through receipt of the body. Parse and compare outside the timer.
export async function measure(url, validate) {
  const times = [];
  let firstMs;
  let bytes;
  let expected;
  for (let i = 0; i < 1 + warmups + samples; i++) {
    const start = performance.now();
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
    const body = await response.bytes();
    const ms = performance.now() - start;
    assert.equal(response.status, 200, `${url.pathname}: HTTP ${response.status}`);
    const value = JSON.parse(new TextDecoder().decode(body));
    if (i === 0) {
      firstMs = ms;
      expected = value;
      bytes = body.length;
      validate(value);
    } else {
      assert.deepEqual(value, expected, `Unstable results for ${url.pathname}`);
    }
    if (i > warmups) times.push(ms);
  }
  return { value: expected, stats: { firstMs, bytes, times, ...summarize(times) } };
}

export function report({ base, candidate, scale }) {
  const rows = [
    `## API benchmark: ${base.sha.slice(0, 8)} → ${candidate.sha.slice(0, 8)} (${scale}×)`,
    "",
    `One initial request, ${warmups} warmups, ${samples} sequential samples per case. Times in ms, bytes from the first response.`,
    "",
    "| Case | Base median | PR median | Base p95 | PR p95 | Δ p95 | Bytes (base → PR) |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const [name, before] of Object.entries(base.results)) {
    const after = candidate.results[name];
    const delta = after.p95 - before.p95;
    const percent = (100 * delta) / before.p95;
    const flag = delta > 10 && percent > 20 ? " **review**" : "";
    rows.push(
      `| ${name} | ${before.median.toFixed(1)} | ${after.median.toFixed(1)} | ${before.p95.toFixed(1)} | ${after.p95.toFixed(1)} | ${percent.toFixed(1)}%${flag} | ${before.bytes} → ${after.bytes} |`,
    );
  }
  return `${rows.join("\n")}\n`;
}
