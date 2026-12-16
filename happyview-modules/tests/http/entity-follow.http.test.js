import assert from "node:assert/strict";
import test from "node:test";
import { collectionFixtures } from "./fixtures/collections.fixture.js";
import { graphDids, graphUris } from "./fixtures/graph-follows.fixture.js";
import { contractUrl, requireContractTarget } from "./helpers.js";

const baseUrl = requireContractTarget();
const entityFollowCollection = "app.certified.graph.entityFollow";

async function request(nsid, params) {
  const response = await fetch(contractUrl(baseUrl, nsid, params), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { response, body };
}

async function collectPages(nsid, outputKey, params, expectedUris) {
  const items = [];
  let cursor;
  for (let index = 0; index < expectedUris.length; index += 1) {
    const { response, body } = await request(nsid, {
      ...params,
      limit: 1,
      sortDirection: "asc",
      cursor,
    });
    assert.equal(response.status, 200, `${nsid}: ${JSON.stringify(body)}`);
    assert.equal(body.totalCount, expectedUris.length);
    assert.equal(body[outputKey].length, 1);
    const [item] = body[outputKey];
    assert.equal(item.follow.uri, expectedUris[index]);
    items.push(item);
    cursor = body.cursor;
    if (index < expectedUris.length - 1) assert.equal(typeof cursor, "string");
    else assert.equal(Object.hasOwn(body, "cursor"), false);
  }
  return items;
}

test("getEntityFollow returns the earliest tied actor-entity record with its indexed timestamp", async () => {
  const { response, body } = await request("app.certified.graph.getEntityFollow", {
    actor: graphDids.publisher,
    entity: graphUris.followedFeature,
  });

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(
    body.follow.uri,
    `at://${graphDids.publisher}/${entityFollowCollection}/3jzfcijpj2z2a`,
  );
  assert.equal(body.follow.$type, "app.certified.graph.getEntityFollow#entityFollowRecordView");
  assert.equal(body.follow.did, graphDids.publisher);
  assert.equal(body.follow.indexedAt, "2025-03-01T00:00:00.000Z");
  assert.deepEqual(body.follow.record, {
    $type: entityFollowCollection,
    subject: { $type: "app.certified.defs#recordSubject", uri: graphUris.followedFeature },
    createdAt: "2025-02-10T00:00:00.000Z",
  });
});

test("getEntityFollow returns explicit null for an unindexed actor-entity pair", async () => {
  const missingEntity = `at://${graphDids.entityAuthor}/org.hypercerts.entity.feature/3jzfcijpj2z2z`;
  const { response, body } = await request("app.certified.graph.getEntityFollow", {
    actor: graphDids.publisher,
    entity: missingEntity,
  });

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body, { follow: null });
});

test("getEntityFollows preserves URI order and duplicates with explicit targets and raw nullable representatives", async () => {
  const missingEntity = `at://${graphDids.entityAuthor}/org.hypercerts.entity.feature/not-indexed`;
  const entities = [
    graphUris.followedFeature,
    graphUris.unresolvedFeature,
    missingEntity,
    graphUris.followedFeature,
  ];
  const { response, body } = await request("app.certified.graph.getEntityFollows", {
    actor: graphDids.publisher,
    entities,
  });

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(
    body.results.map(({ entity }) => entity),
    entities,
  );
  assert.deepEqual(
    body.results.map(({ follow }) => follow?.uri ?? null),
    [
      `at://${graphDids.publisher}/${entityFollowCollection}/3jzfcijpj2z2a`,
      `at://${graphDids.publisher}/${entityFollowCollection}/3jzfcijpj2z2c`,
      null,
      `at://${graphDids.publisher}/${entityFollowCollection}/3jzfcijpj2z2a`,
    ],
  );
  assert.equal(
    body.results[0].follow.$type,
    "app.certified.graph.getEntityFollow#entityFollowRecordView",
  );
  assert.equal(body.results[0].follow.did, graphDids.publisher);
  assert.equal(body.results[0].follow.record.subject.uri, graphUris.followedFeature);
  assert.equal(Object.hasOwn(body.results[0].follow, "profile"), false);
});

test("listEntityFollowers filters by target, deduplicates tied records, paginates, and returns nullable sidecars", async () => {
  const items = await collectPages(
    "app.certified.graph.listEntityFollowers",
    "followers",
    { entity: graphUris.followedFeature },
    [
      `at://${graphDids.thirdFollower}/${entityFollowCollection}/3jzfcijpj2z2f`,
      `at://${graphDids.publisher}/${entityFollowCollection}/3jzfcijpj2z2a`,
      `at://${graphDids.secondPublisher}/${entityFollowCollection}/3jzfcijpj2z2e`,
    ],
  );

  assert.equal(items[0].did, graphDids.thirdFollower);
  assert.equal(items[0].$type, "app.certified.graph.listEntityFollowers#entityFollowerView");
  assert.equal(items[0].follow.$type, "app.certified.graph.getEntityFollow#entityFollowRecordView");
  assert.equal(items[0].follow.indexedAt, "2025-03-01T00:00:00.000Z");
  assert.equal(items[0].profile, null);
  assert.equal(items[0].organization, null);
  assert.equal(items[1].did, graphDids.publisher);
  assert.equal(items[1].profile.record.displayName, "Graph Fixture Publisher");
  assert.deepEqual(items[1].organization.record.organizationType, ["nonprofit"]);
  assert.equal(items[2].did, graphDids.secondPublisher);
  assert.equal(items[2].profile, null);
  assert.equal(items[2].organization, null);

  const beyondEndCursor = Buffer.from(
    JSON.stringify({
      v: 1,
      d: "desc",
      t: "2020-01-01T00:00:00.000000Z",
      u: `at://${graphDids.publisher}/${entityFollowCollection}/beyond-end`,
    }),
    "utf8",
  ).toString("hex");
  const { response, body } = await request("app.certified.graph.listEntityFollowers", {
    entity: graphUris.followedFeature,
    limit: 1,
    sortDirection: "desc",
    cursor: beyondEndCursor,
  });
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.deepEqual(body.followers, []);
  assert.equal(body.totalCount, 3);
  assert.equal(Object.hasOwn(body, "cursor"), false);
});

test("listEntityFollowing resolves supported feature targets and preserves unresolved target URIs across tied pages", async () => {
  const nsid = "app.certified.graph.listEntityFollowing";
  const actor = graphDids.publisher;
  const expectedFollowUris = [
    `at://${actor}/${entityFollowCollection}/3jzfcijpj2z2a`,
    `at://${actor}/${entityFollowCollection}/3jzfcijpj2z2c`,
    `at://${actor}/${entityFollowCollection}/3jzfcijpj2z2d`,
  ];
  const entities = [];
  let cursor;

  for (let index = 0; index < expectedFollowUris.length; index += 1) {
    const { response, body } = await request(nsid, {
      actor,
      limit: 1,
      sortDirection: "asc",
      cursor,
    });
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.entities.length, 1);
    const [item] = body.entities;
    assert.equal(item.$type, "app.certified.graph.listEntityFollowing#entityFollowingItem");
    assert.equal(item.follow.$type, "app.certified.graph.getEntityFollow#entityFollowRecordView");
    assert.equal(item.follow.uri, expectedFollowUris[index]);
    entities.push(item);
    cursor = body.cursor;
    if (index < expectedFollowUris.length - 1) assert.equal(typeof cursor, "string");
    else assert.equal(Object.hasOwn(body, "cursor"), false);
  }

  assert.equal(entities[0].uri, graphUris.followedFeature);
  assert.equal(
    entities[0].entity.$type,
    "org.hypercerts.collection.listCollectionItems#featureView",
  );
  assert.equal(entities[0].entity.record.title, "Protected forest corridor");
  assert.equal(entities[0].entity.author.did, graphDids.entityAuthor);
  assert.equal(entities[0].entity.author.profile.record.displayName, "Graph Feature Author");
  assert.equal(entities[0].entity.author.organization, null);
  assert.equal(entities[0].follow.indexedAt, "2025-03-01T00:00:00.000Z");

  assert.equal(entities[1].uri, graphUris.unresolvedFeature);
  assert.equal(entities[1].entity, null);
  assert.equal(entities[1].follow.record.subject.uri, graphUris.unresolvedFeature);

  assert.equal(entities[2].uri, graphUris.secondFeature);
  assert.equal(entities[2].entity.record.title, "Community watershed");
});

test("entity following totals match full walks, including unresolved targets only without a type filter", async () => {
  const nsid = "app.certified.graph.listEntityFollowing";
  const actor = graphDids.projectFollower;
  const { overviewCollection, watershedProject, riverProgram } = collectionFixtures;
  const { body: plain } = await request(nsid, { actor, sortDirection: "asc" });
  assert.equal(Object.hasOwn(plain, "totalCount"), false);
  assert.deepEqual(
    plain.entities.map(({ follow }) => follow.uri.split("/").at(-1)),
    ["follow-0", "follow-2", "follow-3", "follow-4", "follow-5", "follow-6", "follow-7"],
  );
  assert.equal(plain.entities.filter(({ entity }) => entity === null).length, 3);
  const projects = [overviewCollection.uri, watershedProject.uri];
  for (const [collectionTypes, uris] of [
    [undefined, plain.entities.map(({ uri }) => uri)],
    ["project", projects],
    [
      ["project", "program", "project"],
      [projects[0], riverProgram.uri, projects[1]],
    ],
    ["Project", []],
  ]) {
    const expected = plain.entities.filter(({ uri }) => uris.includes(uri));
    const params = { actor, collectionTypes, sortDirection: "asc" };
    const off = await request(nsid, { ...params, includeTotal: false });
    assert.deepEqual(off.body, { entities: expected });
    for (const sortDirection of ["asc", "desc"]) {
      const walked = [];
      let cursor;
      do {
        const { response, body } = await request(nsid, {
          ...params,
          sortDirection,
          limit: 1,
          includeTotal: true,
          cursor,
        });
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.equal(body.totalCount, uris.length);
        assert.equal(body.entities.length, uris.length ? 1 : 0);
        walked.push(...body.entities);
        cursor = body.cursor;
        if (cursor) assert.ok(walked.length < uris.length);
      } while (cursor);
      assert.deepEqual(walked, sortDirection === "asc" ? expected : expected.toReversed());
    }
  }
  const cursor = Buffer.from(
    JSON.stringify({
      v: 1,
      d: "desc",
      t: "2020-01-01T00:00:00.000000Z",
      u: plain.entities[0].follow.uri,
    }),
  ).toString("hex");
  const past = await request(nsid, {
    actor,
    cursor,
    collectionTypes: "project",
    includeTotal: true,
  });
  assert.deepEqual(past.body, { entities: [], totalCount: 2 });
});

test("listEntityFollowers always counts and accepts includeTotal without changing the response", async () => {
  const params = { entity: graphUris.followedFeature, limit: 2 };
  const unflagged = await request("app.certified.graph.listEntityFollowers", params);
  assert.equal(unflagged.response.status, 200, JSON.stringify(unflagged.body));
  assert.equal(unflagged.body.totalCount, 3);
  for (const includeTotal of [true, false]) {
    const flagged = await request("app.certified.graph.listEntityFollowers", {
      ...params,
      includeTotal,
    });
    assert.deepEqual(flagged.body, unflagged.body, `includeTotal=${includeTotal}`);
  }
  const invalid = await request("app.certified.graph.listEntityFollowers", {
    ...params,
    includeTotal: "yes",
  });
  assert.equal(invalid.response.status, 500, JSON.stringify(invalid.body));
  assert.match(invalid.body.message, /InvalidRequest: includeTotal must be true or false/);
});

test("entity-follow input failures use the pinned HappyView runtime error response", async () => {
  const cases = [
    ...[
      { includeTotal: "yes" },
      { includeTotal: ["true", "false"] },
      { collectionTypes: "x".repeat(65) },
      { collectionTypes: Array(101).fill("project") },
    ].map((params) => ({
      nsid: "app.certified.graph.listEntityFollowing",
      params: { actor: graphDids.publisher, ...params },
    })),
    {
      nsid: "app.certified.graph.getEntityFollow",
      params: { actor: graphDids.publisher, entity: "not-an-at-uri" },
    },
    {
      nsid: "app.certified.graph.getEntityFollows",
      params: {
        actor: graphDids.publisher,
        entities: [graphUris.followedFeature, "not-an-at-uri"],
      },
    },
    {
      nsid: "app.certified.graph.listEntityFollowers",
      params: { entity: graphUris.followedFeature, limit: 101 },
    },
    {
      nsid: "app.certified.graph.listEntityFollowing",
      params: { actor: graphDids.publisher, limit: 101 },
    },
  ];

  for (const { nsid, params } of cases) {
    const { response, body } = await request(nsid, params);
    assert.equal(response.status, 500, `${nsid}: ${JSON.stringify(body)}`);
    assert.equal(body.error, "script_error");
    assert.equal(body.errorType, "runtime");
    assert.equal(body.method, nsid);
    assert.match(body.message, /InvalidRequest/);
  }
});
