// The chronological pages of TECH-1055 on the hc_record_sort index (record
// validator migrations 012 and 013; the function itself is tested in
// record-sort-function.test.js).
//   - Writes between page reads show up on the next read.
//   - Plain pages of every chronological list walk the index; pages filtered
//     on a JSON field or an author keep their own path.
//   - Lookups by URI keep the primary key.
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

const ROW = "2026-03-04T05:06:07.123456+00:00";

test("inserts, createdAt updates and deletes show up on the next index-backed page read and cursor walk (B5)", async () => {
  const own = await createDatabase();
  const uri = (n) => `at://did:plc:writer${n}/app.certified.actor.profile/self`;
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
  // Seed enough older filler rows that PostgreSQL naturally walks hc_record_sort
  // instead of choosing a Seq Scan + Sort on a tiny table.
  await own.exec(`
    INSERT INTO happyview_records (uri, did, collection, rkey, record, cid, indexed_at, created_at)
    SELECT 'at://did:plc:filler' || i || '/app.certified.actor.profile/self',
           'did:plc:filler' || i, 'app.certified.actor.profile', 'self',
           jsonb_build_object('$type', 'app.certified.actor.profile', 'createdAt', '2024-01-01T00:00:00Z')::text,
           'cidfiller' || i, '${ROW}', '${ROW}'
    FROM generate_series(1, 500) AS i;
    ANALYZE happyview_records;
  `);
  const page = async (params = { limit: 3 }) => {
    const [{ outcome }] = await runHandler(own, source("listProfiles"), [{ name: "page", params }]);
    return {
      uris: outcome.result.profiles.map((profile) => profile.uri),
      cursor: outcome.result.cursor,
    };
  };
  await insert(1, "2025-01-01T00:00:00Z");
  await insert(2, "2025-02-01T00:00:00Z");
  const plan = await queryPlan(own, source("listProfiles"), { limit: 3 });
  assertPageFromIndex(plan, "B5 listProfiles");

  assert.deepEqual((await page({ limit: 2 })).uris, [uri(2), uri(1)]);
  await insert(3, "2025-03-01T00:00:00Z");
  const first = await page({ limit: 2 });
  assert.deepEqual(first.uris, [uri(3), uri(2)]);
  assert.ok(first.cursor, "B5 cursor expected");
  assert.deepEqual((await page({ limit: 1, cursor: first.cursor })).uris, [uri(1)]);

  // Update record 1's createdAt past record 3, and verify both page 1 and the cursor page reflect it.
  await own.query("UPDATE happyview_records SET record = $2 WHERE uri = $1", [
    uri(1),
    JSON.stringify({ $type: "app.certified.actor.profile", createdAt: "2025-04-01T00:00:00Z" }),
  ]);
  const afterUpdate = await page({ limit: 2 });
  assert.deepEqual(afterUpdate.uris, [uri(1), uri(3)]);
  assert.deepEqual((await page({ limit: 1, cursor: afterUpdate.cursor })).uris, [uri(2)]);

  // Delete record 3 and verify it disappears immediately from index reads.
  await own.query("DELETE FROM happyview_records WHERE uri = $1", [uri(3)]);
  assert.deepEqual((await page({ limit: 2 })).uris, [uri(1), uri(2)]);
  await own.close();
});

test("listWorkscopeTags tolerates malformed indexed_at on both plain and filtered paths (B1, B3)", async () => {
  const own = await createDatabase();
  const uri = "at://did:plc:wsbad/org.hypercerts.workscope.tag/badidx";
  await own.query(
    `INSERT INTO happyview_records (uri, did, collection, rkey, record, cid, indexed_at, created_at)
     VALUES ($1, 'did:plc:wsbad', 'org.hypercerts.workscope.tag', 'badidx', $2, 'cidbad', 'not-a-date', '2025-01-01T00:00:00Z')`,
    [uri, JSON.stringify({ $type: "org.hypercerts.workscope.tag", createdAt: "not-a-date" })],
  );
  for (const params of [{ limit: 10 }, { authors: "did:plc:wsbad", limit: 10 }]) {
    const [{ outcome }] = await runHandler(own, source("listWorkscopeTags"), [
      { name: "ws", params },
    ]);
    assert.equal(outcome.error, undefined, JSON.stringify(params));
    assert.deepEqual(
      outcome.result.workscopeTags.map((tag) => tag.uri),
      [uri],
    );
  }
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
// On a cursor page the scan starts at the cursor: the (sort key, URI) row
// comparison is the scan's Index Cond, not a filter over rows already read.
function assertPageFromIndex(plan, label, { cursor = false } = {}) {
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
  if (cursor) {
    assert.ok(
      scans.some((scan) =>
        /ROW\(hc_record_sort_at\(.*\((\w+\.)?uri \|\| ''::text\)\) [<>] ROW\(/.test(
          scan["Index Cond"] ?? "",
        ),
      ),
      `${label}: the cursor is not part of the index scan's condition`,
    );
  }
}

const UNFILTERED_SEARCHES = [
  "searchActivities",
  "searchCollections",
  "searchProfiles",
  "searchOrganizations",
  "searchBadgeDefinitions",
];

for (const name of Object.keys(LISTS)) {
  for (const direction of ["desc", "asc"]) {
    for (const generic of [true, false]) {
      const mode = generic ? "generic" : "custom";
      test(`${name} ${direction} first, cursor, limit=100 and counted pages walk hc_record_sort, ${mode} plan (P1)`, async () => {
        const cursor = await cursorFor(name, direction);
        for (const params of [
          { limit: 25, sortDirection: direction },
          { limit: 25, sortDirection: direction, cursor },
          { limit: 100, sortDirection: direction },
          { limit: 25, sortDirection: direction, includeTotal: true },
        ]) {
          const plan = await assertPlan(plans, source(name), params, {
            indexes: ["hc_record_sort"],
            seqScan: false,
            generic,
          });
          assertPageFromIndex(plan, `${name} ${JSON.stringify(params)}`, {
            cursor: Boolean(params.cursor),
          });
        }
      });
    }
  }
}

for (const name of UNFILTERED_SEARCHES) {
  for (const direction of ["desc", "asc"]) {
    for (const generic of [true, false]) {
      const mode = generic ? "generic" : "custom";
      test(`${name} unfiltered (search='') ${direction} pages walk hc_record_sort, ${mode} plan (P1)`, async () => {
        const [{ outcome }] = await runHandler(plans, source(name), [
          { name: "cursor", params: { search: "", limit: 2, sortDirection: direction } },
        ]);
        const cursor = outcome.result?.cursor;
        assert.ok(cursor, `${name} returned no cursor`);
        for (const params of [
          { search: "", limit: 25, sortDirection: direction },
          { search: "", limit: 25, sortDirection: direction, cursor },
          { search: "", limit: 25, sortDirection: direction, includeTotal: true },
        ]) {
          const plan = await assertPlan(plans, source(name), params, {
            indexes: ["hc_record_sort"],
            seqScan: false,
            generic,
          });
          assertPageFromIndex(plan, `${name} ${JSON.stringify(params)}`, {
            cursor: Boolean(params.cursor),
          });
        }
      });
    }
  }
}

test("a page filtered on a JSON field or an author keeps its own path, not the sort index (P2)", async () => {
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
    // did:plc:i owns every fixture receipt: a popular author, and a rare one.
    ["listReceipts", { authors: "did:plc:i" }, null],
    ["listReceipts", { authors: "did:plc:missing" }, null],
    ["listBadgeAwards", { responses: "accepted" }, null],
  ];
  for (const [name, params, index] of cases) {
    for (const generic of [true, false]) {
      const plan = await queryPlan(plans, source(name), params, { generic });
      const used = nodes(plan).map((node) => node["Index Name"]);
      assert.ok(
        !used.includes("hc_record_sort"),
        `${name} ${JSON.stringify(params)} walks the sort index`,
      );
      if (index) assert.ok(used.includes(index), `${name} does not use ${index}`);
    }
  }
});

// PostgreSQL can match uri = ANY (...) to an index's third column and scan
// every entry of the collection for it (PostgreSQL 18 skip-scans the sort
// column; 17 reads the collection's range). The index stores the URI as
// (uri || ''), so a lookup by URI never becomes a condition on this index and
// keeps the primary key.
test("the sort index cannot serve a lookup by URI, even as the only index (S3)", async () => {
  const own = await createDatabase();
  const { rows } = await own.query(
    "SELECT indexname FROM pg_indexes WHERE tablename = 'happyview_records' AND indexname <> 'hc_record_sort'",
  );
  await own.exec("ALTER TABLE happyview_records DROP CONSTRAINT IF EXISTS happyview_records_pkey");
  for (const { indexname } of rows) await own.exec(`DROP INDEX IF EXISTS "${indexname}"`);
  await own.exec("SET enable_seqscan = off");
  for (const lookup of ["uri = ANY ($1::text[])", "uri = ($1::text[])[1]"]) {
    const { rows: plan } = await own.query(
      `EXPLAIN (FORMAT JSON) SELECT uri FROM happyview_records WHERE collection = 'org.hypercerts.claim.activity' AND ${lookup}`,
      [["at://did:plc:a/org.hypercerts.claim.activity/1"]],
    );
    const scans = nodes(plan[0]["QUERY PLAN"][0].Plan).filter(
      (node) => node["Index Name"] === "hc_record_sort",
    );
    assert.ok(scans.length > 0, `${lookup}: the plan does not read the sort index`);
    for (const scan of scans) {
      assert.doesNotMatch(scan["Index Cond"] ?? "", /\buri = /, `${lookup} is an index condition`);
    }
  }
  await own.close();
});

test("lookups by URI never read the sort index (S3)", async () => {
  const uris = async (collection) =>
    (
      await plans.query(
        "SELECT uri FROM happyview_records WHERE collection = $1 ORDER BY uri LIMIT 100",
        [collection],
      )
    ).rows.map((row) => row.uri);
  const activities = await uris("org.hypercerts.claim.activity");
  const cases = [
    ["listActivities", { uris: activities }],
    ["searchActivities", { search: "test", uris: activities }],
    ["listCollections", { uris: await uris("org.hypercerts.collection") }],
    ["listContributions", { uris: await uris("org.hypercerts.claim.contribution") }],
    [
      "listContributorInformation",
      { uris: await uris("org.hypercerts.claim.contributorInformation") },
    ],
    [
      "searchBadgeDefinitions",
      { search: "ltd", uris: await uris("app.certified.badge.definition") },
    ],
  ];
  for (const [name, params] of cases) {
    assert.ok(params.uris.length > 0, `${name}: no fixture URIs`);
    for (const generic of [true, false]) {
      const plan = await queryPlan(plans, source(name), params, { generic });
      const used = nodes(plan).map((node) => node["Index Name"]);
      assert.ok(
        !used.includes("hc_record_sort"),
        `${name} ${generic ? "generic" : "custom"}: reads the sort index for a URI lookup`,
      );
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
