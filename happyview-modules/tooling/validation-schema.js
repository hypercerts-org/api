/** Environment variable holding a read-only connection URL for HappyView's PostgreSQL database. */
export const VALIDATION_DATABASE_URL_ENV = "HYPERCERTS_VALIDATION_DATABASE_URL";

/** Flag that skips the check. Safe only when HYPERCERTS_HIDE_INVALID_RECORDS is "false" in HappyView. */
export const SKIP_VALIDATION_CHECK_FLAG = "--skip-validation-schema-check";

/** @typedef {{ connect(): Promise<unknown>; query(sql: string): Promise<{ rows: Array<{ present?: unknown }> }>; end(): Promise<unknown> }} DatabaseClient */

const MISSING_TABLE_MESSAGE =
  "Table hc_validation.invalid_records does not exist in the HappyView database, so nothing was installed. " +
  "This API hides records listed in that table and every query reads it, so the queries would fail. " +
  "Run the record validator's migrations first: set MIGRATE_DATABASE_URL to HappyView's owner role and run `pnpm --filter @hypercerts-org/record-validator build && pnpm --filter @hypercerts-org/record-validator migrate` " +
  "(see packages/record-validator/README.md), then run the installer again.";

/**
 * Resolves the database URL, refusing with the fix when it is not set.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function resolveValidationDatabaseUrl(env) {
  const url =
    typeof env[VALIDATION_DATABASE_URL_ENV] === "string"
      ? env[VALIDATION_DATABASE_URL_ENV].trim()
      : "";
  if (url) return url;
  throw new Error(
    `${VALIDATION_DATABASE_URL_ENV} is required: the installer checks that the record validator's schema exists in HappyView's database before it installs. ` +
      `Set it to a read-only postgres:// URL for that database. ` +
      `If this HappyView has the script variable HYPERCERTS_HIDE_INVALID_RECORDS set to "false", the queries never read the schema and you can pass ${SKIP_VALIDATION_CHECK_FLAG} instead.`,
  );
}

/** @param {string} connectionString @returns {Promise<DatabaseClient>} */
async function createPgClient(connectionString) {
  const { default: pg } = await import("pg");
  return /** @type {DatabaseClient} */ (
    /** @type {unknown} */ (new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 }))
  );
}

/**
 * Refuses (throws) unless hc_validation.invalid_records exists. Reads the
 * catalog only; never creates or changes anything.
 * @param {{ databaseUrl: string; createClient?: (connectionString: string) => DatabaseClient | Promise<DatabaseClient> }} options
 */
export async function assertValidationSchema({ databaseUrl, createClient = createPgClient }) {
  /** @type {DatabaseClient | undefined} */
  let client;
  let present;
  try {
    client = await createClient(databaseUrl);
    await client.connect();
    const result = await client.query(
      "SELECT to_regclass('hc_validation.invalid_records') IS NOT NULL AS present",
    );
    present = result.rows[0]?.present;
  } catch (error) {
    // The driver's message can echo the connection string; report only its code.
    const code =
      error && typeof error === "object" && "code" in error ? ` (${String(error.code)})` : "";
    throw new Error(
      `Could not check the HappyView database${code}: ${VALIDATION_DATABASE_URL_ENV} must be a reachable postgres:// URL that can read the catalog. Nothing was installed.`,
    );
  } finally {
    await client?.end().catch(() => {});
  }
  if (present !== true) throw new Error(MISSING_TABLE_MESSAGE);
}
