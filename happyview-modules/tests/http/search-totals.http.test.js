import assert from "node:assert/strict";
import test from "node:test";
import { contractUrl, requireContractTarget } from "./helpers.js";

const base = requireContractTarget();

async function get(nsid, params) {
  const response = await fetch(contractUrl(base, nsid, params), {
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

// Every page of a walk, two results at a time.
async function walk(nsid, params) {
  const pages = [];
  let cursor;
  do {
    const page = await get(nsid, { ...params, limit: 2, ...(cursor && { cursor }) });
    pages.push(page);
    cursor = page.cursor;
  } while (cursor);
  return pages;
}

// The five searches count on request (CONTRIBUTING.md "Search endpoints"). A
// blank term applies no text filter, so it counts what the matching list counts.
for (const [search, list, key] of [
  ["org.hypercerts.claim.searchActivities", "org.hypercerts.claim.listActivities", "activities"],
  [
    "org.hypercerts.collection.searchCollections",
    "org.hypercerts.collection.listCollections",
    "collections",
  ],
  [
    "app.certified.badge.searchBadgeDefinitions",
    "app.certified.badge.listBadgeDefinitions",
    "badgeDefinitions",
  ],
  ["app.certified.actor.searchProfiles", "app.certified.actor.listProfiles", "profiles"],
  ["app.certified.actor.searchOrganizations", "app.certified.actor.listOrganizations", "actors"],
]) {
  test(`${search} counts every match on request, in both sort modes`, async () => {
    const listed = await get(list, { limit: 1, includeTotal: true });
    for (const term of ["", "e", "zzzz-absent"]) {
      const plain = await walk(search, { search: term });
      const results = plain.flatMap((page) => page[key]);
      assert.ok(plain.every((page) => !("totalCount" in page)));
      assert.deepEqual(await walk(search, { search: term, includeTotal: false }), plain);
      for (const sortBy of ["createdAt", "relevance"]) {
        for (const sortDirection of ["desc", "asc"]) {
          const params = { search: term, sortBy, sortDirection };
          const counted = await walk(search, { ...params, includeTotal: true });
          const uncounted = await walk(search, params);
          const totals = new Set(counted.map((page) => page.totalCount));
          assert.deepEqual([...totals], [results.length], JSON.stringify(params));
          assert.deepEqual(
            counted.map(({ totalCount, ...page }) => page),
            uncounted,
            JSON.stringify(params),
          );
        }
      }
      if (term === "") assert.equal(results.length, listed.totalCount);
    }
  });
}
