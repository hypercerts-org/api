import { createHash, randomBytes, randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSeedInput, psqlTargetArgs } from "./seed.js";
import {
  assertFreshProject,
  assertLocalDocker,
  dockerEnvironment,
  publishedPort,
  composeArgs as sharedComposeArgs,
  run as sharedRun,
  runQuiet as sharedRunQuiet,
  spawn as sharedSpawn,
  teardownOwnedProject as sharedTeardown,
} from "./task-compose.js";

const apiRoot = fileURLToPath(new URL("../", import.meta.url));
const composeFile = path.join(apiRoot, "docker-compose.contracts.yml");
const httpTestRoot = path.join(apiRoot, "tests", "http");
const fixtureRoot = path.join(httpTestRoot, "fixtures");
const services = new Set(["postgres", "happyview"]);
const proxyBlock = "http://127.0.0.1:9";

/** @typedef {import('./task-compose.js').SpawnOptions} SpawnOptions */
/** @typedef {{ uri: string; did: string; collection: string; rkey: string; cid: string; indexedAt: string; record: Record<string, unknown> }} SeedRow */
/** @typedef {{ uri: string; cid: string; collection: string }} InvalidRecord */
/** @typedef {import('./task-compose.js').ComposeRunner} ComposeRunner */
/** @typedef {{ services?: Record<string, { image?: unknown } | undefined> }} ComposeConfig */
/** @typedef {{ ownsProject: boolean; retainCredentials: boolean; failure: unknown }} LifecycleState */
/** @typedef {{ psqlPath: string; dockerEnv: NodeJS.ProcessEnv; dockerContext: string; projectName: string; postgresUser: string; postgresPassword: string; postgresDatabase: string; adminToken: string; composeEnv: NodeJS.ProcessEnv; tempRoot: string; envFile: string; compose: ComposeRunner; lifecycleState: LifecycleState }} RunContext */

/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] */
const spawn = (command, args, options = {}) =>
  sharedSpawn(command, args, { cwd: apiRoot, ...options });
/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] */
const run = (command, args, options = {}) => sharedRun(command, args, { cwd: apiRoot, ...options });
/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] */
const runQuiet = (command, args, options = {}) =>
  sharedRunQuiet(command, args, { cwd: apiRoot, ...options });
/** @param {string} projectName @param {string} envFile @param {string[]} args */
const composeArgs = (projectName, envFile, args) =>
  sharedComposeArgs(projectName, envFile, args, { composeFile, projectDirectory: apiRoot });

/** @returns {string} */
function requirePsqlPath() {
  const executable = process.env.PSQL_PATH;
  if (!executable || !path.isAbsolute(executable)) {
    throw new Error(
      'Set PSQL_PATH to the absolute path of a trusted psql executable (for example, PSQL_PATH="$(command -v psql)").',
    );
  }
  try {
    if (!statSync(executable).isFile()) throw new Error("not a regular file");
    accessSync(executable, constants.X_OK);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `PSQL_PATH must point to an existing executable file (${executable}): ${detail}`,
      { cause: error },
    );
  }
  return executable;
}

/** @param {import('node:fs').Dirent} left @param {import('node:fs').Dirent} right @returns {number} */
function compareEntryNames(left, right) {
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
}

/** @param {string} directory @param {string} suffix @returns {Promise<string[]>} */
async function findFiles(directory, suffix) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  entries.sort(compareEntryNames);

  const fileGroups = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const nestedFiles = await findFiles(entryPath, suffix);
        return nestedFiles;
      }
      if (entry.isFile() && entry.name.endsWith(suffix)) return [entryPath];
      return [];
    }),
  );
  return fileGroups.flat();
}

/**
 * A fixture module exports `seedRows` and may export `invalidRecords`: the
 * `{ uri, cid, collection }` rows the record validator would have written to
 * hc_validation.invalid_records for those seeded records.
 * @param {string[]} fixtureModules @returns {Promise<{ rows: SeedRow[]; invalidRecords: InvalidRecord[] }>}
 */
async function loadFixtureRows(fixtureModules) {
  /** @type {SeedRow[]} */
  const rows = [];
  /** @type {InvalidRecord[]} */
  const invalidRecords = [];
  await fixtureModules.reduce(
    (previous, file) =>
      previous.then(async () => {
        /** @type {{ seedRows?: SeedRow[]; invalidRecords?: InvalidRecord[] }} */
        const fixture = await import(pathToFileURL(file).href);
        if (!Array.isArray(fixture.seedRows) || fixture.seedRows.length === 0) {
          throw new Error(`${path.relative(apiRoot, file)} must export a nonempty seedRows array.`);
        }
        rows.push(...fixture.seedRows);
        invalidRecords.push(...(fixture.invalidRecords ?? []));
      }),
    Promise.resolve(),
  );
  if (rows.length === 0)
    throw new Error(
      "No HTTP fixture rows found; add a *.fixture.js module under tests/http/fixtures.",
    );
  return { rows, invalidRecords };
}

/** @param {ComposeConfig} config @returns {string[]} */
function imagesFromComposeConfig(config) {
  return [...services].map((service) => {
    const image = config.services?.[service]?.image;
    if (typeof image !== "string" || !/@sha256:[a-f0-9]{64}$/i.test(image)) {
      throw new Error(
        `Compose service ${service} must use an image pinned by sha256 digest; found ${JSON.stringify(image)}.`,
      );
    }
    return image;
  });
}

/** @param {string[]} images @param {NodeJS.ProcessEnv} env @param {string} context */
function assertImagesCached(images, env, context) {
  for (const image of images) {
    const result = spawn("docker", ["image", "inspect", image], {
      env,
      label: `Docker image cache check for ${image}`,
    });
    if (result.status !== 0) {
      const details = [
        `status=${result.status ?? "unknown"}`,
        result.signal ? `signal=${result.signal}` : null,
        `stderr=${JSON.stringify(result.stderr?.trim() ?? "")}`,
      ]
        .filter(Boolean)
        .join(", ");
      throw new Error(
        `docker image inspect failed for Compose image ${image} on local context ${context} (${details}). No pull was attempted; verify this exact digest and the Docker daemon response before retrying.`,
      );
    }
  }
}

/** @param {NodeJS.ProcessEnv} env @returns {NodeJS.ProcessEnv} */
function localProxyEnvironment(env) {
  return {
    ...env,
    HTTP_PROXY: proxyBlock,
    HTTPS_PROXY: proxyBlock,
    ALL_PROXY: proxyBlock,
    http_proxy: proxyBlock,
    https_proxy: proxyBlock,
    all_proxy: proxyBlock,
    NO_PROXY: "localhost,127.0.0.1,::1,postgres",
    no_proxy: "localhost,127.0.0.1,::1,postgres",
  };
}

/** @param {{ database: string; user: string; password: string; port: string; psqlPath: string }} options @returns {NodeJS.ProcessEnv} */
function seedEnvironment({ database, user, password, port, psqlPath }) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    HAPPYVIEW_DISPOSABLE_TEST_TARGET: "YES",
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGDATABASE: database,
    PGUSER: user,
    PGPASSWORD: password,
    PGSSLMODE: "disable",
    PSQL_PATH: psqlPath,
  };
  delete env.PGHOSTADDR;
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  return env;
}

/** @param {string} psqlPath @param {NodeJS.ProcessEnv} env @param {string} input */
function psql(psqlPath, env, input) {
  run(psqlPath, ["--no-psqlrc", "--quiet", "--set", "ON_ERROR_STOP=1", ...psqlTargetArgs(env)], {
    env,
    input,
  });
}

/** @param {string} value @returns {string} */
function sqlString(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** @param {string} psqlPath @param {NodeJS.ProcessEnv} env @param {string} token */
function bootstrapAdmin(psqlPath, env, token) {
  const now = new Date().toISOString();
  const userId = randomUUID();
  const apiKeyId = randomUUID();
  const did = `did:web:http-${randomBytes(6).toString("hex")}.invalid`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const permissions = JSON.stringify([
    "lexicons:create",
    "lexicons:read",
    "scripts:read",
    "scripts:manage",
  ]);
  const sql = `
BEGIN;
INSERT INTO happyview_users (id, did, is_super, created_at)
  VALUES (${sqlString(userId)}, ${sqlString(did)}, 1, ${sqlString(now)});
INSERT INTO happyview_user_permissions (user_id, permission, granted_at)
  VALUES (${sqlString(userId)}, 'lexicons:create', ${sqlString(now)}),
         (${sqlString(userId)}, 'lexicons:read', ${sqlString(now)}),
         (${sqlString(userId)}, 'scripts:read', ${sqlString(now)}),
         (${sqlString(userId)}, 'scripts:manage', ${sqlString(now)});
INSERT INTO happyview_api_keys (id, user_id, name, key_hash, key_prefix, permissions, created_at)
  VALUES (${sqlString(apiKeyId)}, ${sqlString(userId)}, 'hypercerts HTTP test runner', ${sqlString(tokenHash)}, ${sqlString(token.slice(0, 11))}, ${sqlString(permissions)}, ${sqlString(now)});
COMMIT;
`;
  psql(psqlPath, env, sql);
}

/** @param {string} baseUrl @param {number} [timeoutMs] @returns {Promise<void>} */
async function waitForHealth(baseUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Retry only the task-owned loopback HappyView health check.
    }
    await delay(500);
  }
  throw new Error(
    `Task-owned HappyView did not become healthy at ${baseUrl}/health within ${timeoutMs}ms.`,
  );
}

/** @param {string[]} files @param {NodeJS.ProcessEnv} env */
function runHttpCases(files, env) {
  const relativeFiles = files.map((file) => path.relative(apiRoot, file));
  const result = spawn(process.execPath, ["--test", "--test-reporter=tap", ...relativeFiles], {
    cwd: apiRoot,
    env,
    timeoutMs: 90_000,
    label: "Node HTTP test runner",
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  const tests = /^# tests (\d+)$/m.exec(result.stdout ?? "");
  const passed = /^# pass (\d+)$/m.exec(result.stdout ?? "");
  if (!tests)
    throw new Error(
      "HTTP test runner produced no TAP test-count summary; refusing to treat file selection as executed HTTP coverage.",
    );
  if (Number(tests[1]) === 0)
    throw new Error("Zero HTTP test cases executed; add actual node:test cases under tests/http.");
  if (result.status !== 0)
    throw new Error(`HTTP test cases failed with exit status ${result.status ?? "unknown"}.`);
  if (!passed || Number(passed[1]) === 0)
    throw new Error(
      "No HTTP test cases passed; skipped-only HTTP files do not satisfy runtime coverage.",
    );
  process.stdout.write(
    `Verified ${tests[1]} executed HTTP cases (${passed[1]} passed) across ${files.length} suite files.\n`,
  );
}

/** @returns {Promise<RunContext>} */
async function prepareRun() {
  const psqlPath = requirePsqlPath();
  const dockerEnv = dockerEnvironment();
  const dockerContext = assertLocalDocker(dockerEnv);

  const nonce = randomBytes(8).toString("hex");
  const projectName = `hypercerts-http-${process.pid}-${nonce}`;
  const postgresUser = `http_${process.pid}_${nonce}`;
  const postgresPassword = randomBytes(32).toString("hex");
  const postgresDatabase = `happyview_http_test_${process.pid}_${nonce}`;
  const sessionSecret = randomBytes(48).toString("hex");
  const tokenEncryptionKey = randomBytes(32).toString("base64");
  const adminToken = `hv_${randomBytes(24).toString("hex")}`;
  const composeEnv = {
    ...dockerEnv,
    POSTGRES_USER: postgresUser,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB: postgresDatabase,
    SESSION_SECRET: sessionSecret,
    TOKEN_ENCRYPTION_KEY: tokenEncryptionKey,
  };

  const tempBase = process.env.RUNNER_TEMP ? path.resolve(process.env.RUNNER_TEMP) : os.tmpdir();
  const tempRoot = await mkdtemp(path.join(tempBase, "hypercerts-http-"));
  const envFile = path.join(tempRoot, "compose.env");
  await writeFile(
    envFile,
    [
      `POSTGRES_USER=${postgresUser}`,
      `POSTGRES_PASSWORD=${postgresPassword}`,
      `POSTGRES_DB=${postgresDatabase}`,
      `SESSION_SECRET=${sessionSecret}`,
      `TOKEN_ENCRYPTION_KEY=${tokenEncryptionKey}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );

  /** @type {ComposeRunner} */
  const compose = (args) =>
    runQuiet("docker", composeArgs(projectName, envFile, args), { env: composeEnv });
  return {
    psqlPath,
    dockerEnv,
    dockerContext,
    projectName,
    postgresUser,
    postgresPassword,
    postgresDatabase,
    adminToken,
    composeEnv,
    tempRoot,
    envFile,
    compose,
    lifecycleState: { ownsProject: false, retainCredentials: false, failure: undefined },
  };
}

/** @param {RunContext} context */
async function validateTaskProject(context) {
  const { lifecycleState } = context;
  /** @type {ComposeConfig} */
  let composeConfig;
  try {
    composeConfig = JSON.parse(context.compose(["config", "--format", "json"]));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Could not read the task Compose configuration before starting services: ${detail}`,
      { cause },
    );
  }
  assertImagesCached(
    imagesFromComposeConfig(composeConfig),
    context.dockerEnv,
    context.dockerContext,
  );
  assertFreshProject(context.compose, context.projectName, context.dockerEnv);
  if (process.env.GITHUB_ENV) {
    await appendFile(
      process.env.GITHUB_ENV,
      `HYPERCERTS_HTTP_TEST_COMPOSE_PROJECT=${context.projectName}\nHYPERCERTS_HTTP_TEST_COMPOSE_ENV_FILE=${context.envFile}\n`,
    );
  }

  lifecycleState.ownsProject = true;
}

/** @param {RunContext} context */
function startTaskServices(context) {
  process.stdout.write(
    `Starting disposable local HTTP test project ${context.projectName} (cached images only).\n`,
  );
  run(
    "docker",
    composeArgs(context.projectName, context.envFile, [
      "up",
      "--pull",
      "never",
      "--detach",
      "--wait",
      "--wait-timeout",
      "180",
    ]),
    {
      env: context.composeEnv,
      timeoutMs: 210_000,
      label: "Task-owned Docker Compose startup",
    },
  );
}

/** @param {RunContext} context @param {string} postgresPort @returns {string} */
function databaseUrl(context, postgresPort) {
  const credentials = `${encodeURIComponent(context.postgresUser)}:${encodeURIComponent(context.postgresPassword)}`;
  return `postgres://${credentials}@127.0.0.1:${postgresPort}/${context.postgresDatabase}`;
}

/**
 * Creates schema hc_validation with the record validator's own migrations, as
 * an operator does before installing the API. HappyView has already created
 * happyview_records by now, which the migration requires.
 * @param {RunContext} context @param {string} postgresPort
 */
function applyValidationSchema(context, postgresPort) {
  const validatorRoot = path.join(apiRoot, "..", "packages", "record-validator");
  run("pnpm", ["--filter", "@hypercerts-org/record-validator", "run", "build"], {
    timeoutMs: 300_000,
    label: "Record validator build",
  });
  run(process.execPath, [path.join(validatorRoot, "dist", "migrate.js")], {
    env: { PATH: process.env.PATH, MIGRATE_DATABASE_URL: databaseUrl(context, postgresPort) },
    label: "Record validator migrations on the disposable database",
  });
}

/** @param {InvalidRecord[]} invalidRecords @returns {string} */
function invalidRecordsSql(invalidRecords) {
  if (invalidRecords.length === 0) return "";
  const values = invalidRecords
    .map(
      ({ uri, cid, collection }) =>
        `(${sqlString(uri)}, ${sqlString(cid)}, ${sqlString(collection)}, '[]'::jsonb, 'http-test')`,
    )
    .join(",\n");
  return `INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)\nVALUES ${values};\n`;
}

/** @param {RunContext} context @param {string} modulesRoot */
async function installApi(context, modulesRoot) {
  const postgresPort = publishedPort(context.compose, "postgres", 5432, context.dockerEnv);
  const happyviewPort = publishedPort(context.compose, "happyview", 3000, context.dockerEnv);
  const baseUrl = `http://127.0.0.1:${happyviewPort}`;
  await waitForHealth(baseUrl);

  const pgEnv = seedEnvironment({
    database: context.postgresDatabase,
    user: context.postgresUser,
    password: context.postgresPassword,
    port: postgresPort,
    psqlPath: context.psqlPath,
  });
  bootstrapAdmin(context.psqlPath, pgEnv, context.adminToken);
  applyValidationSchema(context, postgresPort);

  const localEnv = localProxyEnvironment(process.env);
  const installerEnv = {
    ...localEnv,
    HAPPYVIEW_BASE_URL: baseUrl,
    HAPPYVIEW_ADMIN_TOKEN: context.adminToken,
    // The installer's own schema check runs here against the migrated database.
    HYPERCERTS_VALIDATION_DATABASE_URL: databaseUrl(context, postgresPort),
  };
  run("pnpm", ["--filter", "@hypercerts-org/happyview-modules", "run", "install:api"], {
    cwd: modulesRoot,
    env: installerEnv,
    timeoutMs: 180_000,
    label: "Checkout API manifest install into disposable HappyView",
  });

  /** @param {string} sql */
  const execute = (sql) => psql(context.psqlPath, pgEnv, sql);
  /** @param {SeedRow[]} [rows] @param {InvalidRecord[]} [invalidRecords] */
  const seed = (rows, invalidRecords = []) =>
    execute(`BEGIN;\n${buildSeedInput(pgEnv, rows)}\n${invalidRecordsSql(invalidRecords)}COMMIT;`);
  return { baseUrl, seed, execute };
}

// Suites named *.switch-off.http.test.js run last, after the script variable
// HYPERCERTS_HIDE_INVALID_RECORDS is set to "false"; every other suite runs with
// the default (filtering on).
const SWITCH_OFF_SUFFIX = ".switch-off.http.test.js";

/** @param {string[]} suites @param {Awaited<ReturnType<typeof installApi>>} runtime */
function runHttpSuites(suites, { baseUrl, execute }) {
  const testEnv = {
    ...localProxyEnvironment(process.env),
    HAPPYVIEW_BASE_URL: baseUrl,
  };
  const switchOff = suites.filter((file) => file.endsWith(SWITCH_OFF_SUFFIX));
  const filtering = suites.filter((file) => !switchOff.includes(file));
  process.stdout.write(`Running ${filtering.length} HTTP suite files against ${baseUrl}.\n`);
  runHttpCases(filtering, testEnv);
  if (switchOff.length === 0) return;
  const now = new Date().toISOString();
  execute(
    `INSERT INTO happyview_script_variables (key, value, created_at, updated_at) VALUES ('HYPERCERTS_HIDE_INVALID_RECORDS', 'false', ${sqlString(now)}, ${sqlString(now)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;`,
  );
  process.stdout.write(`Running ${switchOff.length} switch-off HTTP suite files.\n`);
  runHttpCases(switchOff, testEnv);
}

/** @param {unknown} error @param {RunContext} context */
function reportRunFailure(error, context) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  if (!context.lifecycleState.ownsProject) return;
  try {
    const logs = spawn(
      "docker",
      composeArgs(context.projectName, context.envFile, [
        "logs",
        "--no-color",
        "--timestamps",
        "--tail",
        "100",
      ]),
      { env: context.composeEnv },
    );
    if (logs.stdout) process.stderr.write(logs.stdout);
    if (logs.stderr) process.stderr.write(logs.stderr);
  } catch (logError) {
    process.stderr.write(
      `Unable to collect task-owned Compose logs: ${logError instanceof Error ? logError.message : String(logError)}\n`,
    );
  }
}

/** @param {RunContext} context */
async function cleanupRun(context) {
  const { lifecycleState } = context;
  if (lifecycleState.ownsProject) {
    try {
      sharedTeardown({
        compose: context.compose,
        projectName: context.projectName,
        envFile: context.envFile,
        composeFile,
        projectDirectory: apiRoot,
        services,
        dockerEnv: context.dockerEnv,
        composeEnv: context.composeEnv,
      });
    } catch (cleanupError) {
      process.stderr.write(
        `Task-owned Compose teardown failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}\n`,
      );
      lifecycleState.failure ??= cleanupError;
      lifecycleState.retainCredentials = true;
    }
  }
  if (lifecycleState.retainCredentials) {
    const recovery = process.env.GITHUB_ENV
      ? "the workflow always-cleanup step will retry"
      : "retain it for task-scoped manual cleanup";
    process.stderr.write(
      `Retaining task-owned temporary credentials at ${context.envFile}; ${recovery}.\n`,
    );
  } else {
    try {
      await rm(context.tempRoot, { recursive: true, force: true });
    } catch (cleanupError) {
      process.stderr.write(
        `Unable to remove task-owned temporary credentials: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}\n`,
      );
      lifecycleState.failure ??= cleanupError;
    }
  }
}

/**
 * Keep the Compose project, migrations and seed helpers fixed when comparing
 * two checkouts. Only the installed API comes from modulesRoot.
 * @template T
 * @param {string} modulesRoot
 * @param {(runtime: Awaited<ReturnType<typeof installApi>>) => Promise<T>} task
 */
export async function withHttpRuntime(modulesRoot, task) {
  const context = await prepareRun();
  let result;
  try {
    await validateTaskProject(context);
    startTaskServices(context);
    result = await task(await installApi(context, modulesRoot));
  } catch (error) {
    context.lifecycleState.failure = error;
    reportRunFailure(error, context);
    throw error;
  } finally {
    await cleanupRun(context);
  }
  if (context.lifecycleState.failure) throw context.lifecycleState.failure;
  return result;
}

if (import.meta.main) {
  const suites = await findFiles(httpTestRoot, ".http.test.js");
  if (suites.length === 0) {
    throw new Error(
      "No HTTP suites found under tests/http; add at least one *.http.test.js suite.",
    );
  }
  const fixtureModules = await findFiles(fixtureRoot, ".fixture.js");
  const { rows, invalidRecords } = await loadFixtureRows(fixtureModules);
  await withHttpRuntime(apiRoot, async (runtime) => {
    runtime.seed();
    runtime.seed(rows, invalidRecords);
    runHttpSuites(suites, runtime);
  });
}
