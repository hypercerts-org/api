import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../../src/config.js";
import { type LexiconSet, loadLexicons } from "../../src/lexicons.js";
import { silentLogger } from "../../src/log.js";
import { NO_TRANSACTION_MARKER, runMigrations } from "../../src/migrations.js";
import { NOTIFY_CHANNEL } from "../../src/payload.js";
import { Processor } from "../../src/processor.js";
import { Runtime, WORKER_LOCK_KEY } from "../../src/runtime.js";
import { LockLostError, missingTriggers, writeBatch } from "../../src/store.js";
import { RUNTIME_ROLE, runtimeDatabaseUrl, testDatabaseUrl } from "./test-db.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const validRecord = {
  $type: ACTIVITY,
  title: "Planted trees",
  shortDescription: "We planted trees",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const invalidRecord = { $type: ACTIVITY, title: "No description" };

const config = (): Config => ({
  databaseUrl: runtimeDatabaseUrl(),
  pollIntervalMs: 60_000,
  pollOverlapMs: 60_000,
  batchSize: 50,
  logLevel: "error",
  port: 0,
});

let admin: pg.Pool;
let lexicons: LexiconSet;
let runtime: Runtime | undefined;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: testDatabaseUrl(), max: 3 });
  lexicons = await loadLexicons();
});
afterAll(async () => {
  await admin.end();
});
beforeEach(async () => {
  await admin.query(
    "TRUNCATE happyview_records, hc_validation.invalid_records, hc_validation.cursor",
  );
});
afterEach(async () => {
  await runtime?.stop();
  runtime = undefined;
});

/** Mirrors HappyView's upserts. Firehose writes bump indexed_at; `keepIndexedAt` mimics save_local, which does not. */
async function upsert(
  collection: string,
  rkey: string,
  record: object,
  cid: string,
  { keepIndexedAt = false } = {},
): Promise<string> {
  const uri = `at://did:plc:test/${collection}/${rkey}`;
  const now = new Date().toISOString().replace("Z", "+00:00");
  await admin.query(
    `INSERT INTO happyview_records (uri, did, collection, rkey, record, cid, indexed_at, created_at)
     VALUES ($1, 'did:plc:test', $2, $3, $4, $5, $6, $6)
     ON CONFLICT (uri) DO UPDATE SET record = EXCLUDED.record, cid = EXCLUDED.cid,
                   indexed_at = CASE WHEN $7::boolean THEN happyview_records.indexed_at ELSE $6 END`,
    [uri, collection, rkey, JSON.stringify(record), cid, now, keepIndexedAt],
  );
  return uri;
}

const failureFor = async (uri: string) =>
  (
    await admin.query(
      "SELECT cid, errors, lexicon_rev FROM hc_validation.invalid_records WHERE uri = $1",
      [uri],
    )
  ).rows[0];

async function eventually<T>(
  fn: () => Promise<T | undefined | false>,
  what: string,
  ms = 8_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Starts a worker and waits until its first poll finished and the listener is attached. */
async function startWorker(): Promise<Runtime> {
  runtime = new Runtime(
    new pg.Pool({ connectionString: runtimeDatabaseUrl(), max: 4 }),
    config(),
    lexicons,
    silentLogger,
  );
  await runtime.start();
  const started = runtime;
  await eventually(async () => {
    const h = started.health();
    return h.role === "active" && h.listener.connected && h.poll.lagMs !== null;
  }, "worker to start");
  return started;
}

describe("record validator", () => {
  it("lets the worker's role read happyview_records and write only its own tables", async () => {
    const worker = new pg.Pool({ connectionString: runtimeDatabaseUrl(), max: 1 });
    try {
      await worker.query("SELECT 1 FROM happyview_records LIMIT 1");
      await worker.query("SELECT 1 FROM hc_validation.cursor LIMIT 1");
      for (const sql of [
        "DELETE FROM happyview_records",
        "SELECT 1 FROM hc_validation.migrations",
        "CREATE TABLE hc_validation.extra (x int)",
        "CREATE TABLE public.extra (x int)",
        "DROP TRIGGER hc_validation_notify_insert ON happyview_records",
      ]) {
        await expect(worker.query(sql), sql).rejects.toThrow(/permission denied|must be owner/);
      }
    } finally {
      await worker.end();
    }
  });

  it("does not expose database error text on /health", async () => {
    const worker = await startWorker();
    await admin.query(`REVOKE SELECT ON happyview_records FROM ${RUNTIME_ROLE}`);
    try {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE query LIKE 'LISTEN ${NOTIFY_CHANNEL}%' AND pid <> pg_backend_pid()`,
      ); // the reconnect triggers an immediate poll, which now fails
      const lastError = await eventually(
        async () => worker.health().poll.lastError,
        "a failed poll pass",
        15_000,
      );
      expect(lastError).not.toMatch(/permission|happyview_records|relation/i);
    } finally {
      await admin.query(`GRANT SELECT ON happyview_records TO ${RUNTIME_ROLE}`);
    }
  });

  it("installs both triggers", async () => {
    expect(await missingTriggers(admin)).toEqual([]);
  });

  it("reinstalls a dropped trigger when migrate runs again", async () => {
    await admin.query("DROP TRIGGER hc_validation_notify_update ON happyview_records");
    expect(await missingTriggers(admin)).toEqual(["hc_validation_notify_update"]);
    await runMigrations(admin, silentLogger, { runtimeRole: RUNTIME_ROLE });
    expect(await missingTriggers(admin)).toEqual([]);
  });

  it("builds the API query, sort, search, follower, reaction and subject indexes concurrently, all valid", async () => {
    const { rows } = await admin.query<{ name: string; valid: boolean }>(
      `SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid = 'happyview_records'::regclass AND c.relname LIKE 'hc\\_%'`,
    );
    expect(rows).toHaveLength(29);
    expect(rows.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "hc_record_sort",
        "hc_record_search_trgm",
        "hc_follow_subject",
        "hc_entity_follow_subject_uri",
        "hc_like_subject_uri",
        "hc_repost_subject_uri",
        "hc_profile_search_trgm",
        "hc_organization_search_trgm",
        "hc_badge_definition_search_trgm",
        "hc_evaluation_subject_uri",
        "hc_acknowledgement_subject_uri",
        "hc_attachment_subjects",
        "hc_measurement_subjects",
        "hc_collection_items",
        "hc_collection_tags",
        "hc_evaluation_evaluators",
        "hc_activity_contributors",
        "hc_contributor_information_identifier",
      ]),
    );
    expect(rows.every((row) => row.valid)).toBe(true);
  });

  // W1 (TECH-1055): HappyView stores records as text, and JSON with a \u0000
  // escape is valid JSON but not jsonb. Such a write must still succeed in a
  // collection the sort index covers (workscope tags: no other index parses
  // them) and in one it does not.
  it("stores records that are not valid jsonb, in and outside the sort index's collections", async () => {
    const texts = ['{"createdAt":"2025-06-01T12:00:00Z","name":"a\\u0000b"}', "not json"];
    for (const collection of ["org.hypercerts.workscope.tag", "app.bsky.feed.post"]) {
      for (const [index, text] of texts.entries()) {
        const uri = `at://did:plc:test/${collection}/w1-${index}`;
        const write = (cid: string) =>
          admin.query(
            `INSERT INTO happyview_records (uri, did, collection, rkey, record, cid, indexed_at, created_at)
             VALUES ($1, 'did:plc:test', $2, $3, $4, $5, now()::text, now()::text)
             ON CONFLICT (uri) DO UPDATE SET record = EXCLUDED.record, cid = EXCLUDED.cid`,
            [uri, collection, `w1-${index}`, text, cid],
          );
        await expect(write("bafyw1insert")).resolves.toBeDefined();
        await expect(write("bafyw1update")).resolves.toBeDefined();
      }
    }
    const { rows } = await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM happyview_records WHERE rkey LIKE 'w1-%'",
    );
    expect(rows[0]?.n).toBe(4);
  });

  it("retries a failed no-transaction migration and rebuilds the invalid index it left", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "rv-migrations-"));
    const name = "900_retry_test.sql";
    await writeFile(
      path.join(dir, name),
      `${NO_TRANSACTION_MARKER}\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS hc_retry_test_x ON hc_retry_test (x);\n`,
    );
    const valid = async () =>
      (
        await admin.query<{ indisvalid: boolean }>(
          "SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('hc_retry_test_x')",
        )
      ).rows[0]?.indisvalid;
    const tracked = async () =>
      (await admin.query("SELECT 1 FROM hc_validation.migrations WHERE name = $1", [name]))
        .rowCount;
    await admin.query("CREATE TABLE hc_retry_test (x int)");
    try {
      await admin.query("INSERT INTO hc_retry_test VALUES (1), (1)");
      await expect(runMigrations(admin, silentLogger, { dir })).rejects.toThrow(
        /900_retry_test\.sql failed.*runs it again/,
      );
      expect(await valid()).toBe(false);
      expect(await tracked()).toBe(0);

      await admin.query("DELETE FROM hc_retry_test");
      await runMigrations(admin, silentLogger, { dir });
      expect(await valid()).toBe(true);
      expect(await tracked()).toBe(1);
    } finally {
      await admin.query("DROP TABLE hc_retry_test");
      await admin.query("DELETE FROM hc_validation.migrations WHERE name = $1", [name]);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("records a failure for an invalid insert and clears it when an edit (new cid) fixes the record", async () => {
    await startWorker();
    const uri = await upsert(ACTIVITY, "a", invalidRecord, "cid-1");
    const failure = await eventually(() => failureFor(uri), "failure row from notification");
    expect(failure.cid).toBe("cid-1");
    expect(JSON.stringify(failure.errors)).toContain("shortDescription");
    expect(failure.lexicon_rev).toBe(lexicons.rev);

    await upsert(ACTIVITY, "a", validRecord, "cid-2");
    await eventually(async () => (await failureFor(uri)) === undefined, "failure row to clear");
  });

  it("notifies on changed content only: not for an identical re-upsert, but for a record edit under the same cid", async () => {
    const listener = new pg.Client({ connectionString: testDatabaseUrl() });
    await listener.connect();
    const seen: string[] = [];
    listener.on("notification", (m) => seen.push(m.payload ?? ""));
    await listener.query(`LISTEN ${NOTIFY_CHANNEL}`);
    try {
      const uri = await upsert(ACTIVITY, "same", validRecord, "cid-1");
      await eventually(async () => seen.length > 0, "insert notification");
      expect(JSON.parse(seen[0] as string)).toEqual({
        v: 1,
        uri,
        cid: "cid-1",
        collection: ACTIVITY,
        op: "insert",
      });
      await upsert(ACTIVITY, "same", validRecord, "cid-1"); // indexed_at bumped, nothing changed
      // save_local style: same cid, indexed_at untouched, only the record changes
      await upsert(ACTIVITY, "same", invalidRecord, "cid-1", { keepIndexedAt: true });
      await eventually(async () => seen.length > 1, "update notification");
      await new Promise((r) => setTimeout(r, 200));
      expect(seen).toHaveLength(2);
      expect(JSON.parse(seen[1] as string)).toMatchObject({ cid: "cid-1", op: "update" });
    } finally {
      await listener.end();
    }
  });

  it("re-validates a record edited under the same cid without an indexed_at bump", async () => {
    const uri = await upsert(ACTIVITY, "local", validRecord, "cid-1");
    await startWorker();
    expect(await failureFor(uri)).toBeUndefined();
    await upsert(ACTIVITY, "local", invalidRecord, "cid-1", { keepIndexedAt: true });
    await eventually(() => failureFor(uri), "failure from same-cid edit");
    await upsert(ACTIVITY, "local", validRecord, "cid-1", { keepIndexedAt: true });
    await eventually(async () => (await failureFor(uri)) === undefined, "failure to clear");
  });

  it("ignores collections outside org.hypercerts.* and app.certified.*", async () => {
    await startWorker();
    const other = await upsert("app.bsky.feed.post", "p", { text: 5 }, "cid-1");
    const marker = await upsert(ACTIVITY, "marker", invalidRecord, "cid-1");
    await eventually(() => failureFor(marker), "marker failure");
    expect(await failureFor(other)).toBeUndefined();
  });

  it("finds records written while no listener was running, via the poll", async () => {
    const uri = await upsert(ACTIVITY, "early", invalidRecord, "cid-1");
    await startWorker();
    expect(await failureFor(uri)).toBeDefined();
    const cursor = await admin.query("SELECT uri FROM hc_validation.cursor WHERE collection = $1", [
      ACTIVITY,
    ]);
    expect(cursor.rows[0]?.uri).toBe(uri);
  });

  it("recovers from a lost listener connection and catches what was written meanwhile", async () => {
    const worker = await startWorker();
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE query LIKE 'LISTEN ${NOTIFY_CHANNEL}%' AND pid <> pg_backend_pid()`,
    );
    await eventually(async () => !worker.health().listener.connected, "listener to drop");
    const uri = await upsert(ACTIVITY, `gap-${randomUUID()}`, invalidRecord, "cid-1");
    await eventually(() => failureFor(uri), "failure written after reconnect", 15_000);
    expect(worker.health().listener.reconnects).toBeGreaterThan(0);
  });

  it("re-checks everything when the cursor is reset to zero", async () => {
    const uri = await upsert(ACTIVITY, "old", invalidRecord, "cid-1");
    await startWorker();
    await runtime?.stop();
    runtime = undefined;
    await admin.query("DELETE FROM hc_validation.invalid_records");
    await admin.query("DELETE FROM hc_validation.cursor");
    await startWorker();
    expect(await failureFor(uri)).toBeDefined();
  });

  it("refuses to write results when the worker no longer owns the lock", async () => {
    const uri = await upsert(ACTIVITY, `fenced-${randomUUID()}`, invalidRecord, "cid-1");
    const processor = new Processor(
      admin,
      lexicons,
      silentLogger,
      { batchSize: 50, overlapMs: 0 },
      {
        connection: () => {
          throw new LockLostError();
        },
      },
    );
    await expect(processor.processUris([uri])).rejects.toBeInstanceOf(LockLostError);
    expect(await failureFor(uri)).toBeUndefined();
  });

  it("re-checks every collection when the stored lexicon or rules revision differs", async () => {
    const uri = await upsert(ACTIVITY, "rules", invalidRecord, "cid-1");
    await startWorker();
    await runtime?.stop();
    runtime = undefined;
    await admin.query("DELETE FROM hc_validation.invalid_records");
    await admin.query("UPDATE hc_validation.cursor SET lexicon_rev = '2.0.0+rules0'");
    await startWorker();
    expect((await failureFor(uri)).lexicon_rev).toBe(lexicons.rev);
  });

  it("processes a notification batch between the pages of a running poll", async () => {
    for (let i = 0; i < 8; i++) await upsert(ACTIVITY, `page-${i}`, validRecord, `cid-${i}`);
    const notified = await upsert(ACTIVITY, "notified", invalidRecord, "cid-n");
    let pages = 0;
    const slowPages = {
      query: async (...args: unknown[]) => {
        if (String(args[0]).includes("ORDER BY r.indexed_at")) {
          pages++;
          await new Promise((r) => setTimeout(r, 150));
        }
        return (admin.query as (...a: unknown[]) => Promise<unknown>)(...args);
      },
    } as unknown as pg.Pool;
    const conn = new pg.Client({ connectionString: testDatabaseUrl() });
    await conn.connect();
    const processor = new Processor(
      slowPages,
      lexicons,
      silentLogger,
      { batchSize: 2, overlapMs: 0 },
      { connection: () => conn },
    );
    try {
      const poll = processor.poll();
      await eventually(async () => pages >= 1, "poll to start its first page");
      let pollDone = false;
      void poll.then(() => {
        pollDone = true;
      });
      await processor.processUris([notified]);
      expect(pollDone).toBe(false); // 5 pages of 150 ms remain; the batch did not wait for them
      expect(await failureFor(notified)).toBeDefined();
      await poll;
    } finally {
      await conn.end();
    }
  });

  it("loses an in-flight write when the lock-owning connection dies before commit", async () => {
    const uri = `at://did:plc:test/${ACTIVITY}/rollback`;
    const lockConn = new pg.Client({ connectionString: testDatabaseUrl() });
    await lockConn.connect();
    const { rows } = await lockConn.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const dying = {
      query: async (...args: Parameters<pg.Client["query"]>) => {
        if (args[0] === "COMMIT") {
          await admin.query("SELECT pg_terminate_backend($1)", [rows[0]?.pid]);
        }
        return lockConn.query(...args);
      },
    } as Pick<pg.Client, "query">;
    lockConn.on("error", () => {});
    await expect(
      writeBatch(dying, lexicons.rev, {
        invalid: [{ uri, cid: "cid-1", collection: ACTIVITY, errors: [] }],
        validUris: [],
        cursor: { collection: ACTIVITY, position: { indexedAt: "2026-01-01T00:00:00Z", uri } },
      }),
    ).rejects.toThrow();
    expect(await failureFor(uri)).toBeUndefined();
    expect((await admin.query("SELECT 1 FROM hc_validation.cursor")).rowCount).toBe(0);
  });

  it("stores a generic error for a row the database refuses, without losing the rest of the batch or the cursor", async () => {
    const good = `at://did:plc:test/${ACTIVITY}/good`;
    const poison = `at://did:plc:test/${ACTIVITY}/poison`;
    // jsonb refuses a lone surrogate escape and NUL, which sanitising normally strips.
    const refused = [{ code: "x", path: ["\ud800\u0000"], message: "m" }];
    const conn = new pg.Client({ connectionString: testDatabaseUrl() });
    await conn.connect();
    const fallbacks = await writeBatch(conn, lexicons.rev, {
      invalid: [
        {
          uri: good,
          cid: "c1",
          collection: ACTIVITY,
          errors: [{ code: "x", path: [], message: "m" }],
        },
        { uri: poison, cid: "c2", collection: ACTIVITY, errors: refused },
      ],
      validUris: [],
      cursor: {
        collection: ACTIVITY,
        position: { indexedAt: "2026-01-01T00:00:00Z", uri: poison },
      },
    });
    await conn.end();
    expect(fallbacks).toEqual([poison]);
    expect((await failureFor(good)).errors[0].code).toBe("x");
    expect((await failureFor(poison)).errors[0].code).toBe("diagnostics_unstorable");
    expect((await admin.query("SELECT uri FROM hc_validation.cursor")).rows[0].uri).toBe(poison);
  });

  it("stops with a non-zero exit code and writes nothing after its lock connection dies", async () => {
    const worker = await startWorker();
    const previousExitCode = process.exitCode;
    try {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_locks
          WHERE locktype = 'advisory' AND objid = $1 AND granted AND pid <> pg_backend_pid()`,
        [WORKER_LOCK_KEY],
      );
      await worker.stopped;
      expect(process.exitCode).toBe(1);
      const uri = await upsert(ACTIVITY, `after-loss-${randomUUID()}`, invalidRecord, "cid-1");
      await new Promise((r) => setTimeout(r, 500));
      expect(await failureFor(uri)).toBeUndefined();
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});
