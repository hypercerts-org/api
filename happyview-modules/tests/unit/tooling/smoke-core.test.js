import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { genericInvariants, installedQueryIds } from "../../../tooling/smoke.js";
import {
  checkAwardDefinition,
  checkBadgeAward,
  checkRecipientResponse,
  SMOKE_CASES,
  SmokeFailure,
} from "../../../tooling/smoke-cases.js";
import {
  assertReadOnlyRequest,
  createHttpClient,
  findCoverageGaps,
  formatFailedChecks,
  normalizeBaseUrl,
  runPool,
  writeFailedChecks,
} from "../../../tooling/smoke-core.js";

const response = (status, body = {}) => new Response(JSON.stringify(body), { status });

/** Client over a scripted fetch; returns the calls it saw. */
function scripted(...replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  return {
    calls,
    sleeps,
    client: createHttpClient({ baseUrl: "https://api.example/", fetchImpl, sleep }),
  };
}

test("only GET requests to /xrpc/ are allowed", () => {
  assert.doesNotThrow(() => assertReadOnlyRequest("GET", "https://x.test/xrpc/a.b.c"));
  assert.throws(() => assertReadOnlyRequest("POST", "https://x.test/xrpc/a.b.c"), /only send GET/);
  assert.throws(() => assertReadOnlyRequest("GET", "https://x.test/admin/lexicons"), /\/xrpc\//);
});

test("base URL rejects credentials and non-http schemes", () => {
  assert.equal(normalizeBaseUrl("https://api.example/"), "https://api.example");
  assert.throws(() => normalizeBaseUrl("https://u:p@api.example"), /credentials/);
  assert.throws(() => normalizeBaseUrl("ftp://api.example"), /http/);
  assert.throws(() => normalizeBaseUrl("not a url"), /Invalid API base URL/);
});

test("does not retry a 5xx", async () => {
  const { client, calls } = scripted(response(503), response(200, { ok: 1 }));
  const res = await client.get("a.b.c", { x: ["1", "2"] });
  assert.equal(res.status, 503);
  assert.equal(res.attempts, 1);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET"],
  );
  assert.equal(calls[0]?.url, "https://api.example/xrpc/a.b.c?x=1&x=2");
});

test("retries a network failure 3 times with 1s, 2s, 4s backoff, then reports status 0", async () => {
  const { client, calls, sleeps } = scripted(
    ...Array.from({ length: 4 }, () => new Error("reset")),
  );
  const res = await client.get("a.b.c");
  assert.equal(res.status, 0);
  assert.equal(res.attempts, 4);
  assert.equal(calls.length, 4);
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test("stops retrying once a timed-out request succeeds", async () => {
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  const { client, sleeps } = scripted(timeout, response(200, { ok: 1 }));
  const res = await client.get("a.b.c");
  assert.equal(res.status, 200);
  assert.equal(res.attempts, 2);
  assert.deepEqual(sleeps, [1000]);
});

test("never retries a 4xx", async () => {
  const { client, calls } = scripted(response(400, { error: "InvalidRequest" }));
  const res = await client.get("a.b.c");
  assert.equal(res.attempts, 1);
  assert.equal(calls.length, 1);
});

test("coverage guard reports missing and stale cases", () => {
  assert.deepEqual(findCoverageGaps(["a", "b"], ["b", "c"]), { missing: ["a"], stale: ["c"] });
  assert.deepEqual(findCoverageGaps(["a"], ["a"]), { missing: [], stale: [] });
});

test("runPool never exceeds the concurrency limit and keeps order", async () => {
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 10 }, (_, i) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
    return i;
  });
  assert.deepEqual(await runPool(tasks, 3), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(peak <= 3);
});

test("generic invariants flag oversized pages, small totals, reordered counts and uri mismatch", () => {
  assert.deepEqual(genericInvariants({ items: [1, 2], totalCount: 2 }, { limit: 5 }), []);
  assert.match(genericInvariants({ items: [1, 2, 3] }, { limit: 2 })[0] ?? "", /more than limit/);
  assert.match(genericInvariants({ items: [1, 2], totalCount: 1 }, {})[0] ?? "", /totalCount/);
  assert.match(
    genericInvariants(
      { counts: [{ subject: "b" }, { subject: "a" }] },
      { subjects: ["a", "b"] },
    )[0] ?? "",
    /request order/,
  );
  assert.match(genericInvariants({ record: { uri: "x" } }, { uri: "y" })[0] ?? "", /echo/);
});

test("every installed query has a smoke case (adding a query lexicon requires one)", async () => {
  const gaps = findCoverageGaps(await installedQueryIds(), Object.keys(SMOKE_CASES));
  assert.deepEqual(gaps, { missing: [], stale: [] });
});

for (const [list, listKey, get, seedKey, resultKey, field] of [
  ["listProfiles", "profiles", "getProfiles", "actors", "profiles", "profile"],
  ["listOrganizations", "actors", "getOrganizations", "orgs", "organizations", "organization"],
]) {
  test(`${get} batches the first two DIDs from ${list} and checks request order`, () => {
    const listCase = SMOKE_CASES[`app.certified.actor.${list}`];
    const getCase = SMOKE_CASES[`app.certified.actor.${get}`];
    const seeds = listCase.collect({
      [listKey]: [{ did: "did:plc:a" }, { did: "did:plc:b" }, { did: "did:plc:c" }],
    });
    assert.deepEqual(seeds[seedKey], ["did:plc:a", "did:plc:b"]);

    const params = getCase.params(seeds);
    assert.deepEqual(params, { actors: ["did:plc:a", "did:plc:b"] });
    const ok = {
      [resultKey]: [
        { actor: "did:plc:a", [field]: {} },
        { actor: "did:plc:b", [field]: {} },
      ],
    };
    assert.deepEqual(getCase.check(ok, params), []);
    const reversed = { [resultKey]: [...ok[resultKey]].reverse() };
    assert.match(getCase.check(reversed, params).join(), /request order/);
    const missing = { [resultKey]: [ok[resultKey][0], { actor: "did:plc:b", [field]: null }] };
    assert.match(getCase.check(missing, params).join(), /did:plc:b/);
  });

  test(`${get} fails instead of skipping when ${list} has fewer than two DIDs`, () => {
    const getCase = SMOKE_CASES[`app.certified.actor.${get}`];
    assert.throws(() => getCase.params({ [seedKey]: ["did:plc:a"] }), SmokeFailure);
    assert.throws(() => getCase.params({}), SmokeFailure);
  });
}

test("single-DID getProfile and getOrganization still send one actor", () => {
  assert.deepEqual(SMOKE_CASES["app.certified.actor.getProfile"].params({ actor: "did:plc:a" }), {
    actor: "did:plc:a",
  });
  assert.deepEqual(
    SMOKE_CASES["app.certified.actor.getOrganization"].params({ org: "did:plc:a" }),
    {
      actor: "did:plc:a",
    },
  );
});

test("getBadgeAward smoke checks that the recipient response is the subject's answer to that award", () => {
  const getCase = SMOKE_CASES["app.certified.badge.getBadgeAward"];
  assert.equal(getCase.check, checkBadgeAward);
  assert.deepEqual(getCase.params({ badgeAward: "at://did:plc:org/app.certified.badge.award/a" }), {
    uri: "at://did:plc:org/app.certified.badge.award/a",
  });
  const uri = "at://did:plc:org/app.certified.badge.award/a";
  const answer = (did, awardUri = uri, status = "accepted") => ({
    did,
    record: { badgeAward: { uri: awardUri, cid: "bafy-old" }, response: status },
  });
  const award = (subject, recipientResponse, responseStatus = "accepted") => ({
    badgeAward: { uri, record: { subject }, recipientResponse, responseStatus },
  });
  const member = "did:plc:member";
  const didSubject = { $type: "app.certified.defs#did", did: member };
  const recordSubject = { uri: `at://${member}/org.hypercerts.claim.activity/x`, cid: "bafy" };

  assert.deepEqual(checkRecipientResponse(award(didSubject, answer(member))), []);
  assert.deepEqual(checkRecipientResponse(award(member, answer(member))), []);
  assert.deepEqual(checkRecipientResponse(award(recordSubject, answer(member))), []);
  assert.deepEqual(checkRecipientResponse(award(didSubject, null, "unanswered")), []);
  assert.match(
    checkRecipientResponse(award(didSubject, answer("did:plc:other"))).join(),
    /not the award subject/,
  );
  assert.match(
    checkRecipientResponse(award(didSubject, answer(member, `${uri}x`))).join(),
    /does not name this award/,
  );
  assert.match(
    checkRecipientResponse(award(didSubject, answer(member), "rejected")).join(),
    /does not classify/,
  );
  assert.match(
    checkRecipientResponse(award(didSubject, null)).join(),
    /without a recipientResponse/,
  );
  // A latest response of any other value is no answer.
  assert.deepEqual(
    checkRecipientResponse(award(didSubject, answer(member, uri, "withdrawn"), "unanswered")),
    [],
  );
  assert.match(
    checkRecipientResponse(award(didSubject, answer(member, uri, "withdrawn"), "accepted")).join(),
    /does not classify/,
  );
});

test("getBadgeAward smoke checks that the joined definition is the version the award names", () => {
  const definition = "at://did:plc:org/app.certified.badge.definition/member";
  const award = (badge) => ({
    badgeAward: {
      uri: "at://did:plc:org/app.certified.badge.award/a",
      record: { badge: { uri: definition, cid: "bafy-v1" }, subject: "did:plc:member" },
      badge,
      recipientResponse: null,
      responseStatus: "unanswered",
    },
  });

  assert.deepEqual(checkAwardDefinition(award({ uri: definition, cid: "bafy-v1" })), []);
  assert.deepEqual(checkAwardDefinition(award(null)), [], "the named version is not indexed");
  assert.match(
    checkAwardDefinition(award({ uri: definition, cid: "bafy-v2" })).join(),
    /not the definition version/,
  );
  assert.match(
    checkAwardDefinition(award({ uri: `${definition}x`, cid: "bafy-v1" })).join(),
    /not the definition the award names/,
  );
  assert.deepEqual(checkBadgeAward(award({ uri: definition, cid: "bafy-v1" })), []);
  assert.equal(checkBadgeAward(award({ uri: definition, cid: "bafy-v2" })).length, 1);
});

const result = (name, status) => ({ name, status, ms: 0, detail: "" });

test("formatFailedChecks lists failing names only and caps at 5 with a +N more tail", () => {
  assert.equal(formatFailedChecks([result("a", "pass"), result("b", "skip")]), "");
  assert.equal(formatFailedChecks([result("a", "fail"), result("b", "pass")]), "a");
  const many = "abcdefg".split("").map((n) => result(n, "fail"));
  assert.equal(formatFailedChecks(many), "a, b, c, d, e +2 more");
});

test("writeFailedChecks writes the line to $FAILED_CHECKS_FILE and skips when nothing failed", async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "failed-")), "f.txt");
  process.env.FAILED_CHECKS_FILE = file;
  try {
    await writeFailedChecks([result("ok", "pass")]);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    await writeFailedChecks([result("x", "fail")]);
    assert.equal(await readFile(file, "utf8"), "x\n");
  } finally {
    delete process.env.FAILED_CHECKS_FILE;
  }
});
