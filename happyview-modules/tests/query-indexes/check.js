// Opt-in PostgreSQL plan check. Never connect to a configured application database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { runCases } from "../unit/list-golden/harness.js";

const did = "did:plc:s1";
const uri = `at://${did}/org.hypercerts.collection/1`;
const cases = {
  listBadgeAwards: [
    [{ subjects: [did] }, "award_subject_string", "award_subject_did"],
    [{ subjects: [uri] }, "award_subject_uri"],
    [{ badgeUris: ["at://did:plc:i/app.certified.badge.definition/1"] }, "award_badge_uri"],
    [{ subjects: [did, uri], includeTotal: "true" }, "award_subject_uri"],
  ],
  listBadgeResponses: [
    [{ badgeAward: "at://did:plc:i/app.certified.badge.award/1" }, "response_award_uri"],
  ],
  listReceipts: [
    [{ from: [did] }, "receipt_from_did"],
    [{ from: [uri] }, "receipt_from_uri"],
    [{ to: [did] }, "receipt_to_did"],
    [{ to: [uri] }, "receipt_to_uri"],
    [{ from: [did, uri], includeTotal: "true" }, "receipt_from_did", "receipt_from_uri"],
    [{ forUris: [uri] }, "receipt_for_uri"],
    [{ transactionIds: ["tx1", "tx2"] }, "receipt_transaction"],
  ],
};

function read(file) {
  return readFileSync(new URL(file, import.meta.url), "utf8");
}

function capture(endpoint, [params, ...indexes]) {
  const name = `${endpoint} ${JSON.stringify(params)}`;
  const rows = params.includeTotal ? [{ total_count: 0 }] : [];
  const [record] = runCases(read(`../../lua/endpoints/${endpoint}.lua`), [{ name, params, rows }]);
  assert.ifError(record.outcome.error);
  assert.equal(record.calls.length, 1, name);
  return { name, indexes, ...record.calls[0] };
}

async function measure(client, { sql, binds }) {
  // EXPLAIN of an unprepared statement can still plan with parameter values.
  await client.query(`PREPARE lookup AS ${sql}`);
  const args = binds.map((value) => pg.escapeLiteral(String(value))).join(", ");
  const execute = `EXECUTE lookup(${args})`;
  const { rows } = await client.query(execute);
  const explain = await client.query(
    `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ${execute}`,
  );
  await client.query("DEALLOCATE lookup");
  const plan = explain.rows[0]["QUERY PLAN"][0];
  function indexes(node) {
    return [node["Index Name"], ...(node.Plans ?? []).flatMap(indexes)].filter(Boolean);
  }
  return { rows, indexes: indexes(plan.Plan), ms: plan["Execution Time"] };
}

async function check(client) {
  await client.query(read("fixtures.sql"));
  await client.query("SET plan_cache_mode = force_generic_plan");
  const queries = Object.entries(cases).flatMap(([endpoint, filters]) =>
    filters.map((filter) => capture(endpoint, filter)),
  );
  for (const query of queries) {
    query.before = await measure(client, query);
    assert.ok(query.before.rows[0]?.uri, query.name);
  }
  function apply(file) {
    execFileSync(
      "psql",
      ["-Xq", "-v", "ON_ERROR_STOP=1", "-h", directory, "-U", "postgres", "-d", "postgres"],
      { input: read(`../../sql/${file}.sql`), env: { PATH: process.env.PATH } },
    );
  }
  apply("query-indexes");
  for (const query of queries) {
    const after = await measure(client, query);
    assert.deepEqual(after.rows, query.before.rows, query.name);
    for (const index of query.indexes) {
      assert.ok(
        after.indexes.includes(`hc_${index}`),
        `${query.name}: expected hc_${index}, got ${after.indexes.join(", ")}`,
      );
    }
    process.stdout.write(`${query.name}: ${query.before.ms} -> ${after.ms} ms\n`);
  }
  apply("drop-query-indexes");
  const remaining = await client.query(
    String.raw`SELECT indexname FROM pg_indexes WHERE tablename = 'happyview_records' AND indexname LIKE 'hc\_%'`,
  );
  assert.deepEqual(remaining.rows, []);
}

const directory = mkdtempSync(join(tmpdir(), "hc-plans-"));
function run(program, ...args) {
  execFileSync(program, ["-D", directory, ...args], { env: { PATH: process.env.PATH } });
}
try {
  run("initdb", "-U", "postgres", "-A", "trust", "--no-sync", "--locale=C", "--encoding=UTF8");
  run("pg_ctl", "-l", join(directory, "server.log"), "-o", "-k . -c listen_addresses=''", "start");
  try {
    const client = new pg.Client({
      host: directory,
      port: 5432,
      user: "postgres",
      database: "postgres",
      ssl: false,
    });
    await client.connect();
    try {
      await check(client);
    } finally {
      await client.end();
    }
  } finally {
    run("pg_ctl", "-m", "fast", "stop");
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
