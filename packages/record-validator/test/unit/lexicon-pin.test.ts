import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadLexicons } from "../../src/lexicons.js";

const readJson = (relative: string) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8")) as {
    version?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    hypercerts?: { lexiconVersion?: string };
  };

describe("@hypercerts-org/lexicon pin", () => {
  it("is the same version the API package is built against, and the one installed", async () => {
    const validator = readJson("../../package.json");
    const api = readJson("../../../api/package.json");
    const validatorPin = validator.dependencies?.["@hypercerts-org/lexicon"];
    const message =
      "record-validator and packages/api must pin the same @hypercerts-org/lexicon version: the validator would otherwise judge records by different rules than the API contract. Update both package.json files together, then run pnpm install.";
    expect(validatorPin, message).toBe(api.devDependencies?.["@hypercerts-org/lexicon"]);
    expect(validatorPin, message).toBe(api.hypercerts?.lexiconVersion);
    expect((await loadLexicons()).rev, message).toMatch(
      new RegExp(`^${validatorPin?.replaceAll(".", "\\.")}\\+rules\\d+$`),
    );
  });
});
