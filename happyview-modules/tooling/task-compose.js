// Isolation checks shared by every test runner that starts its own disposable Docker
// Compose project (the HTTP runner and the record-validator integration runner).
// A runner may only start, inspect and remove resources that it created itself.
import { spawnSync } from "node:child_process";
import path from "node:path";

/** @typedef {{ cwd?: string; env?: NodeJS.ProcessEnv; input?: string; maxBuffer?: number; timeoutMs?: number; label?: string }} SpawnOptions */
/** @typedef {import('node:child_process').SpawnSyncReturns<string>} SpawnResult */
/** @typedef {(args: string[]) => string} ComposeRunner */

/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] @returns {SpawnResult} */
export function spawn(
  command,
  args,
  {
    cwd = process.cwd(),
    env = process.env,
    input,
    maxBuffer = 16 * 1024 * 1024,
    timeoutMs = 30_000,
    label = `${command} ${args[0] ?? ""}`,
  } = {},
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    input,
    encoding: "utf8",
    maxBuffer,
    timeout: timeoutMs,
  });
  const errorCode = result.error && "code" in result.error ? result.error.code : undefined;
  if (errorCode === "ETIMEDOUT") {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error(
      `${label} timed out after ${timeoutMs}ms; the subprocess was terminated. Check task-owned Docker logs and local service health before retrying.`,
      { cause: result.error },
    );
  }
  if (result.error)
    throw new Error(`${label} could not start: ${result.error.message}`, { cause: result.error });
  return result;
}

/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] @returns {string} */
export function run(command, args, options = {}) {
  const result = spawn(command, args, options);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit status ${result.status ?? "unknown"}`,
    );
  }
  return result.stdout;
}

/** @param {string} command @param {string[]} args @param {SpawnOptions} [options] @returns {string} */
export function runQuiet(command, args, options = {}) {
  const result = spawn(command, args, options);
  if (result.status !== 0) {
    const failure = result.stderr || `exit status ${result.status ?? "unknown"}`;
    throw new Error(`${command} ${args.join(" ")} failed: ${failure}`);
  }
  return result.stdout.trim();
}

/** @returns {NodeJS.ProcessEnv} */
export function dockerEnvironment() {
  const env = { ...process.env };
  delete env.DOCKER_HOST;
  delete env.DOCKER_CONTEXT;
  delete env.DOCKER_TLS_VERIFY;
  delete env.DOCKER_CERT_PATH;
  return env;
}

/** @param {NodeJS.ProcessEnv} env @returns {string} */
export function assertLocalDocker(env) {
  const context = runQuiet("docker", ["context", "show"], { env });
  const endpoint = runQuiet(
    "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}", context],
    { env },
  );
  if (!/^(unix|npipe):\/\//.test(endpoint)) {
    throw new Error(
      `Refusing non-local Docker context ${context} (${endpoint}); test runners may use only a local Docker daemon.`,
    );
  }
  return `${context} (${endpoint})`;
}

/** @param {string} projectName @param {string} envFile @param {string[]} args @param {{ composeFile: string; projectDirectory?: string }} project @returns {string[]} */
export function composeArgs(projectName, envFile, args, { composeFile, projectDirectory }) {
  return [
    "compose",
    "--project-name",
    projectName,
    "--env-file",
    envFile,
    ...(projectDirectory ? ["--project-directory", projectDirectory] : []),
    "-f",
    composeFile,
    ...args,
  ];
}

/** Refuses a Compose project name that already has containers, networks or volumes. @param {ComposeRunner} compose @param {string} projectName @param {NodeJS.ProcessEnv} dockerEnv */
export function assertFreshProject(compose, projectName, dockerEnv) {
  if (compose(["ps", "--all", "--quiet"]))
    throw new Error(`Refusing to reuse non-empty Compose project ${projectName}.`);
  const existing = ["network", "volume"].map((kind) =>
    runQuiet(
      "docker",
      [kind, "ls", "--quiet", "--filter", `label=com.docker.compose.project=${projectName}`],
      { env: dockerEnv },
    ),
  );
  if (existing.some(Boolean))
    throw new Error(
      `Refusing to reuse existing Docker resources for Compose project ${projectName}.`,
    );
}

/** @param {ComposeRunner} compose @param {string} service @param {number} targetPort @param {NodeJS.ProcessEnv} dockerEnv @returns {string} */
export function publishedPort(compose, service, targetPort, dockerEnv) {
  const ids = compose(["ps", "--all", "--quiet", service]).split(/\r?\n/).filter(Boolean);
  const [containerId] = ids;
  if (ids.length !== 1 || !containerId)
    throw new Error(`Expected one task-owned ${service} container, found ${ids.length}.`);

  const portKey = `${targetPort}/tcp`;
  const rawBindings = runQuiet(
    "docker",
    ["inspect", "--format", `{{json (index .NetworkSettings.Ports "${portKey}")}}`, containerId],
    { env: dockerEnv },
  );
  let bindings;
  try {
    bindings = JSON.parse(rawBindings);
  } catch (cause) {
    throw new Error(
      `Docker returned invalid published-port data for ${service}:${targetPort}: ${rawBindings}`,
      { cause },
    );
  }
  if (!Array.isArray(bindings) || bindings.length !== 1) {
    throw new Error(
      `Docker did not report exactly one published binding for ${service}:${targetPort}: ${rawBindings}`,
    );
  }

  const [binding] = bindings;
  const port = Number(binding.HostPort);
  if (
    !["127.0.0.1", "localhost", "::1"].includes(binding.HostIp) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error(
      `Refusing non-loopback ${service} binding ${binding.HostIp}:${binding.HostPort}; test runners may use only localhost.`,
    );
  }
  return String(port);
}

/**
 * Removes the project only after every container in it is confirmed to carry this
 * project's name, this Compose file and an expected service name.
 * @param {{ compose: ComposeRunner; projectName: string; envFile: string; composeFile: string; projectDirectory?: string; services: ReadonlySet<string>; dockerEnv: NodeJS.ProcessEnv; composeEnv: NodeJS.ProcessEnv }} options
 */
export function teardownOwnedProject(options) {
  const { compose, projectName, envFile, composeFile, projectDirectory, services } = options;
  const ids = compose(["ps", "--all", "--quiet"]).split(/\r?\n/).filter(Boolean);
  for (const id of ids) {
    const rawLabels = runQuiet("docker", ["inspect", "--format", "{{json .Config.Labels}}", id], {
      env: options.dockerEnv,
    });
    const labels = /** @type {Record<string, string | undefined>} */ (JSON.parse(rawLabels));
    const configFiles = (labels["com.docker.compose.project.config_files"] ?? "")
      .split(",")
      .map((file) => path.resolve(file));
    const service = labels["com.docker.compose.service"];
    if (
      labels["com.docker.compose.project"] !== projectName ||
      typeof service !== "string" ||
      !services.has(service) ||
      !configFiles.includes(path.resolve(composeFile))
    ) {
      throw new Error(
        `Refusing teardown: container ${id} is not owned by this task's Compose project and file.`,
      );
    }
  }
  run(
    "docker",
    composeArgs(projectName, envFile, ["down", "--volumes", "--timeout", "10"], {
      composeFile,
      ...(projectDirectory && { projectDirectory }),
    }),
    { env: options.composeEnv },
  );
}
