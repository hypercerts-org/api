// The deploy workflow's rollback guard (TECH-927 F2) runs the step script from
// .github/workflows/deploy.yml in a throwaway repository: a tag named like the
// remote branch must not stand in for it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const workflow = readFileSync(
  new URL("../../../../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

/** The `run: |` block of the named step, dedented. */
function stepScript(name) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `step "${name}" exists`);
  const run = lines.findIndex((line, index) => index > start && line.trim() === "run: |");
  const indent = lines[run].search(/\S/);
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  const margin = Math.min(...body.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  return body.map((line) => line.slice(margin)).join("\n");
}

// In a git hook, git sets GIT_DIR and the like to the real repository, and they
// win over `cwd`: without them, the commands stay in the throwaway repository.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A repo with a commit on origin/production and an unmerged commit elsewhere. */
function repository() {
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-guard-"));
  git(dir, "init", "-q", "-b", "work");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "user.name", "test");
  git(dir, "commit", "-q", "--allow-empty", "-m", "merged");
  const merged = git(dir, "rev-parse", "HEAD");
  git(dir, "commit", "-q", "--allow-empty", "-m", "unmerged");
  const unmerged = git(dir, "rev-parse", "HEAD");
  git(dir, "update-ref", "refs/remotes/origin/production", merged);
  return { dir, merged, unmerged };
}

function guard(dir, commit, branch) {
  return spawnSync("bash", ["-e", "-c", stepScript("Check the commit is on the deploy branch")], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, COMMIT: commit, BRANCH: branch },
  });
}

test("the rollback guard accepts a commit merged to the branch (F2)", () => {
  const { dir, merged } = repository();
  try {
    assert.equal(guard(dir, merged, "production").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the rollback guard rejects a commit that is not on the branch (F2)", () => {
  const { dir, unmerged } = repository();
  try {
    assert.notEqual(guard(dir, unmerged, "production").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the rollback guard is not fooled by a tag named origin/<branch> (F2)", () => {
  const { dir, unmerged } = repository();
  try {
    // The attack: tag the unmerged commit as "origin/production".
    git(dir, "tag", "origin/production", unmerged);
    assert.notEqual(guard(dir, unmerged, "production").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the rollback guard fails closed when the branch was not fetched (F2)", () => {
  const { dir, merged } = repository();
  try {
    assert.notEqual(guard(dir, merged, "staging").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
