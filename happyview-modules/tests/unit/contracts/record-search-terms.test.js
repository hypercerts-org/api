// Search terms on the five record searches (TECH-1062): trimmed, literal,
// case-insensitive substring, and a multi-word term is one phrase. Each search
// is checked by its results and its count, on PGlite.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#154.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { BETA, EPSILON, SEARCHES, searchDatabase } from "./record-search-fixtures.js";

const database = await searchDatabase();
after(() => database.close());

const records = SEARCHES.filter(({ key }) => key !== "profiles" && key !== "actors");
const searches = Object.fromEntries(SEARCHES.map((search) => [search.name, search]));

async function found(search, term) {
  const ids = [];
  for (const sortBy of ["createdAt", "relevance"]) {
    const body = await database.ok(search, {
      search: term,
      sortBy,
      limit: 100,
      includeTotal: true,
    });
    const page = body[search.key].map(search.id).toSorted();
    assert.equal(body.totalCount, page.length, `${search.name} ${JSON.stringify(term)} ${sortBy}`);
    ids.push(page);
  }
  assert.deepEqual(
    ids[0],
    ids[1],
    `${search.name} ${JSON.stringify(term)}: same matches in both modes`,
  );
  return ids[0];
}

test("a multi-word term matches as one phrase, not as all of its words (154-15)", async () => {
  // "Delta of the river" (r2) has both words but not the phrase.
  for (const search of records) {
    assert.deepEqual(await found(search, "river delta"), ["r1", "r3"], search.name);
    assert.deepEqual(await found(search, "delta river"), [], search.name);
  }
  assert.deepEqual(await found(searches.searchProfiles, "beta river"), [BETA]);
  assert.deepEqual(await found(searches.searchProfiles, "river beta"), []);
  assert.deepEqual(await found(searches.searchOrganizations, "beta river"), [BETA]);
  assert.deepEqual(await found(searches.searchOrganizations, "river beta"), []);
});

test("a term is trimmed and matched case-insensitively, with the same results as lower case (154-14)", async () => {
  for (const search of records) {
    assert.deepEqual(await found(search, "  RIVER Delta  "), await found(search, "river delta"));
    assert.deepEqual(await found(search, "  RIVER Delta  "), ["r1", "r3"], search.name);
  }
  for (const search of [searches.searchProfiles, searches.searchOrganizations]) {
    assert.deepEqual(await found(search, "  BETA River "), await found(search, "beta river"));
    assert.deepEqual(await found(search, "  BETA River "), [BETA], search.name);
  }
});

test("%, _ and ! in a term match only themselves (154-14)", async () => {
  // Only "Spring sale 50%_off!" contains these characters; it is a record title
  // and EPSILON's profile description. No organization contains it.
  for (const term of ["%", "_", "!", "%_o", "50%_OFF!"]) {
    for (const search of records) {
      assert.deepEqual(await found(search, term), ["r6"], `${search.name} ${term}`);
    }
    assert.deepEqual(await found(searches.searchProfiles, term), [EPSILON], term);
    assert.deepEqual(await found(searches.searchOrganizations, term), [], term);
  }
});
