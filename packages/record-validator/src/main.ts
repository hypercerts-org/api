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
}

main().catch((err: unknown) => {
  process.stderr.write(
    `${err instanceof ConfigError ? err.message : `Fatal: ${(err as Error).stack ?? err}`}\n`,
  );
  process.exitCode = 1;
});
