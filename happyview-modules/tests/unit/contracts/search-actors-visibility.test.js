// searchActors visibility on PGlite: an account matches through a visible
// profile or an organization self record. A hidden profile alone, non-self
// records and accounts with neither record are never returned. A hidden or
// invalid organization record counts as no record.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { account, database, names, ORGANIZATION, ok, PROFILE, row } from "./search-actors-db.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const hiddenProfile = row(account("hiddenprofile"), PROFILE, 1, { displayName: "Hidden Walker" });
const rows = [
  // A hidden profile next to a visible organization record.
  hiddenProfile,
  row(account("hiddenprofile"), ORGANIZATION, 2, { legalName: "Riverbank Coop" }),
  // Only a hidden profile.
  row(account("onlyhidden"), PROFILE, 3, { displayName: "Riverbank Hidden" }),
  // Records under another key than self.
  row(account("otherkeys"), PROFILE, 4, { displayName: "Riverbank Other" }, "other"),
  row(account("otherkeys"), ORGANIZATION, 5, { legalName: "Riverbank Other" }, "main"),
  // Neither record: only an activity whose title matches.
  row(account("neither"), ACTIVITY, 6, { title: "Riverbank" }),
  // A visible person, for contrast.
  row(account("person"), PROFILE, 7, { displayName: "Riverbank Walker" }),
  // A visible profile next to a hidden, unlisted organization record.
  row(account("hiddenorg"), PROFILE, 8, { displayName: "Meadow People" }),
  row(account("hiddenorg"), ORGANIZATION, 9, {
    legalName: "Riverbank Secret",
    visibility: "unlisted",
  }),
  // Only a hidden organization record.
  row(account("onlyhiddenorg"), ORGANIZATION, 10, { legalName: "Riverbank Solo" }),
];
const hidden = (did, collection) =>
  rows.find((item) => item.did === account(did) && item.collection === collection);
const db = await database(rows, [
  hiddenProfile,
  hidden("onlyhidden", PROFILE),
  hidden("hiddenorg", ORGANIZATION),
  hidden("onlyhiddenorg", ORGANIZATION),
]);
after(() => db.close());

test("searchActors finds an account with a hidden profile by its organization's legalName (155-11)", async () => {
  const body = await ok(db, { search: "riverbank coop" });
  assert.deepEqual(names(body), ["hiddenprofile"]);
  const [actor] = body.actors;
  assert.equal(actor.profile, null);
  assert.equal(actor.organization.record.legalName, "Riverbank Coop");
  assert.deepEqual(names(await ok(db, { search: "riverbank", hasOrganizationRecord: true })), [
    "hiddenprofile",
  ]);
});

test("searchActors does not match a hidden profile's displayName (155-11)", async () => {
  for (const search of ["hidden walker", "walker hidden", "hidden"]) {
    assert.deepEqual(await ok(db, { search, includeTotal: true }), { actors: [], totalCount: 0 });
  }
  assert.deepEqual(names(await ok(db, { search: "walker" })), ["person"]);
});

test("searchActors never returns a hidden-only, non-self or recordless account (155-11)", async () => {
  assert.deepEqual(names(await ok(db, { search: "riverbank", sortDirection: "asc" })), [
    "hiddenprofile",
    "person",
  ]);
  const blank = await ok(db, { search: "", limit: 100, includeTotal: true });
  assert.deepEqual(names(blank), ["hiddenorg", "person", "hiddenprofile"]);
  assert.equal(blank.totalCount, 3);
  for (const search of ["riverbank hidden", "riverbank other"]) {
    assert.deepEqual(await ok(db, { search, includeTotal: true }), { actors: [], totalCount: 0 });
  }
});

test("searchActors treats a hidden organization record as no record (155-23)", async () => {
  // Its legalName never matches, and an account with only that record is never returned.
  for (const search of ["riverbank secret", "riverbank solo", "secret", "solo"]) {
    assert.deepEqual(await ok(db, { search, includeTotal: true }), { actors: [], totalCount: 0 });
  }
  const blank = names(await ok(db, { search: " ", limit: 100 }));
  assert.equal(blank.includes("onlyhiddenorg"), false);
  // A visible profile still matches by displayName, without an organization.
  const body = await ok(db, { search: "meadow" });
  assert.deepEqual(names(body), ["hiddenorg"]);
  assert.equal(body.actors[0].organization, null);
  assert.equal(body.actors[0].profile.record.displayName, "Meadow People");
});

test("searchActors filters ignore a hidden organization record (155-23)", async () => {
  for (const search of ["meadow", ""]) {
    const page = (params) => ok(db, { search, limit: 100, ...params }).then(names);
    assert.equal(
      (await page({ hasOrganizationRecord: true })).includes("hiddenorg"),
      false,
      search,
    );
    assert.equal(
      (await page({ hasOrganizationRecord: false })).includes("hiddenorg"),
      true,
      search,
    );
    // The hidden record is unlisted, but it is no record, so excludeUnlisted keeps the account.
    assert.equal((await page({ excludeUnlisted: true })).includes("hiddenorg"), true, search);
  }
  assert.deepEqual(names(await ok(db, { search: "", hasOrganizationRecord: true })), [
    "hiddenprofile",
  ]);
  assert.deepEqual(names(await ok(db, { search: "", hasOrganizationRecord: false })), [
    "hiddenorg",
    "person",
  ]);
});
