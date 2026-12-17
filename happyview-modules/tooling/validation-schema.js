/** Environment variable holding a read-only connection URL for HappyView's PostgreSQL database. */
export const VALIDATION_DATABASE_URL_ENV = "HYPERCERTS_VALIDATION_DATABASE_URL";

/** @typedef {{ connect(): Promise<unknown>; query(sql: string): Promise<{ rows: Array<{ missing?: unknown }> }>; end(): Promise<unknown> }} DatabaseClient */

/**
 * What the API's queries need from the record validator's migrations, each
 * with the catalog lookup that finds it: the table every query reads unless
 * HYPERCERTS_HIDE_INVALID_RECORDS is "false", the functions the contributors
 * and involvedActors filters call whatever that switch says, and the sort
 * timestamp and valid index every chronological list orders by (migrations 012
 * and 013).
 */
const REQUIRED_OBJECTS = [
  ["to_regclass", "hc_validation.invalid_records"],
  ["to_regprocedure", "hc_identity_account(text)"],
  ["to_regprocedure", "hc_activity_contributor_keys(jsonb)"],
  ["to_regprocedure", "hc_gin_keys(text[])"],
  ["to_regprocedure", "hc_record_sort_at(text,text,text)"],
];

const REQUIRED_VALID_INDEXES = ["hc_record_sort"];

/** Lists the required objects and valid indexes the catalog does not have. */
export const MISSING_OBJECTS_SQL = `SELECT array_remove(ARRAY[${[
  ...REQUIRED_OBJECTS.map(
    ([lookup, name]) => `CASE WHEN ${lookup}('${name}') IS NULL THEN '${name}' END`,
  ),
  ...REQUIRED_VALID_INDEXES.map(
    (name) =>
      `CASE WHEN NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('${name}') AND indisvalid) THEN '${name}' END`,
  ),
].join(", ")}], NULL) AS missing`;

/** @param {string[]} missing */
const missingObjectsMessage = (missing) =>
  `The HappyView database lacks ${missing.join(", ")}, so nothing was installed. ` +
  'Every query reads hc_validation.invalid_records unless HYPERCERTS_HIDE_INVALID_RECORDS is "false", the contributors and involvedActors filters call the functions whatever that switch says, and every chronological list sorts by hc_record_sort_at using hc_record_sort, so the queries would fail or regress. ' +
  "Run the record validator's migrations first: set MIGRATE_DATABASE_URL to HappyView's owner role and run `pnpm --filter @hypercerts-org/record-validator build && pnpm --filter @hypercerts-org/record-validator migrate` " +
  "(see packages/record-validator/README.md), then run the installer again.";

/**
 * The configured database URL, or "" when the check is not configured.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function readValidationDatabaseUrl(env) {
  const url = env[VALIDATION_DATABASE_URL_ENV];
  return typeof url === "string" ? url.trim() : "";
}

/** @param {string} connectionString @returns {Promise<DatabaseClient>} */
async function createPgClient(connectionString) {
  const { default: pg } = await import("pg");
  return /** @type {DatabaseClient} */ (
    /** @type {unknown} */ (new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 }))
  );
}

/**
 * Refuses (throws) unless the table and functions the API's queries need
 * exist. Reads the catalog only; never creates or changes anything.
 * @param {{ databaseUrl: string; createClient?: (connectionString: string) => DatabaseClient | Promise<DatabaseClient> }} options
 */
export async function assertValidationSchema({ databaseUrl, createClient = createPgClient }) {
  /** @type {DatabaseClient | undefined} */
  let client;
  let missing;
  try {
    client = await createClient(databaseUrl);
    await client.connect();
    const result = await client.query(MISSING_OBJECTS_SQL);
    missing = result.rows[0]?.missing;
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
  if (!Array.isArray(missing))
    missing = [...REQUIRED_OBJECTS.map(([, name]) => name), ...REQUIRED_VALID_INDEXES];
  if (missing.length > 0) throw new Error(missingObjectsMessage(missing));
}
