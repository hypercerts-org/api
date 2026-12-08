import type { Pool, PoolClient } from "pg";
import type { ValidationIssue } from "./validate.js";

type Db = Pick<Pool, "query">;

export const TRIGGER_NAMES = [
  "hc_validation_notify_insert",
  "hc_validation_notify_update",
] as const;

/** A happyview_records row. */
export interface RecordRow {
  uri: string;
  cid: string;
  collection: string;
  record: string;
  indexedAt: string | null;
}

export interface Cursor {
  indexedAt: string;
  uri: string;
}

export interface InvalidResult {
  uri: string;
  cid: string;
  collection: string;
  errors: ValidationIssue[];
}

export interface WriteBatch {
  invalid: InvalidResult[];
  /** URIs whose current record validates; any stored failure is removed. */
  validUris: string[];
  /** Poll progress for one collection, written in the same transaction as the results. */
  cursor?: { collection: string; position: Cursor };
}

interface RawRow {
  uri: string;
  cid: string;
  collection: string;
  record: string;
  indexed_at: string | null;
}

const ROW_COLUMNS = "r.uri, r.cid, r.collection, r.record, r.indexed_at";

function toRow(r: RawRow): RecordRow {
  return {
    uri: r.uri,
    cid: r.cid,
    collection: r.collection,
    record: r.record,
    indexedAt: r.indexed_at,
  };
}

export async function fetchRowsByUri(db: Db, uris: string[]): Promise<RecordRow[]> {
  const res = await db.query<RawRow>(
    `SELECT ${ROW_COLUMNS}
       FROM happyview_records r
      WHERE r.uri = ANY($1::text[])`,
    [uris],
  );
  return res.rows.map(toRow);
}

/**
 * Next page of one collection in (indexed_at, uri) order, strictly after `after`.
 * The `indexed_at >=` term lets PostgreSQL use the (collection, indexed_at) index;
 * the row comparison then settles ties. Comparisons are on the raw text column,
 * the same ordering that index uses.
 */
export async function fetchPage(
  db: Db,
  collection: string,
  after: Cursor,
  limit: number,
): Promise<RecordRow[]> {
  const res = await db.query<RawRow>(
    `SELECT ${ROW_COLUMNS}
       FROM happyview_records r
      WHERE r.collection = $1
        AND r.indexed_at >= $2
        AND (r.indexed_at, r.uri) > ($2, $3)
      ORDER BY r.indexed_at, r.uri
      LIMIT $4`,
    [collection, after.indexedAt, after.uri, limit],
  );
  return res.rows.map(toRow);
}

export async function readCursors(db: Db): Promise<Map<string, Cursor>> {
  const res = await db.query<{ collection: string; indexed_at: string; uri: string }>(
    "SELECT collection, indexed_at, uri FROM hc_validation.cursor",
  );
  return new Map(res.rows.map((r) => [r.collection, { indexedAt: r.indexed_at, uri: r.uri }]));
}

/** Drops cursors written under another lexicon version, so those collections are re-checked from zero. */
export async function resetStaleCursors(db: Db, lexiconRev: string): Promise<number> {
  const res = await db.query("DELETE FROM hc_validation.cursor WHERE lexicon_rev <> $1", [
    lexiconRev,
  ]);
  return res.rowCount ?? 0;
}

/** Thrown instead of writing once this worker no longer owns the advisory lock. */
export class LockLostError extends Error {
  constructor() {
    super("worker lock lost; refusing to write validation results");
    this.name = "LockLostError";
  }
}

/**
 * Writes one batch of results and optional cursor progress atomically.
 * `mayWrite` is checked right before COMMIT; when it returns false the batch is rolled back.
 */
export async function writeBatch(
  pool: Pool,
  lexiconRev: string,
  batch: WriteBatch,
  mayWrite: () => boolean = () => true,
): Promise<void> {
  if (batch.invalid.length === 0 && batch.validUris.length === 0 && !batch.cursor) return;
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    if (batch.invalid.length > 0) {
      await client.query(
        `INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev, checked_at)
         SELECT t.uri, t.cid, t.collection, t.errors::jsonb, $5, now()
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS t(uri, cid, collection, errors)
         ON CONFLICT (uri) DO UPDATE
            SET cid = EXCLUDED.cid,
                collection = EXCLUDED.collection,
                errors = EXCLUDED.errors,
                lexicon_rev = EXCLUDED.lexicon_rev,
                checked_at = EXCLUDED.checked_at`,
        [
          batch.invalid.map((r) => r.uri),
          batch.invalid.map((r) => r.cid),
          batch.invalid.map((r) => r.collection),
          batch.invalid.map((r) => JSON.stringify(r.errors)),
          lexiconRev,
        ],
      );
    }
    if (batch.validUris.length > 0) {
      await client.query("DELETE FROM hc_validation.invalid_records WHERE uri = ANY($1::text[])", [
        batch.validUris,
      ]);
    }
    if (batch.cursor) {
      // Never move backwards: a poll restarts a little before its cursor (overlap).
      await client.query(
        `INSERT INTO hc_validation.cursor AS c (collection, indexed_at, uri, lexicon_rev, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (collection) DO UPDATE
            SET indexed_at = EXCLUDED.indexed_at, uri = EXCLUDED.uri,
                lexicon_rev = EXCLUDED.lexicon_rev, updated_at = now()
          WHERE (c.indexed_at, c.uri) < (EXCLUDED.indexed_at, EXCLUDED.uri)`,
        [
          batch.cursor.collection,
          batch.cursor.position.indexedAt,
          batch.cursor.position.uri,
          lexiconRev,
        ],
      );
    }
    if (!mayWrite()) throw new LockLostError();
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Removes failure rows whose record no longer exists in happyview_records. */
export async function deleteOrphans(db: Db): Promise<number> {
  const res = await db.query(
    `DELETE FROM hc_validation.invalid_records i
      WHERE NOT EXISTS (SELECT 1 FROM happyview_records r WHERE r.uri = i.uri)`,
  );
  return res.rowCount ?? 0;
}

export async function missingTriggers(db: Db): Promise<string[]> {
  const res = await db.query<{ tgname: string }>(
    `SELECT tgname FROM pg_trigger
      WHERE tgrelid = to_regclass('happyview_records')
        AND tgname = ANY($1::text[])
        AND tgenabled <> 'D'
        AND NOT tgisinternal`,
    [TRIGGER_NAMES],
  );
  const present = new Set(res.rows.map((r) => r.tgname));
  return TRIGGER_NAMES.filter((n) => !present.has(n));
}
