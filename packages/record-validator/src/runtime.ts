import { createServer, type Server } from "node:http";
import pg from "pg";
import type { Config } from "./config.js";
import type { LexiconSet } from "./lexicons.js";
import { errorFields, type Logger } from "./log.js";
import { NOTIFY_CHANNEL, parseNotification } from "./payload.js";
import { Processor } from "./processor.js";
import { LockLostError, missingTriggers, type Queryable } from "./store.js";

/** Only one worker may validate at a time; a second instance waits as a standby. */
export const WORKER_LOCK_KEY = 7_345_002;

const FLUSH_DELAY_MS = 100;
/**
 * Most notified URIs held (buffered plus queued behind running work) before new ones are
 * dropped and left to the backup poll. Keeps memory bounded during a burst or a long poll.
 */
export const MAX_PENDING_URIS = 20_000;
const STANDBY_RETRY_MS = 5_000;
const MAINTENANCE_INTERVAL_MS = 10 * 60_000;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60_000;
const SHUTDOWN_GRACE_MS = 10_000;

/**
 * True when no poll pass has finished for too long. Before the first success the clock
 * starts when active polling began, so a poll that never completes still goes unhealthy.
 */
export function isPollStale(
  now: number,
  lastSuccessAt: number | null,
  activeSince: number | null,
  pollIntervalMs: number,
): boolean {
  const since = lastSuccessAt ?? activeSince;
  return since !== null && now - since > Math.max(pollIntervalMs * 3, 60_000);
}

export interface HealthReport {
  status: "ok" | "degraded" | "unhealthy";
  role: "starting" | "standby" | "active" | "stopping";
  lexiconRev: string;
  collections: number;
  listener: { connected: boolean; reconnects: number; lastNotificationAt: string | null };
  pending: number;
  poll: {
    intervalMs: number;
    /** How long ago a pass last reached the end of every collection. */
    lagMs: number | null;
    lastError: string | null;
  };
  triggers: { missing: string[]; checkedAt: string | null };
}

export class Runtime {
  private role: HealthReport["role"] = "starting";
  private readonly processor: Processor;
  /** URIs awaiting validation. Only the uri matters: each is re-read from happyview_records at flush time. */
  private readonly buffer = new Set<string>();
  /** URIs handed to the processor whose batch has not finished. Counts toward MAX_PENDING_URIS. */
  private inFlight = 0;
  private overflowLogged = false;
  /** Set when something asks for a poll while a pass is running; the next pass starts at once. */
  private pollRequested = false;
  private lockClient: pg.Client | null = null;
  private listener: pg.Client | null = null;
  private listenerConnected = false;
  private reconnects = 0;
  private lastNotificationAt: number | null = null;
  private lastPollSuccessAt: number | null = null;
  /** When this worker took the lock and began polling; the staleness baseline until the first pass succeeds. */
  private activeSince: number | null = null;
  /** Set when the lock connection dies, including during shutdown. Once true, nothing may write validation results. */
  private lockLost = false;
  private lastPollError: string | null = null;
  private missing: string[] = [];
  private triggersCheckedAt: number | null = null;
  private lastCleanupAt = 0;
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly sleepers = new Set<() => void>();
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private wakePoll: (() => void) | null = null;
  private server: Server | null = null;
  private done: () => void = () => {};
  /** Resolves when the runtime has fully stopped. */
  readonly stopped = new Promise<void>((resolve) => {
    this.done = resolve;
  });

  constructor(
    private readonly pool: pg.Pool,
    private readonly config: Config,
    private readonly lexicons: LexiconSet,
    private readonly log: Logger,
  ) {
    this.processor = new Processor(
      pool,
      lexicons,
      log,
      {
        batchSize: config.batchSize,
        overlapMs: config.pollOverlapMs,
      },
      { connection: () => this.lockConnection() },
    );
  }

  /** The only connection validation results are written on: the one that holds the advisory lock. */
  private lockConnection(): Queryable {
    if (this.lockLost || !this.lockClient) throw new LockLostError();
    return this.lockClient;
  }

  health(): HealthReport {
    const now = Date.now();
    const lagMs = this.lastPollSuccessAt === null ? null : now - this.lastPollSuccessAt;
    let status: HealthReport["status"] = "ok";
    if (this.role === "stopping") status = "unhealthy";
    else if (this.role === "active") {
      if (isPollStale(now, this.lastPollSuccessAt, this.activeSince, this.config.pollIntervalMs)) {
        status = "unhealthy";
      } else if (!this.listenerConnected || this.missing.length > 0 || this.lastPollError) {
        status = "degraded";
      }
    }
    return {
      status,
      role: this.role,
      lexiconRev: this.lexicons.rev,
      collections: this.lexicons.schemas.size,
      listener: {
        connected: this.listenerConnected,
        reconnects: this.reconnects,
        lastNotificationAt:
          this.lastNotificationAt === null ? null : new Date(this.lastNotificationAt).toISOString(),
      },
      pending: this.buffer.size + this.inFlight,
      poll: { intervalMs: this.config.pollIntervalMs, lagMs, lastError: this.lastPollError },
      triggers: {
        missing: this.missing,
        checkedAt:
          this.triggersCheckedAt === null ? null : new Date(this.triggersCheckedAt).toISOString(),
      },
    };
  }

  /** Starts the health server, then waits for the worker lock and starts working. Does not throw on lock waits. */
  async start(): Promise<void> {
    await this.listen();
    void this.activate().catch((err: unknown) => this.fatal("startup failed", err));
  }

  private listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        if (req.url?.split("?")[0] !== "/health") {
          res.writeHead(404).end();
          return;
        }
        const report = this.health();
        res
          .writeHead(report.status === "unhealthy" ? 503 : 200, {
            "content-type": "application/json",
          })
          .end(JSON.stringify(report));
      });
      server.once("error", reject);
      server.listen(this.config.port, () => {
        this.server = server;
        const address = server.address();
        this.log.info("health endpoint listening", {
          port: typeof address === "object" && address ? address.port : this.config.port,
        });
        resolve();
      });
    });
  }

  private async activate(): Promise<void> {
    if (!(await this.acquireLock())) return;
    this.role = "active";
    this.activeSince = Date.now();
    this.log.info("acquired worker lock", { lexiconRev: this.lexicons.rev });

    const reset = await this.processor.resetStaleCursors();
    if (reset > 0) {
      this.log.info("lexicon version changed; re-checking affected collections from zero", {
        collections: reset,
        lexiconRev: this.lexicons.rev,
      });
    }
    await this.checkTriggers();
    if (this.stopping) return; // stop() ran during the await; nothing would clear a new timer
    this.maintenanceTimer = setInterval(() => void this.maintain(), MAINTENANCE_INTERVAL_MS);
    void this.listenLoop();
    void this.pollLoop();
  }

  /** Session-level advisory lock on a dedicated connection; losing the connection loses the lock. */
  private async acquireLock(): Promise<boolean> {
    while (!this.stopping) {
      if (await this.tryAcquireLock()) return true; // NOSONAR: retries are sequential by nature
      await this.sleep(STANDBY_RETRY_MS); // NOSONAR: waits between sequential retries
    }
    return false;
  }

  /** One attempt to take the worker lock; keeps the connection open only when it succeeds. */
  private async tryAcquireLock(): Promise<boolean> {
    const client = new pg.Client({ connectionString: this.config.databaseUrl, keepAlive: true });
    client.on("error", () => {});
    try {
      await client.connect();
      const res = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [
        WORKER_LOCK_KEY,
      ]);
      if (res.rows[0]?.ok) {
        if (this.stopping) {
          // stop() already ran its cleanup and saw no lock client; release the lock here.
          await client.end().catch(() => {});
          return false;
        }
        this.lockClient = client;
        const onLost = () => this.loseLock();
        client.on("end", onLost);
        client.on("error", onLost);
        return true;
      }
      await client.end();
      this.role = "standby";
      this.log.info("another validator holds the worker lock; waiting as standby");
    } catch (err) {
      await client.end().catch(() => {});
      this.log.warn("could not take the worker lock; retrying", errorFields(err));
    }
    return false;
  }

  /**
   * The lock connection died, so another worker may already be active. Writes run on that
   * connection, so they fail by themselves; this also fences queued work, drops it and
   * exits non-zero without draining. During a normal shutdown it only fences: the exit
   * is already under way.
   */
  private loseLock(): void {
    if (this.lockLost) return;
    this.lockLost = true;
    this.buffer.clear();
    this.processor.clearCache();
    if (this.stopping) return;
    this.log.error("lost the worker lock connection; stopping without draining");
    process.exitCode = 1;
    void this.stop({ drain: false });
  }

  private fatal(msg: string, err: unknown): void {
    this.log.error(msg, err === undefined ? {} : errorFields(err));
    process.exitCode = 1;
    void this.stop();
  }

  // --- notifications ---------------------------------------------------

  private async listenLoop(): Promise<void> {
    let delay = 1_000;
    while (!this.stopping) {
      const client = new pg.Client({ connectionString: this.config.databaseUrl, keepAlive: true });
      const closed = new Promise<void>((resolve) => {
        client.on("error", (err) => {
          this.log.warn("listener connection error", errorFields(err));
        });
        client.on("end", resolve);
      });
      try {
        client.on("notification", (msg) => this.onNotification(msg.payload));
        await client.connect();
        await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
        if (this.stopping) {
          // stop() ran while connecting and saw no listener to close.
          await client.end().catch(() => {});
          return;
        }
        this.listener = client;
        this.listenerConnected = true;
        delay = 1_000;
        this.log.info("listening for record notifications", { channel: NOTIFY_CHANNEL });
        // Anything written while we were not listening is found by the poll.
        this.pollSoon();
        await closed;
      } catch (err) {
        this.log.warn("listener failed to start", errorFields(err));
        await client.end().catch(() => {});
      }
      this.listenerConnected = false;
      this.listener = null;
      if (this.stopping) return;
      this.reconnects++;
      this.log.warn("listener disconnected; reconnecting", { inMs: delay });
      await this.sleep(delay); // NOSONAR: reconnect backoff, sequential by nature
      delay = Math.min(delay * 2, 30_000);
    }
  }

  private onNotification(payload: string | undefined): void {
    const note = parseNotification(payload);
    if (!note) {
      this.log.debug("ignored unrecognised notification payload");
      return;
    }
    this.lastNotificationAt = Date.now();
    if (this.buffer.size + this.inFlight >= MAX_PENDING_URIS) {
      this.dropPending();
      return;
    }
    this.buffer.add(note.uri);
    if (this.buffer.size >= this.config.batchSize) void this.flush();
    else this.flushTimer ??= setTimeout(() => void this.flush(), FLUSH_DELAY_MS);
  }

  /** Backlog is full: forget what is buffered and let the poll find it. Logs once per overflow. */
  private dropPending(): void {
    this.buffer.clear();
    if (!this.overflowLogged) {
      this.overflowLogged = true;
      this.log.warn(
        "too many notifications are waiting; dropping buffered ones and relying on the backup poll",
        { limit: MAX_PENDING_URIS },
      );
    }
    this.pollSoon();
  }

  private async flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.buffer.size === 0) return;
    const uris = [...this.buffer];
    this.buffer.clear();
    this.inFlight += uris.length;
    try {
      const stats = await this.processor.processUris(uris);
      this.log.debug("processed notifications", { uris: uris.length, ...stats });
    } catch (err) {
      if (err instanceof LockLostError) return;
      this.log.warn("notification batch failed; will retry", errorFields(err));
      // Put back anything that has not been superseded by a newer notification.
      for (const uri of uris) this.buffer.add(uri);
      if (!this.stopping) this.flushTimer ??= setTimeout(() => void this.flush(), 1_000);
    } finally {
      this.inFlight -= uris.length;
      if (this.buffer.size + this.inFlight < MAX_PENDING_URIS / 2) this.overflowLogged = false;
    }
  }

  // --- backup poll -----------------------------------------------------

  private async pollLoop(): Promise<void> {
    while (!this.stopping) {
      try {
        const started = Date.now();
        const stats = await this.processor.poll(); // NOSONAR: one pass at a time, by design
        this.lastPollSuccessAt = Date.now();
        this.lastPollError = null;
        this.log[stats.checked > 0 ? "info" : "debug"]("poll pass complete", {
          ...stats,
          ms: Date.now() - started,
        });
      } catch (err) {
        if (err instanceof LockLostError) return;
        // /health is unauthenticated: keep database error text in the logs only.
        this.lastPollError = "the last poll pass failed; see the service logs";
        this.log.error("poll pass failed", errorFields(err));
      }
      if (!this.pollRequested) {
        const exposeWake = (wake: () => void): void => {
          this.wakePoll = wake;
        };
        await this.sleep(this.config.pollIntervalMs, exposeWake); // NOSONAR: wait between sequential passes
        this.wakePoll = null;
      }
      this.pollRequested = false;
    }
  }

  private pollSoon(): void {
    this.pollRequested = true;
    this.wakePoll?.();
  }

  // --- maintenance -----------------------------------------------------

  private async checkTriggers(): Promise<void> {
    try {
      this.missing = await missingTriggers(this.pool);
      this.triggersCheckedAt = Date.now();
      if (this.missing.length > 0) {
        this.log.warn(
          "notification triggers are missing on happyview_records; running on the backup poll only. Run the migrate command (node dist/migrate.js) to reinstall them; a HappyView table rebuild drops triggers.",
          { missing: this.missing, pollIntervalMs: this.config.pollIntervalMs },
        );
      }
    } catch (err) {
      this.log.warn("could not check notification triggers", errorFields(err));
    }
  }

  private async maintain(): Promise<void> {
    if (this.lockLost) return;
    await this.checkTriggers();
    if (Date.now() - this.lastCleanupAt < CLEANUP_INTERVAL_MS) return;
    try {
      const removed = await this.processor.deleteOrphans();
      this.lastCleanupAt = Date.now();
      this.log.info("removed failures for records that no longer exist", { removed });
    } catch (err) {
      this.log.warn("orphan cleanup failed", errorFields(err));
    }
  }

  // --- lifecycle -------------------------------------------------------

  /** Sleeps, but returns early when the runtime stops or the `expose`d wake function is called. */
  private sleep(ms: number, expose?: (wake: () => void) => void): Promise<void> {
    if (this.stopping) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.sleepers.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.sleepers.add(finish);
      expose?.(finish);
    });
  }

  /** `drain: false` is for lock loss: skip finishing queued work, since it must not write. */
  async stop({ drain = true }: { drain?: boolean } = {}): Promise<void> {
    if (this.stopping) return this.stopped;
    this.stopping = true;
    this.role = "stopping";
    this.log.info("shutting down");
    // Each waker deletes only itself from the set, which is safe during iteration.
    for (const wake of this.sleepers) wake();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);

    const grace = setTimeout(() => {
      this.log.warn("shutdown grace period elapsed; exiting with work in flight");
      this.done();
    }, SHUTDOWN_GRACE_MS);
    try {
      await this.listener?.end().catch(() => {});
      this.listener = null;
      if (drain) {
        await this.processor.idle();
        await this.flush();
      }
      await this.processor.idle();
      await this.lockClient?.end().catch(() => {});
      await new Promise<void>((resolve) =>
        this.server ? this.server.close(() => resolve()) : resolve(),
      );
      await this.pool.end().catch(() => {});
    } finally {
      clearTimeout(grace);
      this.done();
    }
    return this.stopped;
  }
}
