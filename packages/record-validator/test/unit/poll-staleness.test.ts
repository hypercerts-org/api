import { describe, expect, it } from "vitest";
import { isPollStale } from "../../src/runtime.js";

describe("isPollStale", () => {
  const interval = 10_000; // stale after max(3 * interval, 60 s) = 60 s

  it("is never stale before the worker is active", () => {
    expect(isPollStale(1_000_000, null, null, interval)).toBe(false);
  });

  it("measures from the start of active polling until the first pass succeeds", () => {
    expect(isPollStale(1_059_000, null, 1_000_000, interval)).toBe(false);
    expect(isPollStale(1_061_000, null, 1_000_000, interval)).toBe(true);
  });

  it("measures from the last successful pass once there is one", () => {
    expect(isPollStale(1_100_000, 1_090_000, 1_000_000, interval)).toBe(false);
    expect(isPollStale(1_151_000, 1_090_000, 1_000_000, interval)).toBe(true);
  });
});
