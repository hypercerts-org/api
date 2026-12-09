// Runs after the runner sets HYPERCERTS_HIDE_INVALID_RECORDS=false (see
// SWITCH_OFF_SUFFIX in tooling/run-http-tests.js).
import assert from "node:assert/strict";
import test from "node:test";
import { hiddenDids, records } from "./fixtures/invalid-records.fixture.js";
import { contractUrl, requireContractTarget } from "./helpers.js";

const baseUrl = requireContractTarget();

async function get(nsid, params) {
  const response = await fetch(contractUrl(baseUrl, nsid, params), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

test("with filtering switched off, invalid records are returned as before", async () => {
  const found = await get("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationInvalid.uri,
  });
  assert.equal(found.evaluation.uri, records.evaluationInvalid.uri);

  const listed = await get("org.hypercerts.context.listEvaluations", {
    authors: [hiddenDids.evaluations],
  });
  assert.equal(listed.evaluations.length, 3);

  const activities = await get("org.hypercerts.claim.listActivities", {
    authors: [hiddenDids.activity],
    includeTotal: true,
  });
  assert.equal(activities.totalCount, 3);
});
