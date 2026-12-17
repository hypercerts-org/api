// Regression tests for the API security scan of 2026-11-18 (TECH-927): the
// search term is trimmed in linear time, and listEntityFollowing filters
// malformed follow subjects in SQL with a bounded number of queries.
import assert from "node:assert/strict";
import test from "node:test";
import { handlerSource } from "../helpers/endpoints.js";
import { runCases } from "../list-cases/harness.js";

const ACTOR = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const SEARCHES = [
  "searchActivities",
  "searchCollections",
  "searchProfiles",
  "searchOrganizations",
  "searchBadgeDefinitions",
  "searchActors",
];

/** The search term the handler bound, from its first query, or undefined if none ran. */
function boundTerms(calls) {
  return calls.flatMap(({ binds }) => (Array.isArray(binds) ? binds : Object.values(binds ?? {})));
}

for (const name of SEARCHES) {
  test(`${name} trims a term with a long inner whitespace run quickly and keeps it intact`, () => {
    // 64 KiB of inner whitespace took about 10 s with the old pattern on Lua 5.4.
    const inner = " ".repeat(64 * 1024);
    const started = performance.now();
    const [padded, blank] = runCases(handlerSource(name), [
      { name: "padded", params: { search: `  a${inner}b \t` } },
      { name: "blank", params: { search: ` \t${inner}\n` } },
    ]);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5000, `${name}: took ${Math.round(elapsed)} ms`);
    assert.equal(padded.outcome.error, undefined, `${name}: ${padded.outcome.error}`);
    // The trimmed term keeps the inner run and loses only the outer whitespace.
    const term = `a${inner}b`.toLowerCase();
    assert.ok(
      boundTerms(padded.calls).some((value) => typeof value === "string" && value.includes(term)),
      `${name}: the trimmed term is bound`,
    );
    assert.equal(blank.outcome.error, undefined, `${name}: ${blank.outcome.error}`);
  });
}

function follow(index, subjectUri) {
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  return {
    uri: `at://${ACTOR}/app.certified.graph.entityFollow/f${String(index).padStart(6, "0")}`,
    did: ACTOR,
    cid: `cid-${index}`,
    indexed_at: createdAt,
    record: JSON.stringify({
      $type: "app.certified.graph.entityFollow",
      subject: { uri: subjectUri, cid: "cid" },
      createdAt,
    }),
    sort_timestamp: createdAt.replace(/\.(\d{3})Z$/, ".$1000Z"),
  };
}

test("listEntityFollowing filters malformed subjects in SQL on a plain request", () => {
  const [plain] = runCases(handlerSource("listEntityFollowing"), [
    { name: "plain", params: { actor: ACTOR, limit: "1" } },
  ]);
  assert.equal(plain.outcome.error, undefined, plain.outcome.error);
  const [first] = plain.calls;
  assert.ok(first, "a page query ran");
  assert.match(first.sql, /subject_uri COLLATE "C" ~ '\^at:\/\/did:/);
  assert.match(first.sql, /octet_length\(split_part\(subject_uri, '\/', 3\)\) <= 2048/);
});

test("listEntityFollowing stops after three queries when every row is unusable, with a cursor to resume", () => {
  // Rows the SQL filter would have dropped, as if they slipped through: each
  // query answers with a full page (limit + 2 rows: the scan asks for limit + 1
  // and one more to see whether another page follows) of follows whose subject
  // is not a record URI.
  const page = (offset) =>
    [0, 1, 2].map((index) => follow(offset + index, `at://example${offset + index}.com`));
  const [capped] = runCases(handlerSource("listEntityFollowing"), [
    {
      name: "capped",
      params: { actor: ACTOR, limit: "1" },
      rowsByCall: [page(0), page(10), page(20), page(30), page(40)],
    },
  ]);
  assert.equal(capped.outcome.error, undefined, capped.outcome.error);
  assert.equal(capped.calls.length, 3, "at most three page queries");
  assert.deepEqual(capped.outcome.result.entities, []);
  assert.equal(
    typeof capped.outcome.result.cursor,
    "string",
    "a cursor resumes after the scanned rows",
  );
});

// The old trim, "^%s*(.-)%s*$": Lua's %s is the C locale's isspace, so only
// these six bytes are whitespace (a non-breaking space is not).
const LUA_SPACE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;
const POOL = [" ", "\t", "\n", "\v", "\f", "\r", "a", "Z", "0", "%", "_", "é", " ", "!"];

test("the linear trim gives the same term as the old pattern for every generated input", () => {
  // A seeded generator, so a failure reproduces.
  let seed = 927;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed;
  };
  const inputs = [""];
  for (let i = 0; i < 400; i += 1) {
    const length = next() % 12;
    inputs.push(Array.from({ length }, () => POOL[next() % POOL.length]).join(""));
  }
  // Each input must query exactly as its reference-trimmed term does: same SQL,
  // same binds. A blank term must query as "" does (no text filter).
  const source = handlerSource("searchCollections");
  const results = runCases(
    source,
    inputs.flatMap((search, index) => [
      { name: `raw ${index}`, params: { search } },
      { name: `trimmed ${index}`, params: { search: search.replace(LUA_SPACE, "") } },
    ]),
  );
  inputs.forEach((search, index) => {
    const raw = results[2 * index];
    const trimmed = results[2 * index + 1];
    assert.equal(raw.outcome.error, undefined, JSON.stringify(search));
    assert.deepEqual(raw.calls, trimmed.calls, JSON.stringify(search));
  });
});

test("listEntityFollowing resumes after a capped scan from the last scanned row", () => {
  const page = (offset) =>
    [0, 1, 2].map((index) => follow(offset + index, `at://example${offset + index}.com`));
  const source = handlerSource("listEntityFollowing");
  const [capped] = runCases(source, [
    {
      name: "capped",
      params: { actor: ACTOR, limit: "1" },
      rowsByCall: [page(0), page(10), page(20)],
    },
  ]);
  const cursor = capped.outcome.result.cursor;
  const [resumed] = runCases(source, [
    { name: "resumed", params: { actor: ACTOR, limit: "1", cursor } },
  ]);
  assert.equal(resumed.outcome.error, undefined, resumed.outcome.error);
  // The third scan's page ended at follow 21 (limit + 1 rows of 20, 21, 22 are
  // read, and the cursor points at the last row of the page): the resumed query
  // binds that row's position.
  const binds = resumed.calls[0].binds;
  assert.ok(
    binds.some((value) => typeof value === "string" && value.includes("f000021")),
    `resume position bound: ${JSON.stringify(binds)}`,
  );
});
