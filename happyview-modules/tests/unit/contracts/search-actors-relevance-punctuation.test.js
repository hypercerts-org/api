// searchActors relevance with punctuation in the term: the term stays literal,
// so a word starts with it only where the whole term, punctuation included,
// follows a space or one of - _ . @ /. The account's rank is the better of its
// two names; ties keep the createdAt order.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { account, database, names, ORGANIZATION, ok, PROFILE, row } from "./search-actors-db.js";

const db = await database([
  // 3: "/green.org" starts a word.
  row(account("slash"), PROFILE, 1, { displayName: "Team/Green.org" }),
  // 4 from the legal name, better than the profile's 2.
  row(account("better"), PROFILE, 2, { displayName: "Evergreen.org" }),
  row(account("better"), ORGANIZATION, 7, { legalName: "Green.org Foundation" }),
  // 2: contains the term, no word starts with it.
  row(account("contains"), PROFILE, 3, { displayName: "Evergreen.org" }),
  // 3 from the legal name's later occurrence after @.
  row(account("at"), PROFILE, 4, { displayName: "Green-Org" }),
  row(account("at"), ORGANIZATION, 8, { legalName: "Evergreen.org @green.org" }),
  // 5: the legal name equals the term.
  row(account("equal"), ORGANIZATION, 5, { legalName: "GREEN.ORG" }),
  // 2: "Green-Org" is not the literal term, so only "Evergreen.org" matches.
  row(account("hyphen"), PROFILE, 6, { displayName: "Evergreen.org Green-Org" }),
  // No match: punctuation in the term is literal.
  row(account("nomatch"), PROFILE, 9, { displayName: "Green-Org" }),
]);
after(() => db.close());

test("searchActors relevance keeps punctuation in the term literal (155-17)", async () => {
  const params = { search: "green.org", sortBy: "relevance" };
  assert.deepEqual(names(await ok(db, params)), [
    "equal",
    "better",
    "at",
    "slash",
    "hyphen",
    "contains",
  ]);
  assert.deepEqual(names(await ok(db, { ...params, sortDirection: "asc" })), [
    "equal",
    "better",
    "slash",
    "at",
    "contains",
    "hyphen",
  ]);
  // The match set itself is unchanged by ranking.
  assert.deepEqual(names(await ok(db, { search: "green.org", sortDirection: "asc" })), [
    "slash",
    "better",
    "contains",
    "at",
    "equal",
    "hyphen",
  ]);
});
