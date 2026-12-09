// Runs the integration tests against a task-owned, disposable PostgreSQL started
// with Docker Compose. Only the Compose project created here is ever started or
// removed; other containers, networks and volumes are never touched.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const composeFile = path.join(packageRoot, "docker-compose.test.yml");

// Same digest the HTTP tests use. CI pulls it; set RECORD_VALIDATOR_TEST_POSTGRES_IMAGE
// to use another PostgreSQL image already cached locally.
const defaultImage =
  "postgres:17.6-alpine@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94";
const image = process.env.RECORD_VALIDATOR_TEST_POSTGRES_IMAGE ?? defaultImage;

function run(command, args, { env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw new Error(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  return result.stdout?.trim() ?? "";
}

if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix://")) {
  throw new Error(
    `Refusing to run: DOCKER_HOST=${process.env.DOCKER_HOST} is not a local socket. Unset DOCKER_HOST so the disposable database runs on this machine.`,
  );
}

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
} = process.env;

const compose = (args, options) =>
  run(
    "docker",
    ["compose", "--project-name", project, "--env-file", envFile, "-f", composeFile, ...args],
    { env: composeEnv, ...options },
  );

let started = false;
let failure;
try {
  run("pnpm", ["run", "build"]);
  started = true;
  compose(["up", "--detach", "--wait", "--pull", "never"]);
  const mapping = compose(["port", "postgres", "5432"], { capture: true });
  const port = mapping.split(":").at(-1);
  const databaseUrl = `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;
  run("pnpm", ["exec", "vitest", "run", "--project", "integration"], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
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
      compose(["down", "--volumes", "--timeout", "10"]);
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
