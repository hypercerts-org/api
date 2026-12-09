import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertFreshProject,
  assertLocalDocker,
  composeArgs,
  dockerEnvironment,
  publishedPort,
  run,
  runQuiet,
  teardownOwnedProject,
} from "../../../happyview-modules/tooling/task-compose.js";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const composeFile = path.join(packageRoot, "docker-compose.test.yml");

// Same digest the HTTP tests use. CI pulls it; set RECORD_VALIDATOR_TEST_POSTGRES_IMAGE
// to use another PostgreSQL image already cached locally.
const defaultImage =
  "postgres:17.6-alpine@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94";
const image = process.env.RECORD_VALIDATOR_TEST_POSTGRES_IMAGE ?? defaultImage;

// Only the disposable Compose project created here is ever started, inspected or removed.
// The shared checks (local Docker only, fresh project, loopback port, label-checked
// teardown) are the same ones the HTTP test runner uses.
const dockerEnv = dockerEnvironment();
assertLocalDocker(dockerEnv);

const nonce = randomBytes(6).toString("hex");
const project = `hypercerts-rv-${process.pid}-${nonce}`;
const user = `rv_${nonce}`;
const password = randomBytes(24).toString("hex");
const database = `rv_test_${nonce}`;
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "hypercerts-rv-"));
const envFile = path.join(tempRoot, "compose.env");
await writeFile(
  envFile,
  `POSTGRES_IMAGE=${image}\nPOSTGRES_USER=${user}\nPOSTGRES_PASSWORD=${password}\nPOSTGRES_DB=${database}\n`,
);
await chmod(envFile, 0o600);

// Compose gives shell variables precedence over --env-file, so drop any inherited
// POSTGRES_* values; the generated env file must be the only source for these four.
const {
  POSTGRES_IMAGE: _image,
  POSTGRES_USER: _user,
  POSTGRES_PASSWORD: _password,
  POSTGRES_DB: _db,
  ...composeEnv
} = dockerEnv;

const projectOptions = { composeFile };
const compose = (args) =>
  runQuiet("docker", composeArgs(project, envFile, args, projectOptions), {
    cwd: packageRoot,
    env: composeEnv,
  });

let started = false;
let failure;
try {
  run("pnpm", ["run", "build"], { cwd: packageRoot, timeoutMs: 300_000 });
  assertFreshProject(compose, project, dockerEnv);
  started = true;
  run(
    "docker",
    composeArgs(project, envFile, ["up", "--detach", "--wait", "--pull", "never"], projectOptions),
    { cwd: packageRoot, env: composeEnv, timeoutMs: 180_000 },
  );
  const port = publishedPort(compose, "postgres", 5432, dockerEnv);
  // The tests refuse to run unless the database they reach holds this token, which only
  // this runner writes. A URL that points anywhere else fails before any other SQL runs.
  const ownerToken = randomBytes(16).toString("hex");
  compose([
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    user,
    "-d",
    database,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE SCHEMA rv_task; CREATE TABLE rv_task.owner (token text NOT NULL); INSERT INTO rv_task.owner VALUES ('${ownerToken}')`,
  ]);
  // The tests never read DATABASE_URL (it may point at a real database); drop it so a
  // mistake cannot reach one.
  const testEnv = { ...process.env };
  delete testEnv.DATABASE_URL;
  delete testEnv.MIGRATE_DATABASE_URL;
  run("pnpm", ["exec", "vitest", "run", "--project", "integration"], {
    cwd: packageRoot,
    timeoutMs: 600_000,
    env: {
      ...testEnv,
      RECORD_VALIDATOR_TEST_DATABASE_URL: `postgres://${user}:${password}@127.0.0.1:${port}/${database}`,
      RECORD_VALIDATOR_TEST_OWNER_TOKEN: ownerToken,
    },
  });
} catch (err) {
  failure = err;
  if (started && /pull|No such image|not found/i.test(String(err))) {
    process.stderr.write(
      `\nIf the image is missing locally, pull ${image} or set RECORD_VALIDATOR_TEST_POSTGRES_IMAGE to a cached PostgreSQL image.\n`,
    );
  }
} finally {
  if (started) {
    try {
      teardownOwnedProject({
        compose,
        projectName: project,
        envFile,
        composeFile,
        services: new Set(["postgres"]),
        dockerEnv,
        composeEnv,
      });
    } catch (err) {
      process.stderr.write(
        `Teardown of Compose project ${project} failed: ${describeFailure(err)}\n`,
      );
      failure ??= err;
    }
  }
  await rm(tempRoot, { recursive: true, force: true });
}
if (failure) {
  process.stderr.write(`${describeFailure(failure)}\n`);
  process.exitCode = 1;
}

function describeFailure(value) {
  if (value instanceof Error) return value.message;
  return typeof value === "string" ? value : JSON.stringify(value);
}
