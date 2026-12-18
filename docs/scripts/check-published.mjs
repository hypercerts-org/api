import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run outside the workspace: neither self-references nor workspace links can
// make a missing npm export appear to work. Compile samples, never execute them.
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const [specPath, servicePath, bindingsPath, tag] = process.argv.slice(2);
const spec = read(specPath);
const service = read(servicePath);
const bindings = read(bindingsPath);
const packageId = `${bindings.name}@${bindings.version}`;
assert.ok(
  [`${service.name}@${service.version}`, packageId].includes(tag),
  `Unexpected tag: ${tag}`,
);
assert.equal(spec.info.version, service.version);
assert.equal(spec["x-hypercerts-bindings-version"], bindings.version);

const dir = mkdtempSync(join(tmpdir(), "reference-consumer-"));
try {
  const files = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    const operation = item.get ?? item.post;
    const code = operation["x-codeSamples"]?.find((sample) => sample.lang === "typescript")?.source;
    assert.ok(code?.includes(`from "${bindings.name}"`), `Missing typed call for ${path}`);
    const file = `example-${files.length}.mts`;
    const session =
      service.name === "group-service"
        ? "declare const session: ConstructorParameters<typeof Client>[0];\n"
        : "";
    writeFileSync(join(dir, file), session + code);
    files.push(file);
  }
  assert.ok(files.length, "Empty endpoint catalog");
  const deps = Object.keys(bindings.peerDependencies).concat("typescript", "@types/node");
  const tools = deps.map((name) => {
    const version = bindings.devDependencies[name];
    assert.ok(version, `Missing test version for ${name}`);
    return `${name}@${version}`;
  });
  writeFileSync(join(dir, "package.json"), '{"private":true}');
  const options = { cwd: dir, stdio: "inherit" };
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", packageId, ...tools],
    options,
  );
  execFileSync(
    join(dir, "node_modules/.bin/tsc"),
    [
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--types",
      "node",
      ...files,
    ],
    options,
  );
  console.log(`Checked ${files.length} examples against ${packageId}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
