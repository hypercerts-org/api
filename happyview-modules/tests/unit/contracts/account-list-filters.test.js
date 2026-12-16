// hasOrganizationRecord on listProfiles and searchProfiles, and excludeUnlisted
// on those and on listOrganizations and searchOrganizations (TECH-962).
// excludeUnlisted leaves out only accounts whose visible organization record has
// visibility "unlisted"; filters apply before cursor and limit, and includeTotal
// counts with them. Runs the generated handlers on PGlite with HappyView's schema
// and the validator's migrations.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#139.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk as walkPages } from "../helpers/walk.js";
import { luaPool, runCases } from "../list-cases/harness.js";

const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const PROFILE_LISTS = ["listProfiles", "searchProfiles"];
const ORGANIZATION_LISTS = ["listOrganizations", "searchOrganizations"];

// Accounts in creation order, so filtered-out accounts sit between kept ones on
// every page. `organization` is the organization record's visibility, or
// `null` for a record without one; absent means no organization record.
const accounts = [
  ["did:plc:filterperson1", { profile: true }],
  ["did:plc:filterunlisted1", { profile: true, organization: "unlisted" }],
  ["did:plc:filterpublic1", { profile: true, organization: "public" }],
  ["did:plc:filterorgonlyunlisted", { organization: "unlisted" }],
  ["did:plc:filterprivate", { profile: true, organization: "private" }],
  ["did:plc:filterperson2", { profile: true }],
  ["did:plc:filtercapital", { profile: true, organization: "Unlisted" }],
  ["did:plc:filterunlisted2", { profile: true, organization: "unlisted" }],
  ["did:plc:filterunset", { profile: true, organization: null }],
  ["did:plc:filterorgonlypublic", { organization: "public" }],
  ["did:plc:filterperson3", { profile: true }],
  ["did:plc:filterunlisted3", { profile: true, organization: "unlisted" }],
  ["did:plc:filterpublic2", { profile: true, organization: "public" }],
  ["did:plc:filterorgonlyprivate", { organization: "private" }],
];

const tick = clock();
const rows = accounts.flatMap(([did, account]) => {
  const records = [];
  if (account.profile) records.push([PROFILE, { displayName: `filter ${did}` }]);
  if ("organization" in account) {
    const visibility = account.organization === null ? {} : { visibility: account.organization };
    records.push([ORGANIZATION, { legalName: `filter ${did}`, ...visibility }]);
  }
  return records.map(([collection, value]) =>
    recordRow(did, collection, "self", value, { at: tick().at }),
  );
});
const db = await createDatabase();
// One long-lived Lua worker: starting a process per handler run is the slow part.
const lua = luaPool(1);
after(async () => {
  lua.close();
  await db.close();
});
await seedRecords(db, rows);

const select = (predicate) =>
  accounts
    .filter(([, account]) => predicate(account))
    .map(([did]) => did)
    .toSorted();
const hasOrganization = (account) => "organization" in account;
const unlisted = (account) => account.organization === "unlisted";

// Every request needs the search term on search endpoints.
const withSearch = (endpoint, params) =>
  endpoint.startsWith("search") ? { search: "filter", ...params } : params;

async function call(endpoint, params) {
  const [{ calls, outcome }] = await runHandler(
    db,
    handlerSource(endpoint),
    [{ name: endpoint, params: withSearch(endpoint, params) }],
    undefined,
    lua.run,
  );
  return { calls: Object.values(calls), outcome };
}

async function page(endpoint, params) {
  const { outcome } = await call(endpoint, params);
  assert.ifError(outcome.error);
  const { profiles, actors, cursor, totalCount } = outcome.result;
  return { dids: (profiles ?? actors).map(({ did }) => did), cursor, totalCount };
}

// Walks every page; checks each page but the last is full and nothing repeats.
async function walk(endpoint, params, limit) {
  const pages = await walkPages((next) => page(endpoint, next), {
    ...params,
    limit: String(limit),
  });
  for (const current of pages.slice(0, -1)) {
    assert.equal(current.dids.length, limit, `${endpoint} ${JSON.stringify(params)}: full page`);
  }
  const found = pages.flatMap((current) => current.dids);
  assert.equal(
    new Set(found).size,
    found.length,
    `${endpoint} ${JSON.stringify(params)}: no duplicates`,
  );
  return found.toSorted();
}

const all = async (endpoint, params) =>
  (await page(endpoint, { ...params, limit: "100" })).dids.toSorted();

test("excludeUnlisted keeps organizations whose visibility is another value, such as private or Unlisted (139-6)", async () => {
  for (const endpoint of PROFILE_LISTS) {
    const kept = await all(endpoint, { excludeUnlisted: "true" });
    assert.deepEqual(
      kept,
      select((account) => account.profile && !unlisted(account)),
      endpoint,
    );
    assert.ok(
      kept.includes("did:plc:filterprivate") && kept.includes("did:plc:filtercapital"),
      endpoint,
    );
  }
  for (const endpoint of ORGANIZATION_LISTS) {
    const kept = await all(endpoint, { excludeUnlisted: "true" });
    assert.deepEqual(
      kept,
      select((account) => hasOrganization(account) && !unlisted(account)),
      endpoint,
    );
    assert.ok(
      kept.includes("did:plc:filterorgonlyprivate") && kept.includes("did:plc:filtercapital"),
      endpoint,
    );
  }
});

test("excludeUnlisted=true with visibility=public returns public organizations only (139-8)", async () => {
  for (const endpoint of ORGANIZATION_LISTS) {
    const found = await all(endpoint, { excludeUnlisted: "true", visibility: "public" });
    assert.deepEqual(
      found,
      select((account) => account.organization === "public"),
      endpoint,
    );
  }
});

test("hasOrganizationRecord=true with excludeUnlisted=true returns organizations with a profile that are not unlisted (139-9)", async () => {
  const want = select(
    (account) => account.profile && hasOrganization(account) && !unlisted(account),
  );
  for (const endpoint of PROFILE_LISTS) {
    const found = await all(endpoint, { hasOrganizationRecord: "true", excludeUnlisted: "true" });
    assert.deepEqual(found, want, endpoint);
  }
});

test("organization lists count totalCount without unlisted organizations under excludeUnlisted (139-12)", async () => {
  const want = select((account) => hasOrganization(account) && !unlisted(account));
  for (const endpoint of ORGANIZATION_LISTS) {
    const first = await page(endpoint, {
      excludeUnlisted: "true",
      includeTotal: "true",
      limit: "2",
    });
    assert.equal(first.totalCount, want.length, endpoint);
  }
});

test("filtered lists return full pages and continue the cursor within the filtered set (139-13)", async () => {
  const cases = [
    [PROFILE_LISTS, { hasOrganizationRecord: "false" }, (a) => a.profile && !hasOrganization(a)],
    [PROFILE_LISTS, { hasOrganizationRecord: "true" }, (a) => a.profile && hasOrganization(a)],
    [PROFILE_LISTS, { excludeUnlisted: "true" }, (a) => a.profile && !unlisted(a)],
    [
      PROFILE_LISTS,
      { hasOrganizationRecord: "true", excludeUnlisted: "true" },
      (a) => a.profile && hasOrganization(a) && !unlisted(a),
    ],
    [ORGANIZATION_LISTS, { excludeUnlisted: "true" }, (a) => hasOrganization(a) && !unlisted(a)],
  ];
  for (const [endpoints, filters, predicate] of cases) {
    for (const endpoint of endpoints) {
      for (const sortDirection of ["desc", "asc"]) {
        const params = { ...filters, sortDirection };
        assert.deepEqual(
          await walk(endpoint, params, 2),
          select(predicate),
          `${endpoint} ${JSON.stringify(params)}`,
        );
      }
    }
  }
});

test("excludeUnlisted=false, as a string or a boolean, gives the same queries and response as absent (139-15)", async () => {
  for (const endpoint of [...PROFILE_LISTS, ...ORGANIZATION_LISTS]) {
    for (const extra of [{}, { includeTotal: "true" }]) {
      const absent = await call(endpoint, { limit: "5", ...extra });
      assert.ifError(absent.outcome.error);
      for (const value of ["false", false]) {
        const off = await call(endpoint, { limit: "5", ...extra, excludeUnlisted: value });
        const label = `${endpoint} ${JSON.stringify(extra)} ${typeof value} false`;
        assert.deepEqual(off.calls, absent.calls, `${label}: same queries`);
        assert.deepEqual(off.outcome, absent.outcome, `${label}: same response`);
      }
    }
  }
});

test("without the new parameters, every account of the list is returned and no new filter is added (139-16)", async () => {
  for (const endpoint of PROFILE_LISTS) {
    const { calls } = await call(endpoint, { limit: "100" });
    assert.ok(
      calls.every(({ sql }) => !sql.includes(ORGANIZATION)),
      `${endpoint}: no organization filter`,
    );
    assert.deepEqual(
      await all(endpoint, {}),
      select((account) => account.profile),
      endpoint,
    );
  }
  for (const endpoint of ORGANIZATION_LISTS) {
    const { calls } = await call(endpoint, { limit: "100" });
    assert.ok(
      calls.every(({ sql }) => !sql.includes("unlisted")),
      `${endpoint}: no unlisted filter`,
    );
    assert.deepEqual(await all(endpoint, {}), select(hasOrganization), endpoint);
  }
});

test("malformed or repeated hasOrganizationRecord and excludeUnlisted are rejected with InvalidRequest (139-17)", () => {
  const flags = [
    ...PROFILE_LISTS.flatMap((endpoint) => [
      [endpoint, "hasOrganizationRecord"],
      [endpoint, "excludeUnlisted"],
    ]),
    ...ORGANIZATION_LISTS.map((endpoint) => [endpoint, "excludeUnlisted"]),
  ];
  for (const [endpoint, flag] of flags) {
    for (const value of ["yes", ["true", "true"]]) {
      const label = `${endpoint} ${flag}=${JSON.stringify(value)}`;
      const [{ calls, outcome }] = runCases(handlerSource(endpoint), [
        { name: label, params: withSearch(endpoint, { [flag]: value }) },
      ]);
      assert.match(outcome.error ?? "", /^InvalidRequest: /, label);
      // The harness encodes an empty call list as {}.
      assert.equal(Object.keys(calls).length, 0, `${label}: no query`);
    }
  }
});
