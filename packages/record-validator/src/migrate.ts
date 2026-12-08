import pg from "pg";
import { ConfigError, parseConfig } from "./config.js";
import { createLogger } from "./log.js";
import { runMigrations } from "./migrations.js";

/** Entry point for Railway's preDeployCommand and for tests. */
async function main(): Promise<void> {
  const config = parseConfig(process.env);
  const log = createLogger(config.logLevel);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    const { applied, skipped } = await runMigrations(pool, log);
    log.info("migrations complete", { applied, alreadyApplied: skipped.length });
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `${err instanceof ConfigError ? err.message : `Migration failed: ${(err as Error).message}`}\n`,
  );
  process.exitCode = 1;
});
