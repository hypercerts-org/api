import assert from "node:assert/strict";
import test from "node:test";
import {
  commentSubject,
  hiddenDids,
  records,
  visibleContributorInformation,
} from "./fixtures/invalid-records.fixture.js";
import { contractUrl, requireContractTarget } from "./helpers.js";

const baseUrl = requireContractTarget();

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

async function ok(nsid, params) {
  const { response, body } = await request(nsid, params);
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

const uris = (items) => items.map((item) => item.uri).sort();

test("a record the validator rejected is not found, like an unindexed record", async () => {
  const found = await ok("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationValid.uri,
  });
  assert.equal(found.evaluation.uri, records.evaluationValid.uri);

  const { response, body } = await request("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationInvalid.uri,
  });
  assert.equal(response.status, 500, JSON.stringify(body));
  assert.match(body.message, /RecordNotFound/);
});

test("a failure recorded for another version of the record hides nothing", async () => {
  const found = await ok("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationStale.uri,
  });
  assert.equal(found.evaluation.cid, records.evaluationStale.cid);

  const listed = await ok("org.hypercerts.context.listEvaluations", {
    authors: [hiddenDids.evaluations],
  });
  assert.deepEqual(
    uris(listed.evaluations),
    uris([records.evaluationValid, records.evaluationStale]),
  );
  const selected = await ok("org.hypercerts.context.listEvaluations", {
    uris: [records.evaluationInvalid.uri, records.evaluationStale.uri],
    includeTotal: true,
  });
  assert.deepEqual(selected, { evaluations: [found.evaluation], totalCount: 1 });
});

for (const [list, key, hidden, visible] of [
  ["listProfiles", "profiles", hiddenDids.badProfile, hiddenDids.goodProfile],
  ["listOrganizations", "actors", hiddenDids.badOrganization, hiddenDids.goodOrganization],
]) {
  test(`${list} totals exclude invalid records and leave the page unchanged`, async () => {
    const nsid = `app.certified.actor.${list}`;
    const plain = await ok(nsid, { limit: 100 });
    assert.equal(plain.cursor, undefined, "fixture must fit on one page");
    assert.equal(plain.totalCount, undefined);
    const dids = plain[key].map(({ did }) => did);
    assert.ok(!dids.includes(hidden) && dids.includes(visible));
    const counted = await ok(nsid, { limit: 100, includeTotal: true });
    assert.deepEqual(counted, { ...plain, totalCount: dids.length });
  });
}

test("an invalid author profile is a null sidecar and its valid neighbours stay", async () => {
  const bad = await ok("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationBadProfile.uri,
  });
  assert.equal(bad.evaluation.author.did, hiddenDids.badProfile);
  assert.equal(bad.evaluation.author.profile, null);

  const good = await ok("org.hypercerts.context.getEvaluation", {
    uri: records.evaluationGoodProfile.uri,
  });
  assert.equal(good.evaluation.author.profile.uri, records.goodProfile.uri);
});

test("listActivities hides invalid rows and totalCount matches what paging returns", async () => {
  const params = { authors: [hiddenDids.activity], includeTotal: true };
  const all = await ok("org.hypercerts.claim.listActivities", params);
  assert.deepEqual(
    uris(all.activities),
    uris([records.activityValid, records.activityStale]),
    "the invalid activity is omitted, the one with a stale failure row is kept",
  );
  assert.equal(all.totalCount, 2);

  const paged = [];
  let cursor;
  do {
    const page = await ok("org.hypercerts.claim.listActivities", { ...params, limit: 1, cursor });
    assert.equal(page.totalCount, 2);
    paged.push(...page.activities);
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual(uris(paged), uris(all.activities));
});

test("an invalid organization record counts as no organization record", async () => {
  const authors = [hiddenDids.badOrganization, hiddenDids.goodOrganization];
  const without = await ok("org.hypercerts.claim.listActivities", {
    authors,
    hasOrganizationRecord: false,
  });
  assert.deepEqual(uris(without.activities), [records.activityBadOrganization.uri]);
  const withOrganization = await ok("org.hypercerts.claim.listActivities", {
    authors,
    hasOrganizationRecord: true,
  });
  assert.deepEqual(uris(withOrganization.activities), [records.activityGoodOrganization.uri]);
  assert.equal(
    withOrganization.activities[0].author.organization.uri,
    records.goodOrganization.uri,
  );
  assert.equal(without.activities[0].author.organization, null);
});

test("an invalid contributor-information record leaves the activity and nulls only that contributor", async () => {
  const { activity } = await ok("org.hypercerts.claim.getActivity", {
    uri: records.activityContributors.uri,
  });
  assert.deepEqual(
    activity.contributors.map((contributor) => contributor.contributionWeight),
    ["valid", "invalid"],
  );
  assert.equal(
    activity.contributors[0].contributorInformation.uri,
    visibleContributorInformation.uri,
  );
  assert.equal(activity.contributors[1].contributorInformation, null);
});

test("comment counts skip invalid records and agree with the attachment list", async () => {
  const comments = await ok("org.hypercerts.context.getCommentCounts", {
    subjects: [commentSubject],
  });
  assert.deepEqual(comments.counts, [{ subject: commentSubject, commentCount: 1 }]);
  const attachments = await ok("org.hypercerts.context.listAttachments", {
    subjects: [commentSubject],
    contentTypes: ["comment"],
  });
  assert.deepEqual(uris(attachments.attachments), [records.commentValid.uri]);
});
