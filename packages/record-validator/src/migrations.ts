import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "./log.js";

export const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "migrations");
export const TRIGGERS_SQL = path.join(import.meta.dirname, "..", "sql", "triggers.sql");

/** Serialises concurrent migrators (two deploys, a developer and CI). */
const MIGRATION_LOCK_KEY = 7_345_001;

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Applies migrations/*.sql in filename order. Each file runs in its own
 * transaction together with its tracking row, so a failed migration leaves
 * nothing behind. An applied file whose contents changed is an error: write a
 * new migration instead of editing an old one.
 */
export async function runMigrations(
  pool: Pool,
  log: Logger,
  dir: string = MIGRATIONS_DIR,
): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const client = await pool.connect();
  const result: MigrationResult = { applied: [], skipped: [] };
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query("CREATE SCHEMA IF NOT EXISTS hc_validation");
    await client.query(`CREATE TABLE IF NOT EXISTS hc_validation.migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = new Map(
      (
        await client.query<{ name: string; checksum: string }>(
          "SELECT name, checksum FROM hc_validation.migrations",
        )
      ).rows.map((r) => [r.name, r.checksum]),
    );

    // Reads are independent; the file count is small and bounded.
    const contents = await Promise.all(files.map((name) => readFile(path.join(dir, name), "utf8")));

    for (const [index, name] of files.entries()) {
      const sql = contents[index] as string;
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = done.get(name);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(
            `Migration ${name} was already applied but its contents have changed. Do not edit applied migrations; restore the original file and add a new migration instead.`,
          );
        }
        result.skipped.push(name);
        continue;
      }
      // Strictly sequential: filename order, on the one client that holds the advisory lock.
      await applyMigration(client, name, sql, checksum); // NOSONAR
      log.info("migration applied", { name });
      result.applied.push(name);
    }
    await ensureTriggers(client, log);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
  }
  return result;
}

/** Runs one migration and its tracking row in a single transaction. */
async function applyMigration(
  client: PoolClient,
  name: string,
  sql: string,
  checksum: string,
): Promise<void> {
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("INSERT INTO hc_validation.migrations (name, checksum) VALUES ($1, $2)", [
      name,
      checksum,
    ]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(`Migration ${name} failed and was rolled back: ${(err as Error).message}`, {
      cause: err,
    });
  }
}

/** Installs the NOTIFY function and the two triggers on happyview_records (idempotent). */
async function ensureTriggers(client: PoolClient, log: Logger): Promise<void> {
  const sql = await readFile(TRIGGERS_SQL, "utf8");
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(
      `Installing the notification triggers failed and was rolled back: ${(err as Error).message}`,
      {
        cause: err,
      },
    );
  }
  log.info("notification triggers ensured");
}
