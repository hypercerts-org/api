import assert from "node:assert/strict";
import test from "node:test";
import { buildChecks, Skip } from "../../../tooling/e2e.js";

function actorCheck(search) {
  const checks = buildChecks(async (nsid, params) => {
    if (nsid === "app.certified.actor.listProfiles") {
      return { status: 200, json: { profiles: [{ record: { displayName: "Green Team" } }] } };
    }
    assert.equal(nsid, "app.certified.actor.searchActors");
    return search(params);
  });
  return checks.find(([name]) => name.startsWith("searchActors:"))[1];
}

const missing = { status: 404, json: { message: "Unknown method" } };
const proxied = { status: 401, json: { error: "AuthMissing", message: "Authentication Required" } };

test("nightly skips searchActors before walking an older deployment", async () => {
  for (const response of [
    missing,
    proxied,
    { status: 400, json: { error: "MethodNotImplemented" } },
    {
      status: 500,
      json: { message: "runtime error: InvalidRequest: unknown query parameter: sortBy" },
    },
  ]) {
    const check = actorCheck(({ limit }) => {
      assert.equal(limit, 1);
      return response;
    });
    await assert.rejects(check, Skip);
  }
});

test("nightly fails on operational errors and on a missing method after a successful probe", async () => {
  for (const status of [0, 400, 401, 403, 404, 429, 500, 502]) {
    const check = actorCheck(() => ({ status, json: { message: "request failed" } }));
    await assert.rejects(check, new RegExp(`HTTP ${status}$`));
  }
  const check = actorCheck(({ limit }) =>
    limit === 1 ? { status: 200, json: { totalCount: 1 } } : missing,
  );
  await assert.rejects(check, /page 1 returned HTTP 404/);
});

test("nightly still walks both searchActors orders and checks the account split", async () => {
  const walks = [];
  const check = actorCheck(({ limit, sortBy, hasOrganizationRecord }) => {
    if (limit === 1) return { status: 200, json: { totalCount: hasOrganizationRecord ? 5 : 1 } };
    walks.push(sortBy);
    return { status: 200, json: { actors: [{ did: "did:plc:a" }], totalCount: 1 } };
  });
  await assert.rejects(check, /1 accounts vs 5 \+ 5/);
  assert.deepEqual(walks, ["createdAt", "relevance"]);
});
