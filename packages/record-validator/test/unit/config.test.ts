import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../../src/config.js";

describe("parseConfig", () => {
  it("applies defaults when only DATABASE_URL is set", () => {
    const config = parseConfig({ DATABASE_URL: "postgres://u:p@h/db" });
    expect(config).toMatchObject({
      pollIntervalMs: 30_000,
      batchSize: 200,
      logLevel: "info",
      port: 8080,
    });
  });

  it("reports every problem at once, each saying what to do", () => {
    let error: unknown;
    try {
      parseConfig({ BATCH_SIZE: "0", POLL_INTERVAL_MS: "soon", LOG_LEVEL: "loud" });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const message = (error as ConfigError).message;
    for (const name of ["DATABASE_URL", "BATCH_SIZE", "POLL_INTERVAL_MS", "LOG_LEVEL"]) {
      expect(message).toContain(name);
    }
    expect(message).toMatch(/set DATABASE_URL to/);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(() => parseConfig({ DATABASE_URL: "mysql://x" })).toThrow(/postgres:\/\//);
  });
});
