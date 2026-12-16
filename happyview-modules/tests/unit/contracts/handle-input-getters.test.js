// Handle input for the single-account getters (getActor, getProfile,
// getOrganization) on PGlite with the record validator's migrations, the real
// handler Lua and a stand-in resolver.
// Row IDs refer to the acceptance matrices in the descriptions of hypercerts-org/api#132 and hypercerts-org/api#156.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createDatabase, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { recordRow } from "../helpers/records.js";
import {
  MINI_DOC,
  miniDoc,
  RESOLVER,
  stubbedError,
  withResolverStub,
} from "./handle-input-resolver-stub.js";

const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const LOCATION = "app.certified.location";
const FOREST = "did:plc:forestcommonsaaaaaaaaaaa";
const HANDLE = "forest.example";
const settings = { HYPERCERTS_HANDLE_RESOLVER_URL: RESOLVER };

const location = recordRow(FOREST, LOCATION, "3jzfcijpj2z2a", {
  lpVersion: "1.0.0",
  srs: "https://www.opengis.net/def/crs/OGC/1.3/CRS84",
  locationType: "geojson-point",
  location: { $type: "app.certified.location#string", string: "POINT(89.64 27.47)" },
});
const rows = [
  recordRow(FOREST, PROFILE, "self", { displayName: "Forest Commons" }),
  recordRow(FOREST, ORGANIZATION, "self", {
    organizationType: ["nonprofit"],
    visibility: "public",
    location: { uri: location.uri, cid: location.cid },
  }),
  location,
];

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);

// One request on `database`; returns the handler outcome, its database calls
// and the resolver requests it made.
async function request(endpoint, params, { replies = [], database = db } = {}) {
  const source = withResolverStub(handlerSource(endpoint), replies);
  const [{ calls: made, outcome }] = await runHandler(
    database,
    source,
    [{ name: endpoint, params }],
    settings,
  );
  // The runner encodes an empty call list as `{}`.
  const calls = Array.isArray(made) ? made : [];
  if (outcome.error !== undefined) {
    const parsed = stubbedError(outcome.error);
    assert.ok(parsed, `unexpected error shape: ${outcome.error}`);
    return { calls, error: parsed.message, resolverRequests: parsed.resolverRequests };
  }
  const { response, resolverRequests, resolverUrls } = outcome.result;
  return { calls, response, resolverRequests, resolverUrls: resolverRequests ? resolverUrls : [] };
}

test("getActor with a handle returns the indexed profile, organization and primary location of the resolved DID (132-6)", async () => {
  const { response, resolverRequests, resolverUrls } = await request(
    "getActor",
    { actor: HANDLE },
    { replies: [miniDoc(FOREST, HANDLE)] },
  );
  assert.equal(resolverRequests, 1);
  assert.deepEqual(resolverUrls, [`${MINI_DOC}${HANDLE}`]);
  assert.equal(response.actor.did, FOREST);
  assert.equal(response.actor.handle, HANDLE);
  assert.equal(response.actor.profile.record.displayName, "Forest Commons");
  assert.equal(response.actor.organization.did, FOREST);
  assert.equal(response.actor.location.uri, location.uri);
  assert.equal(response.actor.location.record.locationType, "geojson-point");
});

test("getActor with a DID returns the same view as getActors, plus the looked-up handle (132-4)", async () => {
  const single = await request(
    "getActor",
    { actor: FOREST },
    { replies: [miniDoc(FOREST, HANDLE)] },
  );
  const batch = await request("getActors", { actors: [FOREST] });
  assert.equal(batch.resolverRequests, 0);
  const { handle, ...view } = single.response.actor;
  assert.equal(handle, HANDLE);
  assert.deepEqual(view, batch.response.actors[0]);
});

test("getActor reports an index failure after a successful handle lookup as ActorQueryFailed (132-18)", async () => {
  // A database without HappyView's tables fails every index query.
  const broken = new PGlite();
  try {
    const { error, resolverRequests } = await request(
      "getActor",
      { actor: HANDLE },
      { replies: [miniDoc(FOREST, HANDLE)], database: broken },
    );
    assert.equal(resolverRequests, 1);
    assert.match(error, /^ActorQueryFailed: /);
  } finally {
    await broken.close();
  }
});

const malformedActors = [
  {},
  { actor: "bad..example" },
  { actor: "did:web:example%" },
  { actor: [FOREST, FOREST] },
  { actor: FOREST, extra: "x" },
];

test("getProfile rejects the same malformed actor input as getActor with InvalidRequest, before any resolver or index call (132-16)", async () => {
  for (const params of malformedActors) {
    const label = JSON.stringify(params);
    const actor = await request("getActor", params);
    const profile = await request("getProfile", params);
    // One shared parser: the same input gets the same message from both.
    assert.equal(profile.error, actor.error, label);
    for (const [endpoint, { error, calls, resolverRequests }] of [
      ["getActor", actor],
      ["getProfile", profile],
    ]) {
      assert.match(error, /^InvalidRequest: /, `${endpoint} ${label}`);
      assert.equal(calls.length, 0, `${endpoint} ${label} queried the index`);
      assert.equal(resolverRequests, 0, `${endpoint} ${label} called the resolver`);
    }
  }
});

test("getOrganization rejects a malformed actor with InvalidRequest 'actor must be a valid DID or handle' (156-13)", async () => {
  for (const actor of ["bad..example", "did:web:example%"]) {
    const { error, calls, resolverRequests } = await request("getOrganization", { actor });
    assert.equal(error, "InvalidRequest: actor must be a valid DID or handle", actor);
    assert.equal(calls.length, 0);
    assert.equal(resolverRequests, 0);
  }
  for (const params of [{}, { actor: [FOREST, FOREST] }, { actor: FOREST, extra: "x" }]) {
    const { error, calls, resolverRequests } = await request("getOrganization", params);
    assert.match(error, /^InvalidRequest: /, JSON.stringify(params));
    assert.equal(calls.length, 0);
    assert.equal(resolverRequests, 0);
  }
});
