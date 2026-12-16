import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "./log.js";

export const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "migrations");
export const TRIGGERS_SQL = path.join(import.meta.dirname, "..", "sql", "triggers.sql");

/** Serialises concurrent migrators (two deploys, a developer and CI). */
const MIGRATION_LOCK_KEY = 7_345_001;

/**
 * First line of a migration that must run outside a transaction, such as
 * `CREATE INDEX CONCURRENTLY`, which builds an index without blocking writes.
 */
export const NO_TRANSACTION_MARKER = "-- migrate:no-transaction";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Applies migrations/*.sql in filename order. Each file runs in its own
 * transaction together with its tracking row, so a failed migration leaves
 * nothing behind. A file that starts with NO_TRANSACTION_MARKER runs one
 * statement at a time instead and is tracked only once every statement has
 * succeeded; see applyWithoutTransaction. An applied file whose contents
 * changed is an error: write a new migration instead of editing an old one.
 */
export async function runMigrations(
  pool: Pool,
  log: Logger,
  { dir = MIGRATIONS_DIR, runtimeRole }: { dir?: string; runtimeRole?: string | undefined } = {},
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
      if (isNoTransaction(sql))
        await applyWithoutTransaction(client, name, sql, checksum); // NOSONAR
      else await applyMigration(client, name, sql, checksum); // NOSONAR
      log.info("migration applied", { name });
      result.applied.push(name);
    }
    await ensureTriggers(client, log);
    if (runtimeRole) await grantRuntimeAccess(client, runtimeRole, log);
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

/** True when the migration's first line is NO_TRANSACTION_MARKER. */
export function isNoTransaction(sql: string): boolean {
  return sql.split("\n", 1)[0]?.trim() === NO_TRANSACTION_MARKER;
}

/**
 * Splits a no-transaction migration into statements. A statement ends with a
 * semicolon at the end of a line; full-line `--` comments are dropped. Such a
 * migration must not contain a semicolon anywhere else.
 */
export function splitStatements(sql: string): string[] {
  const code = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const statements = code
    .split(/;[ \t]*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  if (statements.some((statement) => statement.includes(";"))) {
    throw new Error("A no-transaction migration may only use a semicolon to end a line.");
  }
  return statements;
}

/** The index a `CREATE INDEX CONCURRENTLY IF NOT EXISTS` statement builds, if it is one. */
export function concurrentIndexName(statement: string): string | undefined {
  return /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+([\w.]+)/i.exec(
    statement,
  )?.[1];
}

/**
 * Runs a no-transaction migration statement by statement, then records it.
 * Its statements must be safe to repeat (IF NOT EXISTS), because a failure
 * leaves the earlier ones applied and the next migrate runs the file again.
 * A failed concurrent build leaves an invalid index that IF NOT EXISTS would
 * skip, so such an index is dropped before its statement runs.
 */
async function applyWithoutTransaction(
  client: PoolClient,
  name: string,
  sql: string,
  checksum: string,
): Promise<void> {
  try {
    // Strictly sequential: each statement on the one client that holds the advisory lock.
    for (const statement of splitStatements(sql)) {
      const index = concurrentIndexName(statement);
      if (index) await dropInvalidIndex(client, index); // NOSONAR
      await client.query(statement); // NOSONAR
    }
    await client.query("INSERT INTO hc_validation.migrations (name, checksum) VALUES ($1, $2)", [
      name,
      checksum,
    ]);
  } catch (err) {
    throw new Error(
      `Migration ${name} failed. It runs outside a transaction, so statements before the failure stay applied; the next migrate runs it again: ${(err as Error).message}`,
      { cause: err },
    );
  }
}

/** Drops the named index if an interrupted concurrent build left it invalid. */
async function dropInvalidIndex(client: PoolClient, index: string): Promise<void> {
  const { rowCount } = await client.query(
    "SELECT 1 FROM pg_index WHERE indexrelid = to_regclass($1) AND NOT indisvalid",
    [index],
  );
  if (rowCount) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index}`);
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

/**
 * Gives the worker's role exactly what it uses: read happyview_records, and full rights on
 * its own two tables. Nothing else (not the migrations table, not HappyView's other
 * tables). Idempotent; runs on every migrate.
 */
async function grantRuntimeAccess(client: PoolClient, role: string, log: Logger): Promise<void> {
  const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
  if (exists.rowCount === 0) {
    throw new Error(
      `RUNTIME_DB_ROLE=${JSON.stringify(role)} is not a PostgreSQL role. Create it first (CREATE ROLE ... LOGIN PASSWORD ...) or fix the name.`,
    );
  }
  const r = client.escapeIdentifier(role);
  try {
    await client.query("BEGIN");
    await client.query(`GRANT USAGE ON SCHEMA hc_validation TO ${r}`);
    await client.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON hc_validation.invalid_records, hc_validation.cursor TO ${r}`,
    );
    await client.query(`GRANT SELECT ON happyview_records TO ${r}`);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(
      `Granting access to ${role} failed and was rolled back: ${(err as Error).message}`,
      {
        cause: err,
      },
    );
  }
  log.info("runtime role granted access", { role });
}
