// A snapshot of the tables the API reads, as CSV files, and how to load it into
// PGlite with a given set of record validator migrations.
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { applyMigrations } from "../pglite/happyview.js";

function keysetPage(table, columns, key) {
  return (more) => {
    const where = more
      ? `WHERE (${key.join(", ")}) > (${key.map((_, index) => `$${index + 1}`).join(", ")})`
      : "";
    const limit = `$${more ? key.length + 1 : 1}`;
    return `SELECT ${columns.join(", ")} FROM ${table} ${where} ORDER BY ${key.join(", ")} LIMIT ${limit}`;
  };
}

function snapshotTable(name, columns, key, selected = columns) {
  return { name, file: `${name}.csv`, columns, key, page: keysetPage(name, selected, key) };
}

/** The copied tables, their columns in CSV order, and their primary keys. */
export const SNAPSHOT_TABLES = [
  snapshotTable(
    "happyview_records",
    ["uri", "did", "collection", "rkey", "record", "cid", "indexed_at", "created_at"],
    ["uri"],
  ),
  snapshotTable(
    "happyview_record_refs",
    ["source_uri", "target_uri", "collection"],
    ["source_uri", "target_uri"],
  ),
  snapshotTable(
    "hc_validation.invalid_records",
    ["uri", "cid", "collection", "errors", "lexicon_rev", "checked_at"],
    ["uri"],
    [
      "uri",
      "cid",
      "collection",
      "errors::text AS errors",
      "lexicon_rev",
      "checked_at::text AS checked_at",
    ],
  ),
];

/** One CSV line: NULL is an empty unquoted field, every value is quoted. */
export function csvLine(values) {
  return `${values.map((value) => (value === null || value === undefined ? "" : `"${String(value).replaceAll('"', '""')}"`)).join(",")}\n`;
}

/**
 * A PGlite database with HappyView's tables, the snapshot's rows and the given
 * migration sources. The first migration creates the validation tables before
 * the rows load; the rest build their indexes on the loaded rows, as a deploy
 * builds them on an existing database.
 */
export async function loadSnapshot(dir, migrationSources) {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(readFileSync(new URL("../pglite/schema.sql", import.meta.url), "utf8"));
  await applyMigrations(db, migrationSources.slice(0, 1));
  for (const table of SNAPSHOT_TABLES) {
    const blob = new Blob([readFileSync(path.join(dir, table.file))]);
    await db.query(
      `COPY ${table.name} (${table.columns.join(", ")}) FROM '/dev/blob' WITH (FORMAT csv)`,
      [],
      { blob },
    );
  }
  await applyMigrations(db, migrationSources.slice(1));
  await db.exec("VACUUM ANALYZE");
  return db;
}
