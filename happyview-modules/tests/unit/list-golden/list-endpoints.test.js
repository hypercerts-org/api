import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkLuaBundles } from "../../../tooling/lua-bundles.js";
import { CURSOR_FIXTURE_IDS, casesFor } from "./fixtures.js";
import { listCursorEndpoints, runCases } from "./harness.js";

// Safety net for shared Lua list-helper refactors. Every manifest query that
// takes `cursor` runs against its *generated bundle* (lua/endpoints/*.lua, generated;
// rebuild with `pnpm --filter @hypercerts-org/happyview-modules run build:lua`; edits to lua/shared or lua/src are
// invisible here until you rebuild) with a fake db. Captured SQL, binds and
// outcomes must match the committed golden byte for byte.
//
// Inputs per endpoint: paging/limit/cursor cases, every lexicon filter parameter
// (arrays with many/one/scalar/duplicate/empty values, booleans, scalars), a
// combined all-filters case, and table-driven rejection cases for bad
// sortDirection, limit and cursor shapes. `paged:*` cases return limit+1 rows
// so nextCursor encoding is captured; endpoints answer only their first query
// with rows, later hydration queries see none.
//
// To keep the file reviewable, each distinct SQL text is stored once in a
// leading `{"sql":id,"text":..}` line and calls refer to it by id.
// Regenerate after an intended behaviour change: UPDATE_GOLDEN=1 pnpm test:unit
// The golden runs generated bundles, so stale ones would pass or fail for the wrong reason.
const staleBundles = await checkLuaBundles(fileURLToPath(new URL("../../../", import.meta.url)));
if (staleBundles.length > 0) {
  throw new Error(
    `Generated Lua bundles are stale (${staleBundles.join(", ")}); run \`pnpm --filter @hypercerts-org/happyview-modules run build:lua\` before the list golden test.`,
  );
}

const goldenPath = fileURLToPath(new URL("./list-endpoints.golden.jsonl", import.meta.url));

const endpoints = await listCursorEndpoints();
const records = endpoints.flatMap((endpoint) =>
  runCases(endpoint.source, casesFor(endpoint)).map(({ name, calls, outcome }) => ({
    endpoint: endpoint.id,
    case: name,
    calls,
    outcome,
  })),
);
const actual = serialize(records);

/** One line per distinct SQL text (sorted by id), then one line per case. */
function serialize(cases) {
  const texts = new Map();
  const compact = cases.map((record) => ({
    ...record,
    // The runner encodes an empty Lua table as {}, so an empty call list is not an array.
    calls: (Array.isArray(record.calls) ? record.calls : []).map(({ sql, binds }) => {
      const id = createHash("sha1").update(sql).digest("hex").slice(0, 10);
      texts.set(id, sql);
      return { binds, sql: id };
    }),
  }));
  const sqlLines = [...texts]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([sql, text]) => ({ sql, text }));
  return `${[...sqlLines, ...compact].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function assertEndpointCoverage() {
  const ids = endpoints.map((endpoint) => endpoint.id).sort();
  assert.deepEqual(
    ids,
    [...CURSOR_FIXTURE_IDS].sort(),
    "manifest query set and tests/unit/list-golden/fixtures.js CURSORS differ; add or remove the endpoint there",
  );
}

const succeeded = (record) => record.calls.length > 0 && record.outcome.error === undefined;
const describe = (record) => JSON.stringify(record.outcome).slice(0, 200);

/** Every case in `group` must reach SQL and succeed; an empty group is a fixture bug. */
function assertAllSucceed(endpoint, group, hint) {
  assert.ok(group.length > 0, `${endpoint.id}: no matching fixture cases; ${hint}`);
  for (const record of group) {
    assert.ok(
      succeeded(record),
      `${endpoint.id} [${record.case}]: fixture did not succeed (${describe(record)}); ${hint}`,
    );
  }
}

// Fixture guard, not a behavior test: the golden would happily record a rejected,
// crashed or empty case as "expected", silently pinning nothing. These fail loudly
// if a fixture stops reaching the code paths the golden is meant to cover. Checked
// per sort direction, so a working descending case cannot mask a broken ascending one.
function assertFixturesReachHandlerPaths() {
  for (const endpoint of endpoints) {
    const mine = records.filter((r) => r.endpoint === endpoint.id);
    const named = (...prefixes) => mine.filter((r) => prefixes.some((p) => r.case.startsWith(p)));
    assertAllSucceed(
      endpoint,
      named("cursor:valid:", "cursor:valid+limit=7:"),
      "fix cursorFor in fixtures.js",
    );
    const paged = named("paged:");
    assert.ok(paged.length > 0, `${endpoint.id}: no paged cases`);
    for (const record of paged) {
      assert.ok(
        record.outcome.result?.cursor,
        `${endpoint.id} [${record.case}]: paged case produced no nextCursor (${describe(record)}); fix pageRow in fixtures.js`,
      );
    }
    for (const filter of named("filter:")) {
      assert.ok(
        succeeded(filter),
        `${endpoint.id} [${filter.case}]: filter fixture did not succeed (${describe(filter)}); use a valid value in fixtures.js`,
      );
    }
  }
}

// A failed check leaves the previous golden untouched.
if (process.env.UPDATE_GOLDEN === "1") {
  assertEndpointCoverage();
  assertFixturesReachHandlerPaths();
  writeFileSync(goldenPath, actual);
}

test("every cursor-taking manifest query has a cursor fixture", assertEndpointCoverage);

test("fixtures reach real handler paths for every endpoint", assertFixturesReachHandlerPaths);

test("record URI filters bind distinct values and reject malformed batches before querying", () => {
  for (const endpoint of endpoints.filter(
    ({ id, properties }) => id.includes(".list") && properties.uris,
  )) {
    const cases = records.filter((row) => row.endpoint === endpoint.id);
    const one = cases.find((row) => row.case === "filter:uris:one").calls;
    for (const name of [
      "filter:uris:one-scalar",
      "filter:uris:duplicate",
      "array:uris:100-duplicates",
    ]) {
      assert.deepEqual(
        cases.find((row) => row.case === name).calls,
        one,
        `${endpoint.id}: ${name}`,
      );
    }
    const uri = one[0].binds.find((value) => String(value).startsWith("at://"));
    assert.ok(uri);
    assert.ok(!one[0].sql.includes(uri), `${endpoint.id}: URI should be bound`);
    const invalid = runCases(endpoint.source, [
      {
        name: "wrong collection",
        params: { uris: [uri, "at://did:web:a.invalid/org.example.wrong/r"] },
      },
      { name: "handle authority", params: { uris: uri.replace(/did:[^/]+/, "handle.example") } },
      { name: "query", params: { uris: `${uri}?cid=other` } },
      { name: "fragment", params: { uris: `${uri}#other` } },
      { name: "empty string", params: { uris: "" } },
      { name: "too many", params: { uris: Array(101).fill(uri) } },
    ]);
    for (const { name, calls, outcome } of invalid) {
      assert.match(outcome.error, /^InvalidRequest:/, `${endpoint.id}: ${name}`);
      assert.equal(Object.keys(calls).length, 0);
    }
  }
});

test("opt-in totals preserve page-only behavior when disabled", () => {
  const cases = (endpoint, name) =>
    records.find((record) => record.endpoint === endpoint && record.case === name);
  for (const [endpoint, pageKey, queryError] of [
    ["app.certified.actor.listProfiles", "profiles", "ProfileQueryFailed"],
    ["app.certified.actor.listOrganizations", "actors", "OrganizationQueryFailed"],
    ["app.certified.graph.listEntityFollowing", "entities", "EntityFollowQueryFailed"],
    ["app.certified.feed.getActorLikes", "likes", "LikeQueryFailed"],
    ["app.certified.feed.getActorReposts", "reposts", "RepostQueryFailed"],
    ["app.certified.badge.listBadgeAwards", "badgeAwards", "BadgeAwardQueryFailed"],
    ["app.certified.badge.listBadgeDefinitions", "badgeDefinitions", "BadgeDefinitionQueryFailed"],
    ["app.certified.badge.listBadgeResponses", "badgeResponses", "BadgeResponseQueryFailed"],
    ["app.certified.location.listLocations", "locations", "LocationQueryFailed"],
    ["org.hypercerts.context.listAttachments", "attachments", "AttachmentQueryFailed"],
    ["org.hypercerts.context.listEvaluations", "evaluations", "EvaluationQueryFailed"],
    ["org.hypercerts.context.listMeasurements", "measurements", "MeasurementQueryFailed"],
    [
      "org.hypercerts.context.listAcknowledgements",
      "acknowledgements",
      "AcknowledgementQueryFailed",
    ],
    ["org.hypercerts.entity.listFeatures", "features", "FeatureQueryFailed"],
    ["org.hypercerts.claim.listContributions", "contributions", "ContributionQueryFailed"],
    [
      "org.hypercerts.claim.listContributorInformation",
      "contributorInformation",
      "ContributorInformationQueryFailed",
    ],
    ["org.hypercerts.claim.listRights", "rights", "RightsQueryFailed"],
    ["app.certified.link.listEvmLinks", "evmLinks", "EvmLinkQueryFailed"],
    ["org.hypercerts.vocab.listVocabTags", "vocabTags", "VocabTagQueryFailed"],
    ["org.hypercerts.workscope.listWorkscopeTags", "workscopeTags", "WorkscopeTagQueryFailed"],
    ["org.hypercerts.claim.listActivities", "activities", "ActivityQueryFailed"],
    ["org.hypercerts.collection.listCollections", "collections", "CollectionQueryFailed"],
    ["org.hypercerts.funding.listReceipts", "receipts", "ReceiptQueryFailed"],
  ]) {
    const ordinary = cases(endpoint, "default");
    const disabled = cases(endpoint, "filter:includeTotal=boolean:false");
    assert.deepEqual(
      disabled.calls,
      ordinary.calls,
      `${endpoint}: false uses the original page query`,
    );
    assert.equal(Object.hasOwn(disabled.outcome.result, "totalCount"), false);
    assert.doesNotMatch(disabled.calls[0].sql, /\bCOUNT\s*\(/i);

    const empty = cases(endpoint, "empty:includeTotal");
    assert.deepEqual(empty.outcome.result[pageKey], []);
    assert.equal(empty.outcome.result.totalCount, 0);

    const pastEnd = cases(endpoint, "past-end:includeTotal");
    assert.deepEqual(pastEnd.outcome.result[pageKey], []);
    assert.equal(pastEnd.outcome.result.totalCount, 12);
    assert.equal(Object.hasOwn(pastEnd.outcome.result, "cursor"), false);
    assert.equal(pastEnd.calls.length, 1, `${endpoint}: no hydration on an empty page`);

    const paged = cases(endpoint, "paged:includeTotal");
    assert.equal(paged.outcome.result[pageKey].length, 2);
    assert.equal(paged.outcome.result.totalCount, 12);
    assert.equal(typeof paged.outcome.result.cursor, "string");

    for (const label of ["negative", "fractional", "unsafe", "invalid"]) {
      const invalidCount = cases(endpoint, `error:includeTotal-count-${label}`);
      assert.match(invalidCount.outcome.error, new RegExp(`^${queryError}:`));
    }
    for (const label of ["invalid", "repeated"]) {
      const invalidInput = cases(endpoint, `error:includeTotal-${label}`);
      assert.match(invalidInput.outcome.error, /^InvalidRequest:/);
      assert.equal(Object.keys(invalidInput.calls).length, 0);
    }
  }
  for (const endpoint of [
    "app.certified.actor.searchProfiles",
    "app.certified.actor.searchOrganizations",
    "app.certified.badge.searchBadgeDefinitions",
    "org.hypercerts.claim.searchActivities",
    "org.hypercerts.collection.searchCollections",
  ]) {
    const search = cases(endpoint, "error:includeTotal-on-search");
    assert.match(search.outcome.error, /^InvalidRequest:/);
    assert.equal(Object.keys(search.calls).length, 0);
  }
});

test("relationship lists that always count accept includeTotal without changing their response", () => {
  const cases = (endpoint, name) =>
    records.find((record) => record.endpoint === endpoint && record.case === name);
  for (const [endpoint, countKey, queryError] of [
    ["app.certified.feed.getLikes", "likeCount", "LikeQueryFailed"],
    ["app.certified.feed.getReposts", "repostCount", "RepostQueryFailed"],
    ["app.certified.graph.listActorFollowers", "totalCount", "ActorFollowQueryFailed"],
    ["app.certified.graph.listActorFollowing", "totalCount", "ActorFollowQueryFailed"],
    ["app.certified.graph.listEntityFollowers", "totalCount", "EntityFollowQueryFailed"],
  ]) {
    const ordinary = cases(endpoint, "default");
    assert.equal(ordinary.outcome.result[countKey], 0, `${endpoint}: counts without the flag`);
    for (const value of ["boolean:true", "boolean:false", "string:true", "string:false"]) {
      const flagged = cases(endpoint, `filter:includeTotal=${value}`);
      assert.deepEqual(flagged.calls, ordinary.calls, `${endpoint}: ${value} sends the same query`);
      assert.deepEqual(
        flagged.outcome,
        ordinary.outcome,
        `${endpoint}: ${value} keeps the response`,
      );
    }
    // The shared total check bounds every count at 2^53 - 1, as standard lists do.
    for (const label of ["negative", "fractional", "unsafe", "invalid"]) {
      const invalidCount = cases(endpoint, `error:includeTotal-count-${label}`);
      assert.match(invalidCount.outcome.error, new RegExp(`^${queryError}:`));
    }
    for (const label of ["invalid", "repeated"]) {
      const invalidInput = cases(endpoint, `error:includeTotal-${label}`);
      assert.match(invalidInput.outcome.error, /^InvalidRequest:/);
      assert.equal(Object.keys(invalidInput.calls).length, 0);
    }
  }
});

test("trigram searches bind literal patterns and fall back for short or fragmented terms", () => {
  // searchProfiles lowercases the term before binding it.
  for (const [id, pattern] of [
    ["org.hypercerts.claim.searchActivities", "%AbC !%!_!!\\%"],
    ["org.hypercerts.collection.searchCollections", "%AbC !%!_!!\\%"],
    ["app.certified.actor.searchProfiles", "%abc !%!_!!\\%"],
    ["app.certified.actor.searchOrganizations", "%AbC !%!_!!\\%"],
    ["app.certified.badge.searchBadgeDefinitions", "%AbC !%!_!!\\%"],
  ]) {
    const { source } = endpoints.find((endpoint) => endpoint.id === id);
    const cases = ["  AbC %_!\\  ", "ab", "ab_cd", "%%!", "  "].map((search) => ({
      name: search,
      params: { search },
    }));
    const [indexed, ...fallback] = runCases(source, cases);
    const { sql, binds } = indexed.calls[0];
    assert.doesNotMatch(sql, /AbC/);
    assert.match(sql, /LIKE lower\(\$1\) ESCAPE '!'/);
    assert.equal(binds[0], pattern);
    for (const record of fallback.filter(({ calls }) => calls.length > 0)) {
      assert.doesNotMatch(record.calls[0].sql, /LIKE/, record.case);
    }
  }
});

// The "off" switch must emit today's SQL. Collapsing the visible-records
// expression in the default (filtering) SQL must give exactly the SQL produced
// with HYPERCERTS_HIDE_INVALID_RECORDS=false, and that SQL must not touch hc_validation.
const VISIBLE_RECORDS =
  /\(SELECT r\.\* FROM happyview_records AS r WHERE NOT EXISTS \(SELECT 1 FROM hc_validation\.invalid_records AS i WHERE i\.uri = r\.uri AND i\.cid = r\.cid AND i\.collection = r\.collection\)\) AS (\w+)/g;
const collapseVisibleRecords = (sql) =>
  sql.replace(VISIBLE_RECORDS, (_match, alias) =>
    alias === "happyview_records" ? "happyview_records" : `happyview_records AS ${alias}`,
  );

test("HYPERCERTS_HIDE_INVALID_RECORDS=false emits the unfiltered SQL for every list case", () => {
  for (const endpoint of endpoints) {
    const cases = casesFor(endpoint);
    const on = runCases(endpoint.source, cases);
    for (const setting of ["false", " FALSE "]) {
      const off = runCases(endpoint.source, cases, { HYPERCERTS_HIDE_INVALID_RECORDS: setting });
      assert.equal(off.length, on.length);
      off.forEach((record, index) => {
        const where = `${endpoint.id} [${record.case}] with ${JSON.stringify(setting)}`;
        // The runner encodes an empty Lua table as {}, so an empty call list is not an array.
        const calls = Array.isArray(record.calls) ? record.calls : [];
        const onCalls = Array.isArray(on[index].calls) ? on[index].calls : [];
        assert.equal(calls.length, onCalls.length, where);
        calls.forEach((call, callIndex) => {
          assert.doesNotMatch(call.sql, /hc_validation/, where);
          // The one hand-written alias without AS (feed reactions) keeps its original spelling.
          assert.equal(
            call.sql.replace("happyview_records reaction", "happyview_records AS reaction"),
            collapseVisibleRecords(onCalls[callIndex].sql),
            where,
          );
          assert.deepEqual(call.binds, onCalls[callIndex].binds, where);
        });
      });
    }
  }
});

test("list endpoint SQL, binds and outcomes match the golden snapshot", () => {
  const expected = readFileSync(goldenPath, "utf8");
  if (expected === actual) return;
  const want = expected.split("\n");
  const got = actual.split("\n");
  const changed = [];
  for (let i = 0; i < Math.max(want.length, got.length); i++) {
    if (want[i] !== got[i]) {
      const source = JSON.parse(got[i] || want[i] || "null");
      changed.push(source?.case ? `${source.endpoint} [${source.case}]` : `sql line ${i + 1}`);
    }
  }
  changed.sort((a, b) => Number(a.startsWith("sql")) - Number(b.startsWith("sql")));
  assert.fail(
    `${changed.length} line(s) differ from list-endpoints.golden.jsonl: ${changed.slice(0, 10).join("; ")}. ` +
      "If intended, regenerate with UPDATE_GOLDEN=1 pnpm test:unit and review the diff.",
  );
});
