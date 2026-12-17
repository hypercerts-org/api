// Query plan assertions for generated handlers on a seeded PGlite database.
import assert from "node:assert/strict";
import pg from "pg";
import { createDatabase, loadSql, migrationSources, runHandler } from "./happyview.js";

/**
 * HappyView's tables and the validator's indexes (or the given migration file
 * contents) with tens of thousands of records, enough that PostgreSQL picks the
 * index plans it picks in production.
 */
export async function createPlanDatabase(migrations = migrationSources()) {
  const db = await createDatabase(migrations);
  const files = ["search", "following", "actors", "records", "relationships"].map(
    (name) => new URL(`./${name}.sql`, import.meta.url),
  );
  await loadSql(db, ...files, new URL("./awards-receipts.sql", import.meta.url));
  return db;
}

/** Every node of a plan, depth first. */
export function nodes(plan) {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

/**
 * The plan of the handler's `call`-th query for `params`, after its earlier
 * queries ran on `db`: generic by default, as for a reused prepared statement.
 */
export async function queryPlan(db, source, params, { call = 0, generic = true } = {}) {
  const [{ calls, outcome }] = await runHandler(db, source, [{ name: "plan", params }]);
  assert.ok(calls[call], `query ${call} not reached: ${JSON.stringify(outcome)}`);
  const { sql, binds = [] } = calls[call];
  // EXECUTE takes its arguments as literals; the statement itself keeps them as parameters.
  const args = (Array.isArray(binds) ? binds : []).map((value) => pg.escapeLiteral(String(value)));
  await db.exec(`SET plan_cache_mode = ${generic ? "force_generic_plan" : "force_custom_plan"}`);
  await db.exec(`PREPARE plan_check AS ${sql}`);
  try {
    const execute = `EXECUTE plan_check${args.length ? `(${args.join(", ")})` : ""}`;
    const { rows } = await db.query(`EXPLAIN (VERBOSE, FORMAT JSON) ${execute}`);
    return rows[0]["QUERY PLAN"][0].Plan;
  } finally {
    await db.exec("DEALLOCATE plan_check; RESET plan_cache_mode");
  }
}

/** The most record::jsonb casts one plan node evaluates per row, in its filter and output. */
export function recordParses(plan) {
  return Math.max(
    ...nodes(plan).map((node) =>
      [node.Filter, ...(node.Output ?? []).map((text) => withoutChildOutputs(node, text))]
        .filter(Boolean)
        .reduce((sum, text) => sum + (text.match(/\.record\)::jsonb/g)?.length ?? 0), 0),
    ),
  );
}

// EXPLAIN prints a column a node takes from a child as the child's expression,
// so a node that passes a parsed value up (or formats it) would look like it
// parsed again. Remove the child outputs that contain a parse: those are
// references. A raw column such as r.record is kept, so parsing it counts.
function withoutChildOutputs(node, text) {
  const childOutputs = (node.Plans ?? [])
    .flatMap((child) => child.Output ?? [])
    .filter((output) => /\.record\)::jsonb/.test(output))
    .toSorted((a, b) => b.length - a.length);
  return childOutputs.reduce((remaining, output) => remaining.replaceAll(output, ""), text);
}

/**
 * Asserts facts about a handler query's plan (options as for queryPlan):
 * `indexes` it must use, `seqScan: false` for no sequential scan of
 * happyview_records, and `parsesOnce: true` for one record::jsonb cast per row.
 */
export async function assertPlan(db, source, params, expected) {
  const plan = await queryPlan(db, source, params, expected);
  const used = nodes(plan).map((node) => node["Index Name"]);
  const text = JSON.stringify(plan, null, 1);
  for (const index of expected.indexes ?? []) {
    assert.ok(used.includes(index), `expected ${index} in the plan:\n${text}`);
  }
  if (expected.seqScan === false) {
    const scans = nodes(plan).filter(
      (node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "happyview_records",
    );
    assert.equal(scans.length, 0, `expected no Seq Scan on happyview_records:\n${text}`);
  }
  if (expected.parsesOnce) {
    assert.ok(recordParses(plan) <= 1, `expected one record::jsonb per row:\n${text}`);
  }
  return plan;
}
