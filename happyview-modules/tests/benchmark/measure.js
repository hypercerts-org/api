import assert from "node:assert/strict";

export const quick = { name: "quick", warmups: 0, samples: 7, metric: "median" };
export const full = { name: "full", warmups: 5, samples: 50, metric: "p95" };

export function summarize(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    median: (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
    ...(times.length >= 20 ? { p95: sorted[Math.ceil(sorted.length * 0.95) - 1] } : {}),
  };
}

async function request(url) {
  const start = performance.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  const body = await response.bytes();
  const ms = performance.now() - start;
  assert.equal(response.status, 200, `${url.pathname}: HTTP ${response.status}`);
  return { ms, bytes: body.length, value: JSON.parse(new TextDecoder().decode(body)) };
}

// Array.fromAsync awaits each mapper before starting the next request.
export async function measure(url, validate, { warmups, samples }) {
  const { ms: firstMs, bytes, value } = await request(url);
  validate(value);
  const times = [];
  await Array.fromAsync({ length: warmups + samples }, async (_, i) => {
    const sample = await request(url);
    assert.deepEqual(sample.value, value, `Unstable results for ${url.pathname}`);
    if (i >= warmups) times.push(sample.ms);
  });
  return { value, stats: { firstMs, bytes, times, ...summarize(times) } };
}

export function report({ base, candidate, scale, mode }) {
  const { metric, warmups, samples } = mode;
  const tail = metric === "p95";
  const rows = [
    `## API benchmark: ${base.sha.slice(0, 8)} → ${candidate.sha.slice(0, 8)} (${mode.name}, ${scale}×)`,
    "",
    `${samples} sequential samples per case after ${1 + warmups} warmup request(s). Times in ms, bytes from the first response.`,
    "",
    `| Case | Base median | PR median |${tail ? " Base p95 | PR p95 |" : ""} Δ ${metric} | Bytes (base → PR) |`,
    `|---|---:|---:|${tail ? "---:|---:|" : ""}---:|---:|`,
  ];
  for (const [name, before] of Object.entries(base.results)) {
    const after = candidate.results[name];
    const delta = after[metric] - before[metric];
    const percent = (100 * delta) / before[metric];
    const flag = delta > 10 && percent > 20 ? " **review**" : "";
    const extra = tail ? ` ${before.p95.toFixed(1)} | ${after.p95.toFixed(1)} |` : "";
    rows.push(
      `| ${name} | ${before.median.toFixed(1)} | ${after.median.toFixed(1)} |${extra} ${percent.toFixed(1)}%${flag} | ${before.bytes} → ${after.bytes} |`,
    );
  }
  return `${rows.join("\n")}\n`;
}
