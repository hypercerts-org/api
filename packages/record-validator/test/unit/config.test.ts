import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig, parseMigrateConfig } from "../../src/config.js";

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

describe("parseMigrateConfig", () => {
  it("prefers MIGRATE_DATABASE_URL and reads the runtime role", () => {
    expect(
      parseMigrateConfig({
        MIGRATE_DATABASE_URL: "postgres://owner@h/db",
        DATABASE_URL: "postgres://runtime@h/db",
        RUNTIME_DB_ROLE: "validator",
      }),
    ).toMatchObject({ databaseUrl: "postgres://owner@h/db", runtimeRole: "validator" });
  });

  it("falls back to DATABASE_URL and says what to set when neither exists", () => {
    expect(parseMigrateConfig({ DATABASE_URL: "postgres://o@h/db" }).databaseUrl).toBe(
      "postgres://o@h/db",
    );
    expect(() => parseMigrateConfig({})).toThrow(/Set MIGRATE_DATABASE_URL/);
  });
});
