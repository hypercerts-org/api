import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

test("every explorer query compiles against the built API package and its peers", async (t) => {
  const spec = JSON.parse(
    await readFile(new URL("../../../docs/openapi.json", import.meta.url), "utf8"),
  );
  // Inside this package, self-references use the same exports map as consumers.
  const dir = await mkdtemp(join(import.meta.dirname, "../.samples-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [path, { get }] of Object.entries(spec.paths)) {
    const sample = get["x-codeSamples"]?.find(
      (/** @type {{lang: string}} */ s) => s.lang === "typescript",
    );
    assert.ok(sample?.source, `Missing TypeScript sample for ${path}`);
    await writeFile(join(dir, `${get.operationId}.ts`), sample.source);
  }
  await writeFile(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: "../tsconfig.test.json",
      include: ["*.ts"],
    }),
  );
  execFileSync("tsc", ["--project", dir], { stdio: "inherit" });
});
