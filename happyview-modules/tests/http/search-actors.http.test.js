import assert from "node:assert/strict";
import test from "node:test";
import { createViewValidator } from "../../tooling/smoke.js";
import { validatePackageLexicons } from "../../tooling/validate-lexicons.js";
import { actorFixtureDids } from "./fixtures/actors.fixture.js";
import { contractUrl, requireContractTarget } from "./helpers.js";

const baseUrl = requireContractTarget();
const { lexicons: fullLexicons, documents } = await validatePackageLexicons();
const lexicons = createViewValidator(documents, fullLexicons);
const search = "app.certified.actor.searchActors";
// Other suites share the database, so every search is scoped to the actor fixture.
const actors = Object.values(actorFixtureDids);
const { alpine, forest, river, profileOnly, organizationOnly } = actorFixtureDids;

async function get(nsid, params) {
  const response = await fetch(contractUrl(baseUrl, nsid, params));
  const body = await response.json();
  assert.equal(response.status, 200, `${nsid}: ${JSON.stringify(body)}`);
  lexicons.assertValidXrpcOutput(nsid, body);
  return body;
}

const dids = (body) => body.actors.map(({ did }) => did).toSorted();

async function walk(params) {
  const pages = [];
  let cursor;
  do {
    pages.push(await get(search, { ...params, actors, limit: 2, ...(cursor && { cursor }) }));
    cursor = pages.at(-1).cursor;
  } while (cursor);
  return pages;
}

test("searchActors finds accounts by display name or legal name, one view per account", async () => {
  for (const [term, expected] of [
    // Display names; river's description mentions forests but is not searched.
    ["forest", [alpine, forest]],
    // A legal name, on an organization without a profile.
    ["bumthang weavers", [organizationOnly]],
    // A legal name, and the same account's display name.
    ["chhu", [river]],
    ["river", [river]],
    ["zzzz-absent", []],
  ]) {
    assert.deepEqual(dids(await get(search, { search: term, actors })), expected.toSorted(), term);
  }
  const { actors: found } = await get(search, { search: "bumthang", actors });
  const { actors: viewed } = await get("app.certified.actor.getActors", {
    actors: [organizationOnly],
  });
  assert.deepEqual(found, viewed);
  assert.equal(found[0].profile, null);
  assert.equal(Object.hasOwn(found[0], "handle"), false);
});

test("searchActors filters by organization record and unlisted visibility", async () => {
  const everyone = await get(search, { search: "", actors, limit: 100 });
  assert.deepEqual(dids(everyone), actors.toSorted());
  const people = await get(search, { search: "", actors, hasOrganizationRecord: false });
  assert.deepEqual(dids(people), [profileOnly]);
  const organizations = await get(search, { search: "", actors, hasOrganizationRecord: true });
  assert.deepEqual(dids(organizations), actors.filter((did) => did !== profileOnly).toSorted());
  const listed = await get(search, { search: "", actors, excludeUnlisted: true, limit: 100 });
  assert.deepEqual(dids(listed), actors.filter((did) => did !== forest).toSorted());
});

test("searchActors pages agree with totalCount in both sort modes", async () => {
  for (const term of ["", "forest", "o"]) {
    for (const sortBy of ["createdAt", "relevance"]) {
      for (const sortDirection of ["desc", "asc"]) {
        const params = { search: term, sortBy, sortDirection };
        const counted = await walk({ ...params, includeTotal: true });
        const uncounted = await walk(params);
        const results = uncounted.flatMap((page) => page.actors.map(({ did }) => did));
        assert.equal(new Set(results).size, results.length, JSON.stringify(params));
        assert.deepEqual(
          [...new Set(counted.map((page) => page.totalCount))],
          [results.length],
          JSON.stringify(params),
        );
        assert.deepEqual(
          counted.map(({ totalCount, ...page }) => page),
          uncounted,
          JSON.stringify(params),
        );
      }
    }
  }
});

test("searchActors reports invalid parameters as InvalidRequest", async () => {
  for (const params of [
    {},
    { search: "forest", actors: "example.com" },
    { search: "forest", sortBy: "score" },
    { search: "forest", uris: `at://${alpine}/app.certified.actor.profile/self` },
  ]) {
    const response = await fetch(contractUrl(baseUrl, search, params));
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.match(body.message, /^runtime error: InvalidRequest:/, JSON.stringify(params));
  }
});
