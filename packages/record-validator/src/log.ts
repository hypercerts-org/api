import type { LogLevel } from "./config.js";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** Railway's log list shows only `msg`, so error lines carry the error text there too. */
function withErrorText(msg: string, fields?: Record<string, unknown>): string {
  const text = fields?.error;
  return typeof text === "string" && text !== "" ? `${msg}: ${text}` : msg;
}

/** One JSON object per line on stdout, which Railway and most log shippers parse. */
export function createLogger(level: LogLevel): Logger {
  const emit = (at: LogLevel, msg: string, fields?: Record<string, unknown>) => {
    if (ORDER[at] < ORDER[level]) return;
    const line = at === "error" ? withErrorText(msg, fields) : msg;
    process.stdout.write(
      `${JSON.stringify({ time: new Date().toISOString(), level: at, msg: line, ...fields })}\n`,
    );
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
  };
}

export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export function errorFields(err: unknown): Record<string, unknown> {
  return err instanceof Error
    ? { error: err.message, code: (err as { code?: unknown }).code }
    : { error: String(err) };
}
