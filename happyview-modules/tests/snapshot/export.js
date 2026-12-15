// Copies the tables the API reads from a HappyView database into CSV files, in
// one read-only, repeatable-read transaction so the tables agree. Only record,
// reference and validation rows are copied: no sessions, tokens or logs.
//
//   SNAPSHOT_DATABASE_URL=postgres://... pnpm snapshot:export --out <dir>
import assert from "node:assert/strict";
import { once } from "node:events";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { csvLine, SNAPSHOT_TABLES } from "./snapshot.js";

const { values } = parseArgs({ options: { out: { type: "string" } } });
assert.ok(values.out, "Usage: SNAPSHOT_DATABASE_URL=... pnpm snapshot:export --out <dir>");
const url = process.env.SNAPSHOT_DATABASE_URL?.trim();
assert.ok(url, "Set SNAPSHOT_DATABASE_URL to a read-only postgres:// URL for the source database.");

const BATCH = 5000;
mkdirSync(values.out, { recursive: true });
// Read-only twice over: the session defaults to read-only transactions, and
// the export runs in a READ ONLY transaction. Writes fail in either case.
const client = new pg.Client({
  connectionString: url,
  application_name: "hypercerts-snapshot",
  options: "-c default_transaction_read_only=on -c statement_timeout=120000",
});
await client.connect();
const { rows: readOnly } = await client.query("SHOW default_transaction_read_only");
if (readOnly[0].default_transaction_read_only !== "on") {
  await client.end();
  throw new Error("The session is not read-only; refusing to export.");
}
const counts = {};
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows: inTransaction } = await client.query("SHOW transaction_read_only");
  assert.equal(inTransaction[0].transaction_read_only, "on", "The transaction is not read-only.");
  for (const table of SNAPSHOT_TABLES) {
    const out = createWriteStream(path.join(values.out, table.file));
    let after = null;
    let count = 0;
    // Keyset pages over the primary key, inside the one snapshot.
    for (;;) {
      const { rows } = await client.query(table.page(after !== null), [...(after ?? []), BATCH]);
      for (const row of rows) {
        if (!out.write(csvLine(table.columns.map((column) => row[column]))))
          await once(out, "drain");
      }
      count += rows.length;
      if (rows.length < BATCH) break;
      const last = rows.at(-1);
      after = table.key.map((column) => last[column]);
    }
    out.end();
    await once(out, "finish");
    counts[table.name] = count;
    process.stdout.write(`${table.name}: ${count} rows\n`);
  }
  const { rows: version } = await client.query("SELECT current_setting('server_version') AS v");
  const migrations = await client
    .query("SELECT name FROM hc_validation.migrations ORDER BY name")
    .then(({ rows }) => rows.map(({ name }) => name))
    .catch(() => null);
  await client.query("COMMIT");
  writeFileSync(
    path.join(values.out, "meta.json"),
    `${JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        serverVersion: version[0].v,
        appliedMigrations: migrations,
        counts,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await client.end();
}
process.stdout.write(`Snapshot written to ${values.out}\n`);
