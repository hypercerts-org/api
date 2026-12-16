// searchActors createdAt order on real rows: an account's time is the earlier
// of its profile and organization records, each with the timestamp fallback
// (valid zoned createdAt, else indexedAt, else row creation time), then the
// account DID in the same direction.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stamp } from "../helpers/records.js";
import {
  account,
  database,
  names,
  ORGANIZATION,
  ok,
  PROFILE,
  row,
  walk,
} from "./search-actors-db.js";

const person = (name, minute, value) =>
  row(account(name), PROFILE, minute, { displayName: `Clock ${name}`, ...value });

const rows = [
  // [10] A valid createdAt.
  person("valid", 10),
  // [3] An unparseable createdAt falls back to indexedAt.
  person("unparsed", 3, { createdAt: "yesterday" }),
  // [5] A createdAt without a zone is not used.
  person("unzoned", 5, { createdAt: "2026-01-01T00:20:00" }),
  // [9] No createdAt at all.
  person("missing", 9, { createdAt: undefined }),
  // [7] An organization whose createdAt has the unknown-offset -00:00 zone.
  row(account("negzero"), ORGANIZATION, 7, {
    legalName: "Clock negzero",
    createdAt: "2026-01-01T00:30:00-00:00",
  }),
  // [1] No usable createdAt and no indexedAt: the row's creation time.
  person("rowtime", 40, { createdAt: "soon" }),
  // [4] The profile's fallback (indexedAt 4) is earlier than the organization's createdAt [14].
  person("mixed", 4, { createdAt: "later" }),
  row(account("mixed"), ORGANIZATION, 14, { legalName: "Mixed Ltd" }),
  // [12] The organization record is earlier than the profile [15].
  person("orgfirst", 15),
  row(account("orgfirst"), ORGANIZATION, 12, { legalName: "Orgfirst Ltd" }),
  // [8] Three accounts with the same time; tiec gets it from its organization.
  person("tiea", 8),
  person("tieb", 8),
  person("tiec", 20),
  row(account("tiec"), ORGANIZATION, 8, { legalName: "Tie C" }),
];

const db = await database(rows);
after(() => db.close());
await db.query("UPDATE happyview_records SET indexed_at = NULL, created_at = $1 WHERE did = $2", [
  stamp(1),
  account("rowtime"),
]);

const ASC = [
  "rowtime",
  "unparsed",
  "mixed",
  "unzoned",
  "negzero",
  "tiea",
  "tieb",
  "tiec",
  "missing",
  "valid",
  "orgfirst",
];

test("searchActors orders accounts by their earlier record with the timestamp fallback (155-16)", async () => {
  assert.deepEqual(names(await ok(db, { search: "", sortDirection: "asc", limit: 100 })), ASC);
  // The default is newest first.
  assert.deepEqual(names(await ok(db, { search: "", limit: 100 })), ASC.toReversed());
  // The same order with a term, where each account's other record is looked up.
  assert.deepEqual(names(await ok(db, { search: "clock", sortDirection: "asc", limit: 100 })), ASC);
});

test("searchActors breaks equal account times by DID in the sort direction (155-16)", async () => {
  for (const [sortDirection, expected] of [
    ["asc", ["tiea", "tieb", "tiec"]],
    ["desc", ["tiec", "tieb", "tiea"]],
  ]) {
    const all = names(await ok(db, { search: "", sortDirection, limit: 100 }));
    assert.deepEqual(
      all.filter((name) => name.startsWith("tie")),
      expected,
      sortDirection,
    );
    // One account per page across the tie: no repeats and no gaps.
    const pages = await walk(db, { search: "", sortDirection });
    assert.deepEqual(pages.flatMap(names), all, sortDirection);
  }
});
