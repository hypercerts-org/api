// searchActors (TECH-908) on PGlite with the record validator's migrations:
// names only, one actorView per account, the earlier record's createdAt, the
// better name's rank, account filters, totals and cursor walks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";

const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const source = readFileSync(
  new URL("../../../lua/endpoints/searchActors.lua", import.meta.url),
  "utf8",
);

const stamp = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
function row(did, collection, minute, value, rkey = "self") {
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    cid: `cid-${did}-${collection}-${rkey}`,
    indexedAt: stamp(minute),
    record: { $type: collection, createdAt: stamp(minute), ...value },
  };
}

const account = (name) => `did:plc:${name}`;
// Each account's earlier record decides its createdAt (minute in brackets).
const rows = [
  // A person found by display name [1].
  row(account("person"), PROFILE, 1, { displayName: "Forest Walker" }),
  // Both names match; one result [2], from the organization record.
  row(account("both"), PROFILE, 5, { displayName: "Forest Alliance" }),
  row(account("both"), ORGANIZATION, 2, { legalName: "Forest Alliance AB", visibility: "public" }),
  // Only the legal name matches, and the organization is unlisted [3].
  row(account("legal"), PROFILE, 3, { displayName: "River people" }),
  row(account("legal"), ORGANIZATION, 8, { legalName: "Forest", visibility: "unlisted" }),
  // An organization without a profile [4].
  row(account("noprofile"), ORGANIZATION, 4, { legalName: "Forestry Cooperative" }),
  // An organization found by its profile's display name [6].
  row(account("orgname"), PROFILE, 6, { displayName: "Kenya forest trust" }),
  row(account("orgname"), ORGANIZATION, 7, { legalName: "Acme", visibility: "public" }),
  // Matches only in a description, a non-self record, a hidden profile, or
  // nowhere: never found by "forest".
  row(account("described"), PROFILE, 9, { displayName: "Eve", description: "Forest lover" }),
  row(account("otherkey"), PROFILE, 10, { displayName: "Forest" }, "other"),
  row(account("hidden"), PROFILE, 11, { displayName: "Forest Hidden" }),
  row(account("plain"), ORGANIZATION, 12, { legalName: "Plain Ltd", visibility: "unlisted" }),
  // Literal wildcard characters and a profile without a name [13, 14].
  row(account("wild"), PROFILE, 13, { displayName: "Rate %_!" }),
  row(account("nameless"), PROFILE, 14, {}),
];
const hidden = rows.find((item) => item.did === account("hidden"));

const db = await createDatabase();
after(() => db.close());
await seedRecords(db, rows);
await hideRecords(db, [hidden]);

async function search(params) {
  const [{ outcome }] = await runHandler(db, source, [{ name: "searchActors", params }]);
  return outcome;
}

async function ok(params) {
  const outcome = await search(params);
  assert.ifError(outcome.error);
  return outcome.result;
}

const names = (body) => body.actors.map((actor) => actor.did.slice("did:plc:".length));

// Every page of a walk, `limit` accounts at a time.
async function walk(params, limit = "2") {
  const pages = [];
  let cursor;
  do {
    pages.push(await ok({ ...params, limit, ...(cursor && { cursor }) }));
    cursor = pages.at(-1).cursor;
  } while (cursor);
  return pages;
}
const walked = (pages) => pages.flatMap(names);

test("finds people and organizations by name, newest account first", async () => {
  assert.deepEqual(names(await ok({ search: "forest" })), [
    "orgname",
    "noprofile",
    "legal",
    "both",
    "person",
  ]);
  // Names only: a profile description, a handle or a DID never matches.
  assert.deepEqual(names(await ok({ search: "lover" })), []);
  assert.deepEqual(names(await ok({ search: "did:plc" })), []);
  // Case-insensitive, trimmed, literal; a multi-word term is one phrase.
  assert.deepEqual(names(await ok({ search: "  FORESTRY coop " })), ["noprofile"]);
  assert.deepEqual(names(await ok({ search: "%_!" })), ["wild"]);
  assert.deepEqual(names(await ok({ search: "_" })), ["wild"]);
  // A term too short for the trigram indexes finds the same accounts.
  assert.deepEqual(names(await ok({ search: "fo" })), names(await ok({ search: "forest" })));
});

test("returns actor views as getActors does, without handles", async () => {
  const getActors = readFileSync(
    new URL("../../../lua/endpoints/getActors.lua", import.meta.url),
    "utf8",
  );
  const body = await ok({ search: "forest" });
  const dids = body.actors.map((actor) => actor.did);
  const [{ outcome }] = await runHandler(db, getActors, [
    { name: "getActors", params: { actors: dids } },
  ]);
  assert.deepEqual(body.actors, outcome.result.actors);
  for (const actor of body.actors) assert.equal(Object.hasOwn(actor, "handle"), false);
  const noProfile = body.actors.find((actor) => actor.did === account("noprofile"));
  assert.equal(noProfile.profile, null);
  assert.equal(noProfile.organization.record.legalName, "Forestry Cooperative");
  const person = body.actors.find((actor) => actor.did === account("person"));
  assert.equal(person.organization, null);
  assert.equal(person.profile.record.displayName, "Forest Walker");
});

test("an account is one result, ordered by its earlier record's createdAt", async () => {
  const asc = names(await ok({ search: "forest", sortDirection: "asc" }));
  assert.deepEqual(asc, ["person", "both", "legal", "noprofile", "orgname"]);
  assert.equal(new Set(asc).size, asc.length);
});

test("sortBy=relevance scores the better of the two names", async () => {
  // legal: legalName equals the term (5). both: names start with it (4).
  // noprofile: legal name starts with it (4). person: starts (4).
  // orgname: a word starts with it (3).
  assert.deepEqual(names(await ok({ search: "forest", sortBy: "relevance" })), [
    "legal",
    "noprofile",
    "both",
    "person",
    "orgname",
  ]);
  assert.deepEqual(
    names(await ok({ search: "forest", sortBy: "relevance", sortDirection: "asc" })),
    ["legal", "person", "both", "noprofile", "orgname"],
  );
});

test("a blank term lists every account with a visible profile or organization", async () => {
  const all = names(await ok({ search: " ", limit: 100, sortDirection: "asc" }));
  assert.deepEqual(all, [
    "person",
    "both",
    "legal",
    "noprofile",
    "orgname",
    "described",
    "plain",
    "wild",
    "nameless",
  ]);
  const ranked = names(await ok({ search: "", limit: 100, sortBy: "relevance" }));
  assert.deepEqual(ranked, all.toReversed());
});

test("actors, hasOrganizationRecord and excludeUnlisted filter accounts", async () => {
  const params = { search: "forest" };
  assert.deepEqual(
    names(
      await ok({ ...params, actors: [account("person"), account("legal"), account("person")] }),
    ),
    ["legal", "person"],
  );
  assert.deepEqual(names(await ok({ ...params, actors: account("described") })), []);
  assert.deepEqual(names(await ok({ ...params, hasOrganizationRecord: "true" })), [
    "orgname",
    "noprofile",
    "legal",
    "both",
  ]);
  assert.deepEqual(names(await ok({ ...params, hasOrganizationRecord: "false" })), ["person"]);
  assert.deepEqual(names(await ok({ ...params, excludeUnlisted: "true" })), [
    "orgname",
    "noprofile",
    "both",
    "person",
  ]);
  assert.deepEqual(
    names(await ok({ search: "", excludeUnlisted: true, hasOrganizationRecord: true, limit: 100 })),
    ["orgname", "noprofile", "both"],
  );
});

test("cursor walks agree with totalCount in both sort modes and directions", async () => {
  for (const term of ["forest", "fo", " ", "zzzz"]) {
    for (const sortBy of ["createdAt", "relevance"]) {
      for (const sortDirection of ["desc", "asc"]) {
        const params = { search: term, sortBy, sortDirection };
        const label = JSON.stringify(params);
        const all = names(await ok({ ...params, limit: 100 }));
        assert.deepEqual(walked(await walk(params)), all, label);
        if (term === "forest") assert.deepEqual(walked(await walk(params, "1")), all, label);
        const counted = await walk({ ...params, includeTotal: "true" });
        assert.deepEqual(walked(counted), all, label);
        assert.deepEqual(new Set(counted.map((page) => page.totalCount)), new Set([all.length]));
        assert.equal(
          (await walk(params)).every((page) => !("totalCount" in page)),
          true,
          label,
        );
      }
    }
  }
  const empty = await ok({ search: "zzzz", includeTotal: true });
  assert.deepEqual(empty, { actors: [], totalCount: 0 });
  // Totals count accounts, not records: both names of one account match.
  assert.equal((await ok({ search: "alliance", includeTotal: true })).totalCount, 1);
});

test("rejects invalid parameters and cursors from the other sort mode", async () => {
  const relevance = await ok({ search: "forest", sortBy: "relevance", limit: 1 });
  const plain = await ok({ search: "forest", limit: 1 });
  for (const [params, message] of [
    [{}, /search is required/],
    [{ search: "forest", actors: "alice.example" }, /each actors value must be a valid DID/],
    [{ search: "forest", sortBy: "score" }, /sortBy must be createdAt or relevance/],
    [{ search: "forest", limit: "0" }, /limit must be an integer/],
    [{ search: "forest", hasOrganizationRecord: "yes" }, /hasOrganizationRecord must be true/],
    [{ search: "forest", uris: "at://x" }, /unknown query parameter/],
    [{ search: "forest", cursor: relevance.cursor }, /cursor is malformed/],
    [{ search: "forest", sortBy: "relevance", cursor: plain.cursor }, /cursor is malformed/],
    [{ search: "forest", sortDirection: "asc", cursor: plain.cursor }, /cursor is malformed/],
  ]) {
    const outcome = await search(params);
    assert.match(outcome.error ?? "", message, JSON.stringify(params));
    assert.match(outcome.error, /^InvalidRequest: /);
  }
  const actors = Array.from({ length: 101 }, (_, index) => account(`a${index}`));
  assert.match((await search({ search: "x", actors })).error, /at most 100 values/);
});
