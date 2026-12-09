import { beforeAll, describe, expect, it } from "vitest";
import { type LexiconSet, loadLexicons } from "../../src/lexicons.js";
import { checkRecord, cleanText } from "../../src/validate.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const activity = {
  $type: ACTIVITY,
  title: "Planted trees",
  shortDescription: "We planted trees",
  createdAt: "2026-01-01T00:00:00.000Z",
};

let lexicons: LexiconSet;
beforeAll(async () => {
  lexicons = await loadLexicons();
});

describe("loadLexicons", () => {
  it("covers only org.hypercerts.* and app.certified.* records", () => {
    expect(lexicons.schemas.has(ACTIVITY)).toBe(true);
    for (const collection of lexicons.schemas.keys()) {
      expect(collection).toMatch(/^(org\.hypercerts|app\.certified)\./);
    }
  });
});

describe("checkRecord", () => {
  it("accepts a valid record", () => {
    expect(checkRecord(lexicons, ACTIVITY, JSON.stringify(activity))).toEqual({ status: "valid" });
  });

  it.each([
    ["a missing required key", { ...activity, shortDescription: undefined }, "required_key", []],
    ["a wrong field type", { ...activity, title: 5 }, "invalid_type", ["title"]],
  ])("maps %s to a code, path and message", (_name, record, code, path) => {
    const result = checkRecord(lexicons, ACTIVITY, JSON.stringify(record));
    expect(result).toMatchObject({ status: "invalid", errors: [{ code, path }] });
  });

  it("reports text that is not JSON as a failure instead of throwing", () => {
    const result = checkRecord(lexicons, ACTIVITY, "{not json");
    expect(result).toMatchObject({ status: "invalid", errors: [{ code: "invalid_json" }] });
  });

  it("does not judge collections it has no Lexicon for", () => {
    expect(checkRecord(lexicons, "org.hypercerts.nope.unknown", "{}")).toEqual({
      status: "unknown-collection",
    });
  });
});

describe("cleanText", () => {
  it("removes what PostgreSQL jsonb rejects: lone surrogates and NUL", () => {
    const text = cleanText("a\ud800b\u0000c\udfff", 100);
    expect(text).toBe("a\uFFFDb\uFFFDc\uFFFD");
    expect(JSON.parse(JSON.stringify(text))).toBe(text);
    expect(text.isWellFormed()).toBe(true);
  });

  it("truncates on code points, never inside a surrogate pair", () => {
    const text = cleanText("😀".repeat(10), 3);
    expect(text).toBe("😀😀😀…");
    expect(text.isWellFormed()).toBe(true);
  });
});
