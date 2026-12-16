// The indexed sort timestamp (TECH-1055): hc_record_sort_at (record validator
// migration 012) and the hc_record_sort index (migration 013).
//   - The function returns exactly the value the lists sorted by before
//     (the inline expression below), for edge cases and generated records.
//   - Its value does not depend on the session's TimeZone or DateStyle, which
//     is what makes IMMUTABLE, and so the index, safe.
//   - Writes between page reads show up on the next read.
//   - Plain pages of every chronological list walk the index; pages filtered
//     on a JSON field keep their own index.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, runHandler } from "../../pglite/happyview.js";
import {
  assertPlan,
  createPlanDatabase,
  nodes,
  queryPlan,
  recordParses,
} from "../../pglite/plans.js";

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

// The sort key every list computed inline before migration 012 (createdAtSort.lua
// on main), over columns c (createdAt text), i (indexed_at) and r (created_at).
const PATTERN =
  "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$";
const OLD_SORT = `CASE WHEN jsonb_typeof(doc->'createdAt') = 'string' AND doc->>'createdAt' ~ '${PATTERN}'
  AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamptz')
  THEN (doc->>'createdAt')::timestamptz ELSE COALESCE(i::timestamptz, r::timestamptz) END`;
const NEW_SORT = "hc_record_sort_at(doc->>'createdAt', i, r)";

const ROW = "2026-03-04T05:06:07.123456+00:00";
const CREATED = "2026-01-02T03:04:05Z";

// [name, record JSON, indexed_at, created_at]
const EDGE_CASES = [
  ["Z", { createdAt: "2025-06-01T12:00:00Z" }, ROW, CREATED],
  ["positive offset", { createdAt: "2025-06-01T12:00:00+05:30" }, ROW, CREATED],
  ["negative offset", { createdAt: "2025-06-01T12:00:00-08:00" }, ROW, CREATED],
  ["fraction", { createdAt: "2025-06-01T12:00:00.123456789Z" }, ROW, CREATED],
  ["offset +23:59", { createdAt: "2025-06-01T12:00:00+23:59" }, ROW, CREATED],
  ["-00:00 is unknown offset", { createdAt: "2025-06-01T12:00:00-00:00" }, ROW, CREATED],
  ["no zone", { createdAt: "2025-06-01T12:00:00" }, ROW, CREATED],
  ["lower-case z", { createdAt: "2025-06-01T12:00:00z" }, ROW, CREATED],
  ["impossible date", { createdAt: "2025-02-30T12:00:00Z" }, ROW, CREATED],
  ["hour 24", { createdAt: "2025-01-01T24:00:00Z" }, ROW, CREATED],
  ["second 60", { createdAt: "2025-01-01T00:00:60Z" }, ROW, CREATED],
  ["space separator", { createdAt: "2025-06-01 12:00:00Z" }, ROW, CREATED],
  ["number", { createdAt: 1_717_243_200 }, ROW, CREATED],
  ["object", { createdAt: { at: "2025-06-01T12:00:00Z" } }, ROW, CREATED],
  ["missing", {}, ROW, CREATED],
  ["record is an array", [], ROW, CREATED],
  ["null indexed_at", { createdAt: "bad" }, null, CREATED],
  ["indexed_at as PostgreSQL text", { createdAt: "bad" }, "2026-03-18 10:00:00.123+00", CREATED],
  ["indexed_at with Z", { createdAt: "bad" }, "2026-03-18T10:00:00Z", CREATED],
  ["date-only fallbacks", { createdAt: "bad" }, "2026-01-01", "2026-01-02"],
  ["fallback without seconds", { createdAt: "bad" }, "2026-03-18T10:00Z", CREATED],
  ["fallback without a zone", { createdAt: "bad" }, "2026-03-18T10:00:00", CREATED],
  ["year 1", { createdAt: "0001-01-01T00:00:00Z" }, ROW, CREATED],
  ["year 9999", { createdAt: "9999-12-31T23:59:59.999999Z" }, ROW, CREATED],
];

// Deterministic generated records: valid and invalid createdAt values in many
// zones, around DST changes and leap days, with and without fallbacks.
function generatedCases(count) {
  let seed = 1055;
  const next = (n) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  const zones = [
    "Z",
    "+00:00",
    "+01:00",
    "-05:00",
    "+05:45",
    "+14:00",
    "-12:00",
    "-00:00",
    "",
    "+24:00",
  ];
  return Array.from({ length: count }, (_, index) => {
    const year = 1970 + next(80);
    const created = `${year}-${pad(1 + next(12))}-${pad(1 + next(31))}T${pad(next(25))}:${pad(next(61))}:${pad(next(61))}${next(2) ? `.${pad(next(1000), 3)}` : ""}${zones[next(zones.length)]}`;
    const record = next(10) === 0 ? {} : { createdAt: created };
    return [`generated ${index}`, record, next(8) === 0 ? null : ROW, CREATED];
  });
}

const db = await createDatabase();
after(() => db.close());

async function sortValues(cases, expression) {
  const values = cases.flatMap(([, record, indexed, created]) => [
    JSON.stringify(record),
    indexed,
    created,
  ]);
  const rows = cases
    .map(
      (_, index) => `($${index * 3 + 1}::jsonb, $${index * 3 + 2}::text, $${index * 3 + 3}::text)`,
    )
    .join(", ");
  const { rows: result } = await db.query(
    `SELECT (${expression})::text AS sort_at FROM (VALUES ${rows}) AS t(doc, i, r)`,
    values,
  );
  return result.map(({ sort_at }) => sort_at);
}

test("hc_record_sort_at returns the old sort key for every edge case and 1,000 generated records (B3)", async () => {
  const cases = [...EDGE_CASES, ...generatedCases(1000)];
  await db.exec("SET TimeZone = 'UTC'");
  const before = await sortValues(cases, OLD_SORT);
  const now = await sortValues(cases, NEW_SORT);
  for (const [index, [name]] of cases.entries()) assert.equal(now[index], before[index], name);
  // The generated set exercises the fallback branch as well as createdAt.
  const fallbacks = cases.filter(([, record]) => !record.createdAt).length;
  assert.ok(fallbacks > 50, `${fallbacks} fallbacks`);
});

test("hc_record_sort_at does not depend on TimeZone or DateStyle (B4)", async () => {
  const cases = [...EDGE_CASES, ...generatedCases(1000)];
  const epoch = `extract(epoch FROM ${NEW_SORT})`;
  const results = [];
  for (const zone of ["UTC", "America/New_York", "Asia/Kolkata"]) {
    for (const style of ["ISO, MDY", "SQL, DMY"]) {
      await db.exec(`SET TimeZone = '${zone}'; SET DateStyle = '${style}'`);
      results.push([`${zone} ${style}`, await sortValues(cases, epoch)]);
    }
  }
  await db.exec("RESET TimeZone; RESET DateStyle");
  const [, reference] = results[0];
  for (const [setting, values] of results) assert.deepEqual(values, reference, setting);
});

test("a fallback without a zone is read as UTC, and words such as 'now' are never cast (B4)", async () => {
  await db.exec("SET TimeZone = 'Asia/Kolkata'");
  const { rows } = await db.query(
    `SELECT hc_record_sort_at(NULL, '2026-03-18T10:00:00', 'x')::text AS plain,
            hc_record_sort_at(NULL, 'now', '2026-01-02T03:04:05Z') AS word,
            hc_record_sort_at(NULL, 'today', 'tomorrow') AS none`,
  );
  await db.exec("RESET TimeZone");
  assert.equal(rows[0].plain, "2026-03-18 15:30:00+05:30");
  assert.equal(new Date(rows[0].word).toISOString(), "2026-01-02T03:04:05.000Z");
  assert.equal(rows[0].none, null);
});

test("inserts, createdAt updates and deletes show up on the next page read (B5)", async () => {
  const own = await createDatabase();
  const uri = (n) => `at://did:plc:writer/app.certified.actor.profile/${n}`;
  const insert = (n, createdAt) =>
    own.query(
      "INSERT INTO happyview_records (uri, did, collection, rkey, record, cid, indexed_at, created_at) VALUES ($1, $2, 'app.certified.actor.profile', 'self', $3, $4, $5, $5)",
      [
        uri(n),
        `did:plc:writer${n}`,
        JSON.stringify({ $type: "app.certified.actor.profile", createdAt }),
        `cid${n}`,
        ROW,
      ],
    );
  const page = async () => {
    const [{ outcome }] = await runHandler(own, source("listProfiles"), [
      { name: "page", params: { limit: 10 } },
    ]);
    return outcome.result.profiles.map((profile) => profile.uri);
  };
  await insert(1, "2025-01-01T00:00:00Z");
  await insert(2, "2025-02-01T00:00:00Z");
  assert.deepEqual(await page(), [uri(2), uri(1)]);
  await insert(3, "2025-03-01T00:00:00Z");
  assert.deepEqual(await page(), [uri(3), uri(2), uri(1)]);
  await own.query("UPDATE happyview_records SET record = $2 WHERE uri = $1", [
    uri(1),
    JSON.stringify({ $type: "app.certified.actor.profile", createdAt: "2025-04-01T00:00:00Z" }),
  ]);
  assert.deepEqual(await page(), [uri(1), uri(3), uri(2)]);
  await own.query("DELETE FROM happyview_records WHERE uri = $1", [uri(3)]);
  assert.deepEqual(await page(), [uri(1), uri(2)]);
  await own.close();
});

// Every chronological record list, its response key and the collection it reads.
const LISTS = {
  listReceipts: "receipts",
  listBadgeAwards: "badgeAwards",
  listProfiles: "profiles",
  listOrganizations: "actors",
  listActivities: "activities",
  listCollections: "collections",
  listAttachments: "attachments",
  listEvaluations: "evaluations",
  listAcknowledgements: "acknowledgements",
  listWorkscopeTags: "workscopeTags",
  listContributions: "contributions",
  listBadgeDefinitions: "badgeDefinitions",
  listContributorInformation: "contributors",
  listBadgeResponses: "badgeResponses",
  listFeatures: "features",
  listRights: "rights",
  listEvmLinks: "links",
  listMeasurements: "measurements",
  listVocabTags: "vocabTags",
  listLocations: "locations",
};

const plans = await createPlanDatabase();
after(() => plans.close());

// The fixture receipts and badge responses have URIs that are not AT-URIs
// (receipt1, response1), so their cursors are refused before any query, on
// main as here. For those, the minted cursor gets a valid URI of the list's
// collection: the plan, not the position, is under test.
const FIXTURE_URIS = {
  listReceipts: "at://did:plc:i/org.hypercerts.funding.receipt/zzz",
  listBadgeResponses: "at://did:plc:i/app.certified.badge.response/zzz",
};

async function cursorFor(name, direction) {
  const [{ outcome }] = await runHandler(plans, source(name), [
    { name: "cursor", params: { limit: 2, sortDirection: direction } },
  ]);
  const cursor = outcome.result?.cursor;
  assert.ok(cursor, `${name} returned no cursor: ${JSON.stringify(outcome).slice(0, 300)}`);
  if (!FIXTURE_URIS[name]) return cursor;
  const value = {
    ...JSON.parse(Buffer.from(cursor, "hex").toString("utf8")),
    u: FIXTURE_URIS[name],
  };
  return Buffer.from(JSON.stringify(value), "utf8").toString("hex");
}

// The page's rows come straight from the sort index: between the
// hc_record_sort scan and the nearest Limit above it there is no Sort. (Other
// Sorts, such as a badge award's one-row response lookup, are not the page.)
function assertPageFromIndex(plan, label) {
  const path = (node, target, above = []) => {
    if (node === target) return above;
    for (const child of node.Plans ?? []) {
      const found = path(child, target, [...above, node]);
      if (found) return found;
    }
    return null;
  };
  const scans = nodes(plan).filter((node) => node["Index Name"] === "hc_record_sort");
  assert.ok(scans.length > 0, `${label}: no hc_record_sort scan`);
  for (const scan of scans) {
    const above = path(plan, scan).toReversed();
    const limit = above.findIndex((node) => node["Node Type"] === "Limit");
    const sort = above.findIndex((node) => node["Node Type"] === "Sort");
    assert.ok(
      limit >= 0 && (sort < 0 || limit < sort),
      `${label}: the index scan is sorted before the limit`,
    );
  }
}

for (const name of Object.keys(LISTS)) {
  for (const direction of ["desc", "asc"]) {
    for (const generic of [true, false]) {
      const mode = generic ? "generic" : "custom";
      test(`${name} ${direction} first and cursor pages walk hc_record_sort, ${mode} plan (P1)`, async () => {
        const cursor = await cursorFor(name, direction);
        for (const params of [
          { limit: 25, sortDirection: direction },
          { limit: 25, sortDirection: direction, cursor },
          { limit: 100, sortDirection: direction },
        ]) {
          const plan = await assertPlan(plans, source(name), params, {
            indexes: ["hc_record_sort"],
            seqScan: false,
            generic,
          });
          assertPageFromIndex(plan, `${name} ${JSON.stringify(params)}`);
        }
      });
    }
  }
}

test("a page filtered on a JSON field keeps its own index, not the sort index (P2)", async () => {
  const cases = [
    [
      "listAttachments",
      { subjects: "at://did:plc:missing/org.hypercerts.claim.activity/1" },
      "hc_attachment_subjects",
    ],
    [
      "listMeasurements",
      { subjects: "at://did:plc:missing/org.hypercerts.claim.activity/1" },
      "hc_measurement_subjects",
    ],
    ["listBadgeAwards", { subjects: "did:plc:missing" }, null],
  ];
  for (const [name, params, index] of cases) {
    for (const generic of [true, false]) {
      const plan = await queryPlan(plans, source(name), params, { generic });
      const used = nodes(plan).map((node) => node["Index Name"]);
      assert.ok(
        !used.includes("hc_record_sort"),
        `${name} walks the sort index for a rare filter value`,
      );
      if (index) assert.ok(used.includes(index), `${name} does not use ${index}`);
    }
  }
});

test("the parse counter still flags a plan that casts record::jsonb twice per row", async () => {
  await plans.exec("SET plan_cache_mode = force_generic_plan");
  const { rows } = await plans.query(
    `EXPLAIN (VERBOSE, FORMAT JSON) SELECT r.record::jsonb->>'a', r.record::jsonb->>'b'
     FROM happyview_records AS r JOIN happyview_record_refs AS ref ON ref.source_uri = r.uri
     WHERE r.collection = 'org.hypercerts.claim.activity'`,
  );
  await plans.exec("RESET plan_cache_mode");
  assert.equal(recordParses(rows[0]["QUERY PLAN"][0].Plan), 2);
});
