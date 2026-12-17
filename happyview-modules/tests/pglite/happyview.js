// Runs generated handlers on PGlite (in-process PostgreSQL) the way HappyView
// runs them: query parameters decoded and coerced as for an XRPC GET, and each
// db.raw answered by the database with HappyView's row conversion.
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { refSeedSql } from "../../tooling/seed.js";
import { seedSql } from "../fixtures/records.js";
import { DB_ERROR, runCases } from "../unit/list-cases/harness.js";

const migrations = new URL("../../../packages/record-validator/migrations/", import.meta.url);

/** The record validator's migration files in the order migrate applies them. */
export function migrationSources() {
  return readdirSync(migrations)
    .toSorted()
    .map((file) => readFileSync(new URL(file, migrations), "utf8"));
}

/** One record validator migration's contents, by file name. */
export function migrationSource(file) {
  return readFileSync(new URL(file, migrations), "utf8");
}

/**
 * An empty database with HappyView's tables and the record validator's
 * migrations, or the given migration file contents.
 */
export async function createDatabase(sources = migrationSources()) {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  await applyMigrations(db, sources);
  return db;
}

/** Applies the given migration file contents in order, as migrate does. */
export async function applyMigrations(db, sources) {
  // The validator's migrate applies files in order: a no-transaction file one
  // statement at a time, any other file whole, so a function body may contain
  // semicolons.
  for (const source of sources) {
    if (!source.startsWith("-- migrate:no-transaction")) {
      await db.exec(source); // NOSONAR: files run in order
      continue;
    }
    for (const statement of source.split(/;[ \t]*$/m)) {
      if (statement.trim()) await db.exec(statement); // NOSONAR: statements run in order
    }
  }
}

/**
 * Runs seed SQL files, then VACUUM ANALYZE as autovacuum would. Without the
 * vacuum, rows inserted after an index was built stay in the GIN pending list
 * and PostgreSQL avoids the trigram index.
 */
export async function loadSql(db, ...files) {
  for (const file of files) await db.exec(readFileSync(file, "utf8")); // NOSONAR: in order
  await db.exec("VACUUM ANALYZE");
}

/** Inserts fixture rows and their reference rows as the HTTP test seeder does. */
export async function seedRecords(db, rows) {
  const statements = [...seedSql(rows, { disposableTestTarget: true }), ...refSeedSql(rows)];
  for (const { sql, params } of statements) await db.query(sql, params); // NOSONAR: in order
}

/** Lists `{ uri, cid, collection }` rows as failing validation. */
export async function hideRecords(db, invalidRecords) {
  for (const { uri, cid, collection } of invalidRecords) {
    await db.query(
      "INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev) VALUES ($1, $2, $3, '[]', 'test')",
      [uri, cid, collection],
    );
  }
}

/**
 * HappyView's XRPC parameters: one value stays a string, a repeated key
 * becomes an array, and integer and boolean parameters are coerced by the
 * query Lexicon's declared type.
 */
export function queryParams(search, parameters) {
  const params = Object.fromEntries(
    [...new Set(search.keys())].map((key) => {
      const values = search.getAll(key);
      return [key, values.length === 1 ? values[0] : values];
    }),
  );
  for (const [key, { type }] of Object.entries(parameters?.properties ?? {})) {
    const value = params[key];
    if (type === "integer" && /^[+-]?\d+$/.test(value)) params[key] = Number(value);
    if (type === "boolean" && ["true", "1", "false", "0"].includes(value)) {
      params[key] = value === "true" || value === "1";
    }
  }
  return params;
}

/**
 * queryParams for a request written as an object: each array value becomes a
 * repeated key, and every value is sent as a string, as in a query string.
 */
export function xrpcParams(params, parameters) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of [value].flat()) search.append(key, String(item));
  }
  return queryParams(search, parameters);
}

// db.raw keeps text, int4/int8, float8 and boolean columns; anything else,
// including NULL, jsonb and numeric, reaches Lua as nil.
const STRING_TYPES = new Set([19, 25, 1042, 1043]);
const LUA_TYPES = new Set([...STRING_TYPES, 16, 20, 23, 701]);

function luaRow(row, fields) {
  return Object.fromEntries(
    fields
      .filter(({ name, dataTypeID }) => LUA_TYPES.has(dataTypeID) && row[name] !== null)
      .map(({ name }) => [name, row[name]]),
  );
}

async function answer(db, { sql, binds }) {
  try {
    const { rows, fields } = await db.query(sql, Array.isArray(binds) ? binds : []);
    return rows.map((row) => luaRow(row, fields));
  } catch (error) {
    return { error: `${DB_ERROR}${error.message}` };
  }
}

/**
 * Runs `{ name, params }` cases against one handler source and returns each
 * case's `{ calls, outcome }`. The handler reruns until the database has
 * answered every query it makes, so each query sees the real earlier rows.
 * `run` runs the Lua, by default runCases; pass a luaPool's run to run many at once.
 */
export async function runHandler(db, source, cases, scriptVariables, run = runCases) {
  const answers = cases.map(() => []);
  for (;;) {
    const records = await run(
      source,
      cases.map(({ name, params }, index) => ({ name, params, rowsByCall: answers[index] })),
      scriptVariables,
    );
    const pending = records.flatMap(({ calls }, index) => {
      const next = Array.isArray(calls) ? calls[answers[index].length] : undefined;
      return next ? [[index, next]] : [];
    });
    if (pending.length === 0) return records;
    for (const [index, call] of pending) answers[index].push(await answer(db, call)); // NOSONAR
  }
}
