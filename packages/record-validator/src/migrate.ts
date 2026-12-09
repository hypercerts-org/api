import pg from "pg";
import { ConfigError, parseMigrateConfig } from "./config.js";
import { createLogger } from "./log.js";
import { runMigrations } from "./migrations.js";

/** Entry point for Railway's preDeployCommand and for tests. */
async function main(): Promise<void> {
  const config = parseMigrateConfig(process.env);
  const log = createLogger(config.logLevel);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    const { applied, skipped } = await runMigrations(pool, log, {
      runtimeRole: config.runtimeRole,
    });
    log.info("migrations complete", { applied, alreadyApplied: skipped.length });
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (err) {
  const message =
    err instanceof ConfigError ? err.message : `Migration failed: ${(err as Error).message}`;
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
