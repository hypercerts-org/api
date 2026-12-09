import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { overlapStart } from "./indexed-at.js";
import type { LexiconSet } from "./lexicons.js";
import { errorFields, type Logger } from "./log.js";
import {
  type Cursor,
  deleteOrphans,
  fetchPage,
  fetchRowsByUri,
  type InvalidResult,
  type LockedWriter,
  LockLostError,
  type RecordRow,
  readCursors,
  resetStaleCursors,
  writeBatch,
} from "./store.js";
import { checkRecord } from "./validate.js";

export interface Stats {
  checked: number;
  invalid: number;
  valid: number;
  skipped: number;
  unknownCollection: number;
}

const emptyStats = (): Stats => ({
  checked: 0,
  invalid: 0,
  valid: 0,
  skipped: 0,
  unknownCollection: 0,
});

const RECENT_LIMIT = 50_000;

/**
 * Validates records and writes failures. Notification flushes and poll passes
 * share one queue so two writers never race on the same uri.
 */
export class Processor {
  /**
   * uri -> sha256(record text) validated in this process under the current
   * lexicon version. Keyed on content, not cid: some HappyView write paths change
   * `record` without changing cid or indexed_at. Valid records leave no row, so
   * this is the only way to know one was already checked; it only short-cuts the
   * poll's overlap re-reads. A restart simply re-validates.
   */
  private readonly recent = new Map<string, string>();
  private readonly warnedCollections = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly pool: Pool,
    private readonly lexicons: LexiconSet,
    private readonly log: Logger,
    private readonly opts: { batchSize: number; overlapMs: number },
    /** All writes go through the lock-owning connection; queued jobs fail once it is gone. */
    private readonly writer: LockedWriter,
  ) {}

  /** Forgets what was validated; another worker may have changed results since. */
  clearCache(): void {
    this.recent.clear();
  }

  /** Runs `fn` after everything queued before it, whether or not earlier work failed. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const guarded = () => {
      this.writer.connection(); // throws LockLostError when the lock is gone
      return fn();
    };
    const run = this.queue.then(guarded, guarded);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Drops cursors from another lexicon version so those collections are re-checked from zero. */
  resetStaleCursors(): Promise<number> {
    return this.serial(() => resetStaleCursors(this.writer.connection(), this.lexicons.rev));
  }

  /** Removes failure rows whose record no longer exists. */
  deleteOrphans(): Promise<number> {
    return this.serial(() => deleteOrphans(this.writer.connection()));
  }

  /** Resolves once everything queued so far has finished. */
  idle(): Promise<void> {
    return this.queue.then(
      () => {},
      () => {},
    );
  }

  /** Re-reads each uri (the notification may be stale) and validates its current content. */
  processUris(uris: string[]): Promise<Stats> {
    return this.serial(async () => {
      const total = emptyStats();
      for (let i = 0; i < uris.length; i += this.opts.batchSize) {
        // Sequential on purpose: one serial-queue job; batches share the pool and the totals.
        const batch = uris.slice(i, i + this.opts.batchSize);
        const rows = await fetchRowsByUri(this.pool, batch); // NOSONAR
        add(total, await this.checkAndWrite(rows, false)); // NOSONAR
      }
      return total;
    });
  }

  /**
   * One pass over every validated collection, from each stored cursor (minus overlap) to the end.
   * Each page (read, validate, write) is its own queue job, so notification batches queued
   * meanwhile run between pages instead of waiting for the whole pass.
   */
  async poll(): Promise<Stats> {
    const total = emptyStats();
    const cursors = await this.serial(() => readCursors(this.pool));
    for (const collection of this.lexicons.schemas.keys()) {
      const stored = cursors.get(collection);
      let after: Cursor = stored
        ? { indexedAt: overlapStart(stored.indexedAt, this.opts.overlapMs), uri: "" }
        : { indexedAt: "", uri: "" };
      for (;;) {
        const from = after;
        // Sequential on purpose: keeps cursor writes ordered and DB load to one page at a time.
        const page = await this.serial(() => this.pollPage(collection, from, stored !== undefined)); // NOSONAR
        add(total, page.stats);
        if (!page.next) break;
        after = page.next;
      }
    }
    return total;
  }

  /** Validates and writes the page after `after`; `next` is set when more may follow. */
  private async pollPage(
    collection: string,
    after: Cursor,
    useRecent: boolean,
  ): Promise<{ stats: Stats; next?: Cursor }> {
    const rows = await fetchPage(this.pool, collection, after, this.opts.batchSize);
    const last = rows.at(-1);
    if (!last) return { stats: emptyStats() };
    // Rows read again inside the overlap were already checked; a cursor reset
    // (no stored cursor) must not skip anything.
    const position: Cursor = { indexedAt: last.indexedAt ?? "", uri: last.uri };
    const stats = await this.checkAndWrite(rows, useRecent, { collection, position });
    return rows.length < this.opts.batchSize ? { stats } : { stats, next: position };
  }

  private async checkAndWrite(
    rows: RecordRow[],
    useRecent: boolean,
    cursor?: { collection: string; position: Cursor },
  ): Promise<Stats> {
    const stats = emptyStats();
    const invalid: InvalidResult[] = [];
    const validUris: string[] = [];
    const checked: [string, string][] = [];

    for (const row of rows) {
      const hash = contentHash(row.record);
      if (useRecent && this.recent.get(row.uri) === hash) {
        stats.skipped++;
        continue;
      }
      const result = checkRecord(this.lexicons, row.collection, row.record);
      if (result.status === "unknown-collection") {
        stats.unknownCollection++;
        this.warnUnknownCollection(row.collection);
        continue;
      }
      stats.checked++;
      checked.push([row.uri, hash]);
      if (result.status === "valid") {
        stats.valid++;
        validUris.push(row.uri);
      } else {
        stats.invalid++;
        invalid.push(invalidResult(row, result.errors));
      }
    }

    try {
      const fallbacks = await writeBatch(this.writer.connection(), this.lexicons.rev, {
        invalid,
        validUris,
        ...(cursor && { cursor }),
      });
      if (fallbacks.length > 0) {
        this.log.warn("stored a generic error because the database refused the error details", {
          uris: fallbacks.slice(0, 10),
          count: fallbacks.length,
        });
      }
    } catch (err) {
      if (err instanceof LockLostError) throw err;
      this.log.error("failed to write validation results", errorFields(err));
      throw err;
    }
    for (const [uri, hash] of checked) this.remember(uri, hash);
    return stats;
  }

  private warnUnknownCollection(collection: string): void {
    if (this.warnedCollections.has(collection)) return;
    this.warnedCollections.add(collection);
    this.log.warn("no lexicon for collection; records are not validated", {
      collection,
      lexiconRev: this.lexicons.rev,
    });
  }

  private remember(uri: string, hash: string): void {
    this.recent.delete(uri);
    this.recent.set(uri, hash);
    if (this.recent.size > RECENT_LIMIT) {
      const oldest = this.recent.keys().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
  }
}

function invalidResult(row: RecordRow, errors: InvalidResult["errors"]): InvalidResult {
  return { uri: row.uri, cid: row.cid, collection: row.collection, errors };
}

function contentHash(record: string): string {
  return createHash("sha256").update(record).digest("base64");
}

function add(into: Stats, from: Stats): void {
  into.checked += from.checked;
  into.invalid += from.invalid;
  into.valid += from.valid;
  into.skipped += from.skipped;
  into.unknownCollection += from.unknownCollection;
}
