// searchActors paging on PGlite: limit bounds and default, malformed cursors,
// and totalCount on a page past the end. The cursor length cap is checked for
// every cursor endpoint in cursor-length-limit.test.js.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { hexCursor } from "../list-cases/harness.js";
import { account, database, names, ok, PROFILE, row, search } from "./search-actors-db.js";

// 105 people named "Member n", one minute apart: more than the largest page.
const COUNT = 105;
const db = await database(
  Array.from({ length: COUNT }, (_, index) =>
    row(account(`m${String(index).padStart(3, "0")}`), PROFILE, index, {
      displayName: `Member ${index}`,
    }),
  ),
);
after(() => db.close());

const newest = (count) =>
  Array.from({ length: count }, (_, index) => `m${String(COUNT - 1 - index).padStart(3, "0")}`);

test("searchActors returns 25 accounts by default and accepts limit 1 and 100 (155-12)", async () => {
  const page = await ok(db, { search: "member" });
  assert.deepEqual(names(page), newest(25));
  assert.equal(typeof page.cursor, "string");
  for (const limit of [1, "1", 100, "100"]) {
    const body = await ok(db, { search: "member", limit });
    assert.deepEqual(names(body), newest(Number(limit)), `limit ${limit}`);
    assert.equal(typeof body.cursor, "string", `limit ${limit}`);
  }
});

test("searchActors rejects a limit outside 1 to 100 or not an integer (155-12)", async () => {
  for (const limit of [0, "0", 101, "101", "1.5", 1.5, "-1", "ten", ""]) {
    const { error } = await search(db, { search: "member", limit });
    assert.match(error ?? "", /^InvalidRequest: limit must be an integer/, `limit ${limit}`);
  }
});

test("searchActors rejects malformed cursors (155-14)", async () => {
  const { cursor } = await ok(db, { search: "member", limit: 1 });
  const decoded = JSON.parse(Buffer.from(cursor, "hex").toString("utf8"));
  for (const [label, value] of [
    ["empty", ""],
    ["not hex", "zz"],
    ["odd length", "abc"],
    ["uppercase hex", cursor.toUpperCase()],
    ["not JSON", Buffer.from("not json").toString("hex")],
    ["missing t", hexCursor({ v: 1, d: "desc", u: decoded.u })],
    ["URI key", hexCursor({ ...decoded, u: `at://${decoded.u}/${PROFILE}/self` })],
    ["bad time", hexCursor({ ...decoded, t: "yesterday" })],
    ["extra key", hexCursor({ ...decoded, x: 1 })],
  ]) {
    const { error } = await search(db, { search: "member", cursor: value });
    assert.match(error ?? "", /^InvalidRequest: cursor is malformed/, label);
  }
});

test("searchActors keeps totalCount on a page past the end (155-15)", async () => {
  const first = await ok(db, { search: "member", limit: 1 });
  const decoded = JSON.parse(Buffer.from(first.cursor, "hex").toString("utf8"));
  // A cursor older than every account: the next page is past the end.
  const pastEnd = hexCursor({ ...decoded, t: "2000-01-01T00:00:00.000000Z" });
  for (const includeTotal of [true, "true"]) {
    const body = await ok(db, { search: "member", cursor: pastEnd, includeTotal });
    assert.deepEqual(body, { actors: [], totalCount: COUNT });
  }
  assert.deepEqual(await ok(db, { search: "member", cursor: pastEnd }), { actors: [] });
  assert.deepEqual(await ok(db, { search: "member", cursor: pastEnd, includeTotal: false }), {
    actors: [],
  });
});
