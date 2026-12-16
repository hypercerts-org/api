// includeTotal on the five record searches (TECH-1062): the total counts the
// visible records matching the term and every filter, before cursor and limit,
// in both sort modes; cursors stay bound to their sort.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#154.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { handlerSource } from "../helpers/endpoints.js";
import { runCases } from "../list-cases/harness.js";
import {
  ALPHA,
  activityUri,
  BETA,
  badgeUri,
  collectionUri,
  DELTA,
  GAMMA,
  SEARCHES,
  searchDatabase,
  TAG_A,
  TAG_B,
} from "./record-search-fixtures.js";

const searches = Object.fromEntries(SEARCHES.map((search) => [search.name, search]));
const database = await searchDatabase();
after(() => database.close());

const SORTS = [
  { sortBy: "createdAt", sortDirection: "desc" },
  { sortBy: "createdAt", sortDirection: "asc" },
  { sortBy: "relevance", sortDirection: "desc" },
  { sortBy: "relevance", sortDirection: "asc" },
];

// Walks a counted search and checks every page reports the expected total and
// the walk visits exactly the expected results.
async function assertCounted(search, params, expected) {
  for (const sort of SORTS) {
    const label = `${search.name} ${JSON.stringify({ ...params, ...sort })}`;
    const { ids, pages } = await database.pages(search, { ...params, ...sort, includeTotal: true });
    assert.deepEqual(ids.toSorted(), expected.toSorted(), label);
    for (const page of pages) assert.equal(page.totalCount, expected.length, label);
  }
}

test("invalid includeTotal fails with the shared message before querying (154-4)", () => {
  for (const { name } of SEARCHES) {
    const [result] = runCases(handlerSource(name), [
      { name, params: { search: "river", includeTotal: "sometimes" } },
    ]);
    assert.equal(result.outcome.error, "InvalidRequest: includeTotal must be true or false", name);
    assert.equal(Object.keys(result.calls).length, 0, name);
  }
});

test("a counted search reports the same total at every limit (154-8)", async () => {
  for (const search of SEARCHES) {
    for (const sort of SORTS) {
      const totals = new Set();
      for (const limit of [1, 2, 3, 100]) {
        const body = await database.ok(search, {
          search: "river",
          ...sort,
          limit,
          includeTotal: true,
        });
        totals.add(body.totalCount);
      }
      assert.deepEqual([...totals], [3], `${search.name} ${JSON.stringify(sort)}`);
    }
  }
});

test("searchActivities counts the term with authors, uris and hasOrganizationRecord (154-9)", async () => {
  const search = searches.searchActivities;
  await assertCounted(search, { search: "river" }, ["r1", "r2", "r3"]);
  await assertCounted(search, { search: "river", authors: [ALPHA] }, ["r1", "r2"]);
  await assertCounted(
    search,
    {
      search: "river",
      uris: [activityUri(ALPHA, "r1"), activityUri(BETA, "r3"), activityUri(BETA, "r4")],
    },
    ["r1", "r3"],
  );
  await assertCounted(search, { search: "river", hasOrganizationRecord: true }, ["r3"]);
  await assertCounted(search, { search: "river", hasOrganizationRecord: false }, ["r1", "r2"]);
});

test("searchCollections counts the term with types, itemUris, tagUris, authors, uris and hasOrganizationRecord (154-9)", async () => {
  const search = searches.searchCollections;
  await assertCounted(search, { search: "river", types: ["project"] }, ["r1", "r3"]);
  await assertCounted(search, { search: "river", itemUris: [activityUri(ALPHA, "r1")] }, [
    "r1",
    "r3",
  ]);
  await assertCounted(search, { search: "river", tagUris: [TAG_A] }, ["r1", "r2"]);
  await assertCounted(search, { search: "river", tagUris: [TAG_A, TAG_B] }, ["r2"]);
  await assertCounted(search, { search: "river", authors: [BETA] }, ["r3"]);
  await assertCounted(search, { search: "river", uris: [collectionUri(ALPHA, "r2")] }, ["r2"]);
  await assertCounted(search, { search: "river", hasOrganizationRecord: false }, ["r1", "r2"]);
  await assertCounted(search, { search: "river", types: ["project"], authors: [ALPHA] }, ["r1"]);
});

test("searchBadgeDefinitions counts the term with badgeTypes, authors and uris (154-9)", async () => {
  const search = searches.searchBadgeDefinitions;
  await assertCounted(search, { search: "river", badgeTypes: ["endorsement"] }, ["r1", "r3"]);
  await assertCounted(search, { search: "river", authors: [BETA] }, ["r3"]);
  await assertCounted(search, { search: "river", uris: [badgeUri(ALPHA, "r2")] }, ["r2"]);
});

test("searchProfiles counts the term with actors, hasOrganizationRecord and excludeUnlisted (154-9)", async () => {
  const search = searches.searchProfiles;
  await assertCounted(search, { search: "river" }, [ALPHA, BETA, GAMMA]);
  await assertCounted(search, { search: "river", actors: [ALPHA, GAMMA, DELTA] }, [ALPHA, GAMMA]);
  await assertCounted(search, { search: "river", hasOrganizationRecord: true }, [BETA, GAMMA]);
  await assertCounted(search, { search: "river", hasOrganizationRecord: false }, [ALPHA]);
  await assertCounted(search, { search: "river", excludeUnlisted: true }, [ALPHA, BETA]);
});

test("searchOrganizations counts the term with actors, organizationTypes, visibility and excludeUnlisted (154-9)", async () => {
  const search = searches.searchOrganizations;
  await assertCounted(search, { search: "river" }, [BETA, GAMMA, DELTA]);
  await assertCounted(search, { search: "river", actors: [BETA, DELTA, ALPHA] }, [BETA, DELTA]);
  await assertCounted(search, { search: "river", organizationTypes: ["nonprofit"] }, [BETA, GAMMA]);
  await assertCounted(search, { search: "river", visibility: "unlisted" }, [GAMMA]);
  await assertCounted(search, { search: "river", visibility: "public" }, [BETA]);
  await assertCounted(search, { search: "river", excludeUnlisted: true }, [BETA, DELTA]);
});

test("totals leave out invalid records and count organizations without a profile (154-16)", async () => {
  // r5 and HIDDEN would match "river" but fail validation; DELTA has no profile.
  const expected = {
    searchActivities: ["r1", "r2", "r3"],
    searchCollections: ["r1", "r2", "r3"],
    searchBadgeDefinitions: ["r1", "r2", "r3"],
    searchProfiles: [ALPHA, BETA, GAMMA],
    searchOrganizations: [BETA, DELTA, GAMMA],
  };
  for (const search of SEARCHES) {
    const body = await database.ok(search, { search: "river", limit: 100, includeTotal: true });
    assert.deepEqual(
      body[search.key].map(search.id).toSorted(),
      expected[search.name],
      search.name,
    );
    assert.equal(body.totalCount, 3, search.name);
  }
  const organizations = await database.ok(searches.searchOrganizations, {
    search: "cooperative",
    includeTotal: true,
  });
  assert.deepEqual(
    organizations.actors.map((actor) => actor.did),
    [DELTA],
  );
  assert.equal(organizations.totalCount, 1);
});

test("counted searches reject a cursor from another sortBy or sortDirection (154-18)", async () => {
  for (const search of SEARCHES) {
    const cursors = {};
    for (const sort of SORTS) {
      const body = await database.ok(search, {
        search: "river",
        ...sort,
        limit: 1,
        includeTotal: true,
      });
      assert.equal(typeof body.cursor, "string", search.name);
      cursors[`${sort.sortBy}:${sort.sortDirection}`] = body.cursor;
    }
    for (const from of SORTS) {
      for (const to of SORTS) {
        if (from === to) continue;
        const label = `${search.name} ${from.sortBy}:${from.sortDirection} -> ${to.sortBy}:${to.sortDirection}`;
        const cursor = cursors[`${from.sortBy}:${from.sortDirection}`];
        const outcome = await database.run(search, {
          search: "river",
          ...to,
          limit: 1,
          includeTotal: true,
          cursor,
        });
        assert.match(String(outcome.error), /^InvalidRequest:/, label);
      }
    }
  }
});
