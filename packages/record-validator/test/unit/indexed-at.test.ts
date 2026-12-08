import { describe, expect, it } from "vitest";
import { overlapStart, parseIndexedAt } from "../../src/indexed-at.js";

describe("indexed_at formats", () => {
  it("reads HappyView's RFC 3339 and PostgreSQL's text form as the same instant", () => {
    const rfc = parseIndexedAt("2026-06-01T12:00:00.123456789+00:00");
    const pg = parseIndexedAt("2026-06-01 12:00:00.123456+00");
    expect(rfc).not.toBeNull();
    expect(Math.abs((rfc ?? 0) - (pg ?? 1))).toBeLessThan(1);
  });

  it("starts the overlap in the RFC 3339 form so it text-compares with new rows", () => {
    const start = overlapStart("2026-06-01 12:00:30.5+00", 60_000);
    expect(start).toBe("2026-06-01T11:59:30.500+00:00");
    // A row written 10s before the cursor is inside the overlap; one 2 minutes before is not.
    expect("2026-06-01T12:00:20.000000000+00:00" > start).toBe(true);
    expect("2026-06-01T11:58:30.000000000+00:00" > start).toBe(false);
  });

  it("keeps an unparseable cursor as is rather than guessing", () => {
    expect(overlapStart("garbage", 60_000)).toBe("garbage");
  });
});
