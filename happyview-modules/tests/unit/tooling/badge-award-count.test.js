// Runs the generated badge SQL on PGlite (in-process PostgreSQL) and checks that
// every awardCount equals the listBadgeAwards total a client would request:
// the definition's URI, responses accepted and unanswered, and the
// definition's allowed issuers as authors when they name any DID.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { runCases } from "../list-golden/harness.js";

const DEFINITION = "app.certified.badge.definition";
const AWARD = "app.certified.badge.award";
const RESPONSE = "app.certified.badge.response";
const ISSUER = "did:plc:issuer";
const OTHER = "did:plc:other";

const source = (name) =>
  readFileSync(new URL(`../../../lua/endpoints/${name}.lua`, import.meta.url), "utf8");

let sequence = 0;
function record(did, collection, value, { cid } = {}) {
  sequence += 1;
  const rkey = `r${sequence}`;
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString();
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    record: JSON.stringify({ $type: collection, createdAt: stamp, ...value }),
    cid: cid ?? `cid-${rkey}`,
    indexed_at: stamp,
  };
}

function award(definition, subject, did = ISSUER) {
  return record(did, AWARD, { badge: { uri: definition.uri, cid: definition.cid }, subject });
}

function response(recipient, target, answer, cid = target.cid) {
  return record(recipient, RESPONSE, { badgeAward: { uri: target.uri, cid }, response: answer });
}

// Definitions cover no allow-list, a DID allow-list, an allow-list with no
// usable DID (anyone may issue), a definition without awards, and a list whose
// only entry is malformed.
const open = record(ISSUER, DEFINITION, { title: "Open" });
const restricted = record(ISSUER, DEFINITION, {
  title: "Restricted",
  allowedIssuers: [{ $type: "app.certified.defs#did", did: ISSUER }],
});
const unusable = record(ISSUER, DEFINITION, { title: "Unusable list", allowedIssuers: [OTHER] });
const unawarded = record(ISSUER, DEFINITION, { title: "Unawarded" });
const malformed = record(ISSUER, DEFINITION, { title: "Malformed list", allowedIssuers: "x" });

const unanswered = award(open, "did:plc:a");
const accepted = award(open, { $type: "app.certified.defs#did", did: "did:plc:b" });
const rejected = award(open, "did:plc:c");
const reconsidered = award(open, "did:plc:d");
const staleAnswer = award(open, "did:plc:e");
const hidden = award(open, "did:plc:f");
const onRecord = award(open, { uri: "at://did:plc:g/org.hypercerts.collection/p" });
const fromIssuer = award(restricted, "did:plc:h");
const fromOther = award(restricted, "did:plc:i", OTHER);
const anyIssuer = award(unusable, "did:plc:j", OTHER);
const malformedAward = award(malformed, "did:plc:k", OTHER);

const rows = [
  ...[open, restricted, unusable, unawarded, malformed],
  ...[unanswered, accepted, rejected, reconsidered, staleAnswer, hidden, onRecord],
  ...[fromIssuer, fromOther, anyIssuer, malformedAward],
  response("did:plc:b", accepted, "accepted"),
  response("did:plc:c", rejected, "rejected"),
  response("did:plc:d", reconsidered, "rejected"),
  response("did:plc:d", reconsidered, "accepted"),
  // A response to an older version of the award does not count as an answer.
  response("did:plc:e", staleAnswer, "rejected", "cid-old"),
  response("did:plc:g", onRecord, "rejected"),
];

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE happyview_records (
      uri text PRIMARY KEY, did text, collection text, rkey text,
      record text, cid text, indexed_at text, created_at text
    );
    CREATE SCHEMA hc_validation;
    CREATE TABLE hc_validation.invalid_records (uri text PRIMARY KEY, cid text, collection text);
  `);
  for (const row of rows) {
    await db.query("INSERT INTO happyview_records VALUES ($1, $2, $3, $4, $5, $6, $7, $7)", [
      row.uri,
      row.did,
      row.collection,
      row.rkey,
      row.record,
      row.cid,
      row.indexed_at,
    ]);
  }
  await db.query("INSERT INTO hc_validation.invalid_records VALUES ($1, $2, $3)", [
    hidden.uri,
    hidden.cid,
    AWARD,
  ]);
  return db;
}

// Runs a handler with the fake database, returning its queries and outcome.
function run(endpoint, params, rowsByCall) {
  const [result] = runCases(source(endpoint), [{ name: endpoint, params, rowsByCall }]);
  assert.ifError(result.outcome.error);
  return result;
}

// The handler's first query, captured before any rows exist (a lookup may then
// report RecordNotFound, which is expected here).
function firstQuery(endpoint, params) {
  return runCases(source(endpoint), [{ name: endpoint, params }])[0].calls[0];
}

const execute = async (db, { sql, binds }) => (await db.query(sql, binds ?? [])).rows;

function allowedDids(definition) {
  const list = JSON.parse(definition.record).allowedIssuers;
  return (Array.isArray(list) ? list : []).flatMap((issuer) =>
    typeof issuer?.did === "string" ? [issuer.did] : [],
  );
}

async function expectedCount(db, definition) {
  const dids = allowedDids(definition);
  const params = {
    badgeUris: [definition.uri],
    ...(dids.length > 0 && { authors: dids }),
    responses: ["accepted", "unanswered"],
    includeTotal: "true",
    limit: "1",
  };
  const [query] = run("listBadgeAwards", params, [[{ total_count: 0 }]]).calls;
  return Number((await execute(db, query))[0].total_count);
}

test("awardCount equals the listBadgeAwards total for every definition, in one query per page", async () => {
  const db = await database();
  try {
    const params = { includeAwardCount: "true", limit: "100" };
    const pageQuery = firstQuery("listBadgeDefinitions", params);
    const page = await execute(db, pageQuery);
    assert.equal(page.length, 5);

    const counting = run("listBadgeDefinitions", params, [page]);
    const countQuery = counting.calls.at(-1);
    assert.match(countQuery.sql, /GROUP BY definition\.uri/);
    const counts = await execute(db, countQuery);

    const { badgeDefinitions } = run("listBadgeDefinitions", params, [
      page,
      ...counting.calls.slice(1, -1).map(() => []),
      counts,
    ]).outcome.result;
    const actual = Object.fromEntries(badgeDefinitions.map((view) => [view.uri, view.awardCount]));
    const expected = {};
    for (const definition of [open, restricted, unusable, unawarded, malformed]) {
      expected[definition.uri] = await expectedCount(db, definition);
    }
    assert.deepEqual(actual, expected);
    // Spot-check the rules the comparison relies on.
    assert.equal(actual[open.uri], 4);
    assert.equal(actual[restricted.uri], 1);
    assert.equal(actual[unusable.uri], 1);
    assert.equal(actual[unawarded.uri], 0);
    assert.equal(actual[malformed.uri], 1);
  } finally {
    await db.close();
  }
});

test("awardCount is absent unless requested, and getBadgeDefinition and searchBadgeDefinitions accept it", async () => {
  const db = await database();
  try {
    const page = await execute(db, firstQuery("listBadgeDefinitions", { limit: "100" }));
    const unrequested = run("listBadgeDefinitions", { limit: "100" }, [page]);
    assert.ok(unrequested.outcome.result.badgeDefinitions.every((view) => !("awardCount" in view)));
    assert.ok(unrequested.calls.every(({ sql }) => !sql.includes("award_count")));

    const getParams = { uri: open.uri, includeAwardCount: "true" };
    const lookup = await execute(db, firstQuery("getBadgeDefinition", getParams));
    const getting = run("getBadgeDefinition", getParams, [lookup]);
    const counts = await execute(db, getting.calls.at(-1));
    const { badgeDefinition } = run("getBadgeDefinition", getParams, [
      lookup,
      ...getting.calls.slice(1, -1).map(() => []),
      counts,
    ]).outcome.result;
    assert.equal(badgeDefinition.awardCount, await expectedCount(db, open));

    const searchParams = { search: "Restricted", includeAwardCount: "true" };
    const found = await execute(db, firstQuery("searchBadgeDefinitions", searchParams));
    assert.equal(found.length, 1);
    const searching = run("searchBadgeDefinitions", searchParams, [found]);
    const searchCounts = await execute(db, searching.calls.at(-1));
    const [match] = run("searchBadgeDefinitions", searchParams, [
      found,
      ...searching.calls.slice(1, -1).map(() => []),
      searchCounts,
    ]).outcome.result.badgeDefinitions;
    assert.equal(match.awardCount, await expectedCount(db, restricted));

    for (const value of ["yes", ["true", "true"]]) {
      const [result] = runCases(source("listBadgeDefinitions"), [
        { name: "invalid", params: { includeAwardCount: value } },
      ]);
      assert.match(result.outcome.error, /includeAwardCount must be true or false|InvalidRequest/);
    }
  } finally {
    await db.close();
  }
});
