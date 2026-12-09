import pg from "pg";
import { ConfigError, parseConfig } from "./config.js";
import { loadLexicons } from "./lexicons.js";
import { createLogger, errorFields } from "./log.js";
import { Runtime } from "./runtime.js";

async function main(): Promise<void> {
  const config = parseConfig(process.env);
  const log = createLogger(config.logLevel);
  const lexicons = await loadLexicons();
  log.info("starting record validator", {
    lexiconRev: lexicons.rev,
    collections: lexicons.schemas.size,
    pollIntervalMs: config.pollIntervalMs,
    batchSize: config.batchSize,
  });

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 4, keepAlive: true });
  pool.on("error", (err) => log.warn("idle database connection error", errorFields(err)));
  const runtime = new Runtime(pool, config, lexicons, log);
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => void runtime.stop());
  }
  await runtime.start();
  await runtime.stopped;
  // The shutdown deadline can resolve `stopped` while a blocked write still holds the pool,
  // lock connection and HTTP server. Exiting closes them and releases the advisory lock.
  process.exit(process.exitCode ?? 0);
}

try {
  await main();
} catch (err) {
  const message = err instanceof ConfigError ? err.message : fatalMessage(err);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function fatalMessage(err: unknown): string {
  const detail = err instanceof Error ? (err.stack ?? err.message) : JSON.stringify(err);
  return `Fatal: ${detail}`;
}
