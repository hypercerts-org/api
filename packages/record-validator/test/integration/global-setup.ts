import { spawnSync } from "node:child_process";
import path from "node:path";
import pg from "pg";
import {
  assertTaskOwnedDatabase,
  RUNTIME_ROLE,
  runtimeDatabaseUrl,
  testDatabaseUrl,
} from "./test-db.js";

/** HappyView's happyview_records as its migrations leave it (after the table prefix rename). */
const HAPPYVIEW_RECORDS = `
CREATE TABLE IF NOT EXISTS happyview_records (
  uri        TEXT PRIMARY KEY,
  did        TEXT NOT NULL,
  collection TEXT NOT NULL,
  rkey       TEXT NOT NULL,
  record     TEXT NOT NULL,
  cid        TEXT NOT NULL,
  indexed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_collection_indexed_at
  ON happyview_records (collection, indexed_at DESC);
`;

/** Verifies the database is task-owned, creates the HappyView table and the runtime role, then runs the real `migrate` entry (twice: the second run must be a no-op). */
export default async function setup(): Promise<void> {
  const url = testDatabaseUrl();
  await assertTaskOwnedDatabase(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(HAPPYVIEW_RECORDS);
  // The worker runs as a plain role; migrate (as the owner) grants it only what it needs.
  const password = new URL(runtimeDatabaseUrl()).password;
  await client.query(`CREATE ROLE ${RUNTIME_ROLE} LOGIN PASSWORD '${password}'`);
  await client.end();

  const entry = path.join(import.meta.dirname, "..", "..", "dist", "migrate.js");
  const env = {
    ...process.env,
    MIGRATE_DATABASE_URL: url,
    DATABASE_URL: runtimeDatabaseUrl(),
    RUNTIME_DB_ROLE: RUNTIME_ROLE,
  };
  for (const expected of ["migrations complete", "migrations complete"]) {
    const res = spawnSync(process.execPath, [entry], { env, encoding: "utf8" });
    if (res.status !== 0 || !res.stdout.includes(expected)) {
      throw new Error(
        `dist/migrate.js failed (run \`pnpm build\` first):\n${res.stdout}\n${res.stderr}`,
      );
    }
  }
}
