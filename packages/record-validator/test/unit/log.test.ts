import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/log.js";

function capture(fn: () => void): Record<string, unknown> {
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  fn();
  const line = String(write.mock.calls[0]?.[0]);
  write.mockRestore();
  return JSON.parse(line) as Record<string, unknown>;
}

describe("createLogger", () => {
  afterEach(() => vi.restoreAllMocks());

  it("puts the error text in msg for error lines and keeps the fields", () => {
    const out = capture(() =>
      createLogger("info").error("startup failed", { error: "boom", code: "X" }),
    );
    expect(out).toMatchObject({
      level: "error",
      msg: "startup failed: boom",
      error: "boom",
      code: "X",
    });
  });

  it("leaves msg alone when there is no error text or the level is not error", () => {
    expect(capture(() => createLogger("info").error("bad state"))).toMatchObject({
      msg: "bad state",
    });
    expect(capture(() => createLogger("info").warn("slow", { error: "x" }))).toMatchObject({
      msg: "slow",
    });
  });
});
