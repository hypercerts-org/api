import assert from "node:assert/strict";
import test from "node:test";
import { createViewValidator } from "../../tooling/smoke.js";
import { validatePackageLexicons } from "../../tooling/validate-lexicons.js";
import { locationRecords } from "../fixtures/records.js";
import { actorFixtureDids, seedRows } from "./fixtures/actors.fixture.js";
import { contractUrl, requireContractTarget } from "./helpers.js";

const baseUrl = requireContractTarget();
const { lexicons: fullLexicons, documents } = await validatePackageLexicons();
// Embedded records are opaque to this validator; the view shape is what it checks.
const lexicons = createViewValidator(documents, fullLexicons);
const organizationCollection = "app.certified.actor.organization";
const profileCollection = "app.certified.actor.profile";
const organizationRecords = seedRows.filter(
  ({ collection }) => collection === organizationCollection,
);
const profileRecords = seedRows.filter(({ collection }) => collection === profileCollection);
const publicOrganization = organizationRecords.find(({ did }) => did === actorFixtureDids.alpine);
const profilelessOrganization = organizationRecords.find(
  ({ did }) => did === actorFixtureDids.organizationOnly,
);
const unlistedOrganization = organizationRecords.find(({ did }) => did === actorFixtureDids.forest);
const unlistedProfile = profileRecords.find(({ did }) => did === unlistedOrganization.did);
const pointLocation = locationRecords.find(({ rkey }) => rkey === "3jzfcijpj2z2a");
const blobLocation = locationRecords.find(({ rkey }) => rkey === "3jzfcijpj2z2c");

function recordView(record) {
  return {
    uri: record.uri,
    cid: record.cid,
    indexedAt: record.indexedAt,
    did: record.did,
    record: record.record,
  };
}

// What each fixture organization's location must be; null for every reference that cannot be
// resolved to an indexed app.certified.location record.
function expectedLocation(did) {
  const expected = {
    [actorFixtureDids.alpine]: recordView(pointLocation),
    [actorFixtureDids.forest]: recordView(blobLocation),
    // River pins blobLocation's CID but its URI is pointLocation's: the latest indexed record wins.
    [actorFixtureDids.river]: recordView(pointLocation),
  };
  return expected[did] ?? null;
}

async function get(nsid, params) {
  const response = await fetch(contractUrl(baseUrl, nsid, params));
  const body = await response.json();
  assert.equal(response.status, 200, `${nsid}: ${JSON.stringify(body)}`);
  // Every view the handlers emit must satisfy the shared actorView schema.
  lexicons.assertValidXrpcOutput(nsid, body);
  return body;
}

async function assertDomainError(response, code) {
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.error, "script_error");
  assert.equal(body.errorType, "runtime");
  assert.match(body.message, new RegExp(`^runtime error: ${code}:`));
  assert.doesNotMatch(body.message, /SELECT|happyview_records|at:\/\//);
}

test("getActor returns explicit nulls for a valid DID with no sidecars", async () => {
  const did = "did:web:actor-not-seeded.example%3A443";
  assert.deepEqual(await get("app.certified.actor.getActor", { actor: did }), {
    actor: { did, profile: null, organization: null, location: null },
  });
});

test("getActors serializes sidecars, raw locations, ordered duplicates and nulls", async () => {
  const { profileOnly, forest, river, organizationOnly, unindexedLocation } = actorFixtureDids;
  const actors = [river, profileOnly, organizationOnly, forest, unindexedLocation, river];
  const { actors: views } = await get("app.certified.actor.getActors", { actors });
  assert.deepEqual(
    views,
    actors.map((did) => {
      const profile = profileRecords.find((record) => record.did === did);
      const organization = organizationRecords.find((record) => record.did === did);
      return {
        did,
        profile: profile ? recordView(profile) : null,
        organization: organization ? recordView(organization) : null,
        location: expectedLocation(did),
      };
    }),
  );
  assert.notEqual(views[0].location.cid, views[0].organization.record.location.cid);

  const maximum = await get("app.certified.actor.getActors", {
    actors: Array(100).fill(organizationOnly),
  });
  assert.deepEqual(maximum.actors, Array(100).fill(views[2]));
});

test("getActor returns the full view of an organization with profile and location", async () => {
  const did = actorFixtureDids.alpine;
  assert.deepEqual(await get("app.certified.actor.getActor", { actor: did }), {
    actor: {
      did,
      profile: recordView(profileRecords.find((record) => record.did === did)),
      organization: recordView(publicOrganization),
      location: recordView(pointLocation),
    },
  });
});

test("organization endpoints return the same view per DID as getActors", async () => {
  const dids = organizationRecords.map(({ did }) => did);
  const { actors } = await get("app.certified.actor.getActors", { actors: dids });
  const byDid = new Map(actors.map((view) => [view.did, view]));

  const batch = await get("app.certified.actor.getOrganizations", { actors: dids });
  assert.deepEqual(
    batch.organizations.map(({ organization }) => organization),
    dids.map((did) => byDid.get(did)),
  );
  const listed = await get("app.certified.actor.listOrganizations", { limit: 100 });
  const listedByDid = new Map(listed.actors.map((view) => [view.did, view]));
  for (const did of dids) {
    const { actor } = await get("app.certified.actor.getOrganization", { actor: did });
    assert.deepEqual(actor, byDid.get(did), `getOrganization ${did}`);
    assert.deepEqual(listedByDid.get(did), byDid.get(did), `listOrganizations ${did}`);
  }
});

test("actor query invalid parameters are reported as InvalidRequest", async () => {
  const did = actorFixtureDids.alpine;
  for (const [endpoint, params] of [
    ["getActor", { actor: "bad..example" }],
    ["getOrganization", { actor: "bad..example" }],
    ["getOrganization", { actor: "did:web:example%" }],
    ["getActors", { actors: [did, "example.com"] }],
    ["getActor", { actor: [did, did] }],
    ["getActors", { actors: [did, "did:web:example%"] }],
    ["getActors", { actors: Array(101).fill(did) }],
  ]) {
    const response = await fetch(contractUrl(baseUrl, `app.certified.actor.${endpoint}`, params));
    await assertDomainError(response, "InvalidRequest");
  }
});

// A reserved .invalid handle never resolves, whether or not the resolver is
// reachable, so the account getters that take a handle report the lookup.
test("account getters report an unresolvable handle as HandleResolutionFailed", async () => {
  for (const endpoint of ["getActor", "getProfile", "getOrganization"]) {
    const response = await fetch(
      contractUrl(baseUrl, `app.certified.actor.${endpoint}`, { actor: "nobody.invalid" }),
    );
    await assertDomainError(response, "HandleResolutionFailed");
  }
});

test("getOrganization returns the original sidecar and explicit nullable profile", async () => {
  const withProfile = await get("app.certified.actor.getOrganization", {
    actor: publicOrganization.did,
  });
  assert.deepEqual(withProfile.actor, {
    did: publicOrganization.did,
    profile: recordView(profileRecords[0]),
    organization: recordView(publicOrganization),
    location: recordView(pointLocation),
  });

  const withoutProfile = await get("app.certified.actor.getOrganization", {
    actor: profilelessOrganization.did,
  });
  assert.deepEqual(withoutProfile.actor, {
    did: profilelessOrganization.did,
    profile: null,
    organization: recordView(profilelessOrganization),
    location: null,
  });
});

test("getOrganization reports missing sidecars and listOrganizations rejects unsupported filters", async () => {
  const missing = await fetch(
    contractUrl(baseUrl, "app.certified.actor.getOrganization", {
      actor: "did:web:organization-not-seeded.example",
    }),
  );
  await assertDomainError(missing, "RecordNotFound");

  const unsupportedActorsFilter = await fetch(
    contractUrl(baseUrl, "app.certified.actor.listOrganizations", {
      actors: [publicOrganization.did],
    }),
  );
  await assertDomainError(unsupportedActorsFilter, "InvalidRequest");

  const unaccepted = await fetch(
    contractUrl(baseUrl, "app.certified.actor.listOrganizations", {
      foundedAfter: "2020-01-01T00:00:00Z",
    }),
  );
  await assertDomainError(unaccepted, "InvalidRequest");
});

test("getOrganizations preserves repeated DID occurrences and serializes a missing sidecar as null", async () => {
  const missingDid = "did:web:organization-not-seeded.example";
  const requested = [
    profilelessOrganization.did,
    missingDid,
    publicOrganization.did,
    profilelessOrganization.did,
  ];
  const result = await get("app.certified.actor.getOrganizations", { actors: requested });
  assert.deepEqual(
    result.organizations.map(({ actor }) => actor),
    requested,
  );
  assert.deepEqual(
    result.organizations.map(({ organization }) =>
      organization === null ? null : organization.did,
    ),
    [profilelessOrganization.did, null, publicOrganization.did, profilelessOrganization.did],
  );
  assert.deepEqual(result.organizations[0].organization, {
    did: profilelessOrganization.did,
    profile: null,
    organization: recordView(profilelessOrganization),
    location: null,
  });
  assert.deepEqual(result.organizations[0], result.organizations[3]);
  assert.deepEqual(result.organizations[2].organization.profile, recordView(profileRecords[0]));
  assert.equal(Object.hasOwn(result, "cursor"), false);
});

test("listOrganizations combines exact type and visibility filters and leaves omitted visibility unrestricted", async () => {
  const organizations = await get("app.certified.actor.listOrganizations", { limit: 100 });
  const listedUris = new Set(organizations.actors.map(({ organization }) => organization.uri));
  for (const organization of organizationRecords) assert.ok(listedUris.has(organization.uri));
  const byDid = new Map(organizations.actors.map((actor) => [actor.did, actor]));
  assert.equal(byDid.get(publicOrganization.did).organization.record.visibility, "public");
  assert.equal(byDid.get(profilelessOrganization.did).organization.record.visibility, undefined);
  assert.equal(byDid.get(profilelessOrganization.did).profile, null);
  assert.equal(byDid.get(unlistedOrganization.did).organization.record.visibility, "unlisted");
  assert.equal(
    byDid.get(unlistedOrganization.did).profile.record.displayName,
    unlistedProfile.record.displayName,
  );

  const communityOrCooperative = await get("app.certified.actor.listOrganizations", {
    organizationTypes: ["community", "cooperative"],
    sortDirection: "asc",
    limit: 100,
  });
  const ownDids = new Set(Object.values(actorFixtureDids));
  assert.deepEqual(
    communityOrCooperative.actors.map(({ did }) => did).filter((did) => ownDids.has(did)),
    [actorFixtureDids.alpine, actorFixtureDids.forest, actorFixtureDids.organizationOnly],
  );
  assert.ok(
    communityOrCooperative.actors.every(({ organization }) =>
      organization.record.organizationType.some((type) =>
        ["community", "cooperative"].includes(type),
      ),
    ),
  );

  const communityUnlisted = await get("app.certified.actor.listOrganizations", {
    organizationTypes: ["community"],
    visibility: "unlisted",
    includeTotal: true,
    limit: 100,
  });
  assert.equal(communityUnlisted.totalCount, 1);
  assert.deepEqual(
    communityUnlisted.actors.map(({ did }) => did),
    [actorFixtureDids.forest],
  );
  assert.deepEqual(communityUnlisted.actors[0].organization.record.organizationType, ["community"]);
  assert.equal(communityUnlisted.actors[0].organization.record.visibility, "unlisted");

  const publicOnly = await get("app.certified.actor.listOrganizations", { visibility: "public" });
  assert.ok(
    publicOnly.actors.some(({ organization }) => organization.uri === publicOrganization.uri),
  );
  assert.ok(
    publicOnly.actors.every(({ organization }) => organization.record.visibility === "public"),
  );
  const unlistedOnly = await get("app.certified.actor.listOrganizations", {
    visibility: "unlisted",
  });
  assert.ok(
    unlistedOnly.actors.some(({ organization }) => organization.uri === unlistedOrganization.uri),
  );
  assert.ok(
    unlistedOnly.actors.every(({ organization }) => organization.record.visibility === "unlisted"),
  );
});

test("listOrganizations counts matching records once and returns totals on empty pages", async () => {
  const nsid = "app.certified.actor.listOrganizations";
  const filters = { organizationTypes: ["nonprofit", "cooperative"], visibility: "public" };
  const all = await get(nsid, { ...filters, limit: 100 });
  assert.equal(all.cursor, undefined);
  assert.equal(all.totalCount, undefined);
  // Alpine has both types and must count only once.
  assert.equal(all.actors.filter(({ did }) => did === publicOrganization.did).length, 1);
  const page = await get(nsid, { ...filters, limit: 1, includeTotal: true });
  assert.equal(page.totalCount, all.actors.length);
  assert.deepEqual(page.actors, all.actors.slice(0, 1));
  const cursor = Buffer.from(
    JSON.stringify({
      v: 1,
      d: "desc",
      t: "1900-01-01T00:00:00Z",
      u: publicOrganization.uri,
    }),
  ).toString("hex");
  assert.deepEqual(await get(nsid, { ...filters, includeTotal: true, cursor }), {
    actors: [],
    totalCount: all.actors.length,
  });
  assert.deepEqual(
    await get(nsid, { organizationTypes: ["no-such-fixture"], includeTotal: true }),
    {
      actors: [],
      totalCount: 0,
    },
  );
});

test("searchOrganizations matches full trimmed literal profile text", async () => {
  const result = await get("app.certified.actor.searchOrganizations", {
    search: "  Forest %_ Commons  ",
    actors: [unlistedOrganization.did],
  });
  assert.equal(result.actors.length, 1);
  assert.equal(result.actors[0].did, unlistedOrganization.did);
  assert.equal(result.actors[0].profile.record.displayName, "Forest %_ Commons");
  assert.deepEqual(result.actors[0].organization.record, unlistedOrganization.record);
});

test("searchOrganizations matches legalName case-insensitively, including organizations without a profile", async () => {
  // legalName is absent from the river profile's displayName and description.
  const legalNameOnly = await get("app.certified.actor.searchOrganizations", {
    search: "CATCHMENT trust",
    actors: [actorFixtureDids.river],
  });
  assert.deepEqual(
    legalNameOnly.actors.map(({ did }) => did),
    [actorFixtureDids.river],
  );
  assert.ok(legalNameOnly.actors[0].profile);

  const profileless = await get("app.certified.actor.searchOrganizations", {
    search: "weavers coop",
    actors: [profilelessOrganization.did],
  });
  assert.deepEqual(
    profileless.actors.map(({ did }) => did),
    [profilelessOrganization.did],
  );
  assert.equal(profileless.actors[0].profile, null);

  const noMatch = await get("app.certified.actor.searchOrganizations", {
    search: "community",
    actors: [profilelessOrganization.did],
  });
  assert.deepEqual(noMatch.actors, []);
});

test("listOrganizations paginates stably in both directions without skipping equal-timestamp records", async () => {
  const itemsByDirection = {};
  for (const direction of ["asc", "desc"]) {
    const items = [];
    const totals = new Set();
    let cursor;
    do {
      const page = await get("app.certified.actor.listOrganizations", {
        sortDirection: direction,
        limit: 1,
        includeTotal: true,
        cursor,
      });
      totals.add(page.totalCount);
      assert.equal(page.actors.length, 1);
      items.push(page.actors[0].organization.uri);
      cursor = page.cursor;
    } while (cursor);

    assert.deepEqual([...totals], [items.length]);
    assert.equal(new Set(items).size, items.length);
    for (const organization of organizationRecords) assert.ok(items.includes(organization.uri));
    itemsByDirection[direction] = items;
  }
  assert.deepEqual(itemsByDirection.asc, [...itemsByDirection.desc].reverse());
});

test("getOrganization returns the raw location record, or null when the reference cannot be resolved", async () => {
  const dids = [
    actorFixtureDids.alpine,
    actorFixtureDids.forest,
    actorFixtureDids.river,
    actorFixtureDids.organizationOnly,
    actorFixtureDids.unindexedLocation,
    actorFixtureDids.wrongCollectionLocation,
  ];
  for (const did of dids) {
    const { actor } = await get("app.certified.actor.getOrganization", { actor: did });
    assert.deepEqual(actor.location, expectedLocation(did), did);
    assert.equal(Object.hasOwn(actor, "location"), true, `${did}: key must be present`);
  }
});

test("getOrganizations, listOrganizations and searchOrganizations return the same location per organization", async () => {
  const fixtureDids = [
    actorFixtureDids.alpine,
    actorFixtureDids.forest,
    actorFixtureDids.river,
    actorFixtureDids.organizationOnly,
    actorFixtureDids.unindexedLocation,
    actorFixtureDids.wrongCollectionLocation,
  ];
  const requested = [...fixtureDids, actorFixtureDids.alpine];
  const batch = await get("app.certified.actor.getOrganizations", { actors: requested });
  assert.deepEqual(
    batch.organizations.map(({ organization }) => organization.location),
    requested.map(expectedLocation),
  );

  const listed = await get("app.certified.actor.listOrganizations", { limit: 100 });
  const listedByDid = new Map(listed.actors.map((actor) => [actor.did, actor]));
  for (const did of fixtureDids) {
    assert.deepEqual(listedByDid.get(did).location, expectedLocation(did), did);
  }

  const searched = await get("app.certified.actor.searchOrganizations", {
    search: "Alpine Forest",
    actors: [actorFixtureDids.alpine],
  });
  assert.deepEqual(
    searched.actors.map(({ location }) => location),
    [recordView(pointLocation)],
  );
});
