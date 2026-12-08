export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Config {
  databaseUrl: string;
  pollIntervalMs: number;
  /** How far before the stored cursor each poll starts, to absorb slow commits. */
  pollOverlapMs: number;
  batchSize: number;
  logLevel: LogLevel;
  port: number;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

function readInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
  problems: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push(
      `${name}=${JSON.stringify(raw)} is not a whole number between ${min} and ${max}. Set ${name} to a value in that range, or unset it to use ${fallback}.`,
    );
    return fallback;
  }
  return value;
}

/** Parses environment variables. Reports every problem at once so one deploy attempt finds them all. */
export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];

  const databaseUrl = env.DATABASE_URL ?? "";
  if (databaseUrl === "") {
    problems.push(
      "DATABASE_URL is not set. The validator reads HappyView's happyview_records table, so set DATABASE_URL to the HappyView PostgreSQL connection string (it must be a direct connection, not a transaction-mode pooler, because LISTEN needs a session).",
    );
  } else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push(
      "DATABASE_URL must start with postgres:// or postgresql://. Set it to the HappyView PostgreSQL connection string.",
    );
  }

  const pollIntervalMs = readInt(env, "POLL_INTERVAL_MS", 30_000, 1_000, 3_600_000, problems);
  const pollOverlapMs = readInt(env, "POLL_OVERLAP_MS", 60_000, 0, 86_400_000, problems);
  const batchSize = readInt(env, "BATCH_SIZE", 200, 1, 5_000, problems);
  const port = readInt(env, "PORT", 8080, 0, 65_535, problems);

  const rawLevel = env.LOG_LEVEL ?? "info";
  let logLevel: LogLevel = "info";
  if ((LOG_LEVELS as readonly string[]).includes(rawLevel)) {
    logLevel = rawLevel as LogLevel;
  } else {
    problems.push(
      `LOG_LEVEL=${JSON.stringify(rawLevel)} is not one of ${LOG_LEVELS.join(", ")}. Set LOG_LEVEL to one of those, or unset it to use info.`,
    );
  }

  if (problems.length > 0) {
    const list = problems.map((p) => `- ${p}`).join("\n");
    throw new ConfigError(`Invalid record-validator configuration:\n${list}`);
  }
  return { databaseUrl, pollIntervalMs, pollOverlapMs, batchSize, logLevel, port };
}
