import pg from "pg";

/**
 * The only database URL the integration tests accept. It is set by
 * scripts/run-integration.mjs for its disposable container and is deliberately not
 * DATABASE_URL, which may point at a real HappyView database.
 */
export function testDatabaseUrl(): string {
  const url = process.env.RECORD_VALIDATOR_TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "RECORD_VALIDATOR_TEST_DATABASE_URL is not set. Run `pnpm test:record-validator`, which starts a disposable PostgreSQL and sets it. DATABASE_URL is intentionally ignored.",
    );
  }
  return url;
}

/**
 * Refuses any database that is not the runner's disposable container: the host must be
 * loopback and the database must hold the owner token the runner wrote into it. Reads
 * only; call before running any other SQL.
 */
export async function assertTaskOwnedDatabase(url: string): Promise<void> {
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
    throw new Error(`Refusing to run integration tests against non-loopback host ${host}.`);
  }
  const expected = process.env.RECORD_VALIDATOR_TEST_OWNER_TOKEN;
  if (!expected) {
    throw new Error(
      "RECORD_VALIDATOR_TEST_OWNER_TOKEN is not set; refusing to run. Use `pnpm test:record-validator`.",
    );
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const found = await client
      .query<{ token: string }>("SELECT token FROM rv_task.owner")
      .then((r) => r.rows.map((row) => row.token))
      .catch(() => []);
    if (found.length !== 1 || found[0] !== expected) {
      throw new Error(
        "Refusing to run: the database does not carry this run's owner token, so it is not the disposable test database. No SQL was run against it other than this check.",
      );
    }
  } finally {
    await client.end();
  }
}

/** The least-privilege role the worker under test connects as; created by global-setup. */
export const RUNTIME_ROLE = "rv_runtime";

/** `testDatabaseUrl()` with the runtime role's credentials. The password derives from the run's owner token. */
export function runtimeDatabaseUrl(): string {
  const url = new URL(testDatabaseUrl());
  url.username = RUNTIME_ROLE;
  url.password = `rv-${process.env.RECORD_VALIDATOR_TEST_OWNER_TOKEN}`;
  return url.toString();
}
