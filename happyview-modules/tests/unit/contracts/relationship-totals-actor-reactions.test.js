// getActorLikes and getActorReposts (TECH-1061) on PGlite with the record
// validator's migrations. includeTotal=true adds totalCount and changes nothing
// else: every page has the same rows and cursor as the uncounted walk. The total
// counts each liked or reposted subject URI once, whatever its CID, and leaves
// out hidden records and other actors' reactions.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#153.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  createDatabase,
  hideRecords,
  runHandler,
  seedRecords,
  xrpcParams,
} from "../../pglite/happyview.js";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";

const ACTOR = "did:plc:actor";
const OTHER = "did:plc:other";
const subject = (n) => `at://did:plc:subjects/org.hypercerts.claim.activity/s${n}`;

const lists = [
  { id: "app.certified.feed.getActorLikes", collection: "app.certified.feed.like", key: "likes" },
  {
    id: "app.certified.feed.getActorReposts",
    collection: "app.certified.feed.repost",
    key: "reposts",
  },
];

// Reactions are created one minute apart in the order they are built.
const tick = clock();
function reaction(did, collection, subjectNumber, { cid = "cid-subject" } = {}) {
  const { minute, at } = tick();
  const rkey = `r${String(minute).padStart(3, "0")}`;
  return recordRow(
    did,
    collection,
    rkey,
    { subject: { uri: subject(subjectNumber), cid } },
    { at },
  );
}

// Per collection: the actor reacts to subject 1 three times (two CIDs, the first
// record is the earliest), to subjects 2 to 5 once, and to subject 6 only in a
// hidden record. Another actor's reaction to subject 7 is not the actor's.
function fixture(collection) {
  const first = reaction(ACTOR, collection, 1);
  const rows = [
    first,
    reaction(ACTOR, collection, 2),
    reaction(ACTOR, collection, 1, { cid: "cid-subject-edited" }),
    reaction(ACTOR, collection, 3),
    reaction(ACTOR, collection, 4),
    reaction(ACTOR, collection, 1),
    reaction(ACTOR, collection, 5),
    reaction(OTHER, collection, 7),
  ];
  const hidden = reaction(ACTOR, collection, 6);
  return { first, rows: [...rows, hidden], hidden };
}

const fixtures = new Map(lists.map(({ collection }) => [collection, fixture(collection)]));
const db = await createDatabase();
after(() => db.close());
await seedRecords(
  db,
  [...fixtures.values()].flatMap(({ rows }) => rows),
);
await hideRecords(
  db,
  [...fixtures.values()].map(({ hidden }) => hidden),
);

// Runs one request as HappyView would decode its query string.
async function request(id, query) {
  const params = xrpcParams(query, queryLexicon(id).defs.main.parameters);
  const [{ outcome }] = await runHandler(db, handlerSource(id), [{ name: id, params }]);
  assert.ifError(outcome.error);
  return outcome.result;
}

const pages = (id, query) => walk((params) => request(id, params), query);

const withoutTotal = ({ totalCount, ...page }) => page;

for (const { id, collection, key } of lists) {
  const name = id.split(".").at(-1);

  test(`${name} counted pages equal uncounted pages in rows and cursor (153-8)`, async () => {
    for (const direction of ["desc", "asc"]) {
      const query = { actor: ACTOR, sortDirection: direction, limit: "2" };
      const plain = await pages(id, query);
      const counted = await pages(id, { ...query, includeTotal: "true" });
      assert.equal(plain.length, 3, `${name} ${direction}: five subjects, two per page`);
      assert.equal(counted.length, plain.length, `${name} ${direction}: page count`);
      for (const [index, page] of counted.entries()) {
        assert.equal(Object.hasOwn(plain[index], "totalCount"), false);
        assert.equal(page.totalCount, 5, `${name} ${direction}: page ${index} total`);
        assert.deepEqual(withoutTotal(page), plain[index], `${name} ${direction}: page ${index}`);
      }
    }
  });

  test(`${name} totalCount counts each subject URI once, represented by the earliest record (153-4)`, async () => {
    const { first } = fixtures.get(collection);
    const page = await request(id, { actor: ACTOR, limit: "100", includeTotal: "true" });
    // Subjects 1 to 5: three reactions to subject 1 under two CIDs count once; the
    // hidden reaction (subject 6) and the other actor's (subject 7) do not count.
    assert.equal(page.totalCount, 5);
    assert.equal(page[key].length, 5);
    const uris = JSON.stringify(page[key]);
    assert.ok(uris.includes(first.uri), `${name}: earliest record represents subject 1`);
    const others = fixtures
      .get(collection)
      .rows.filter((row) => row.record.subject.uri === subject(1) && row.uri !== first.uri);
    for (const row of others) assert.ok(!uris.includes(row.uri), `${name}: ${row.uri} collapsed`);
  });
}
