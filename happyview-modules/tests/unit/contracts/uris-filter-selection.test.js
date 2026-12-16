// `uris` on 13 record lists and searchBadgeDefinitions (TECH-962) selects the
// named current, visible records in list order, with the list's cursor, limit
// and totalCount, and intersects with every other filter. Runs the generated
// handlers on PGlite seeded with the HTTP suites' dataset.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#136.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { ADDED, endpointsFor, missingUri, seededDatabase } from "./uris-filter-dataset.js";

const endpoints = endpointsFor(ADDED);
const { page, everything, pages, close } = await seededDatabase();
after(close);

const uris = (items) => items.map((item) => item.uri);

// The first, second and last record of a list; the dataset has at least three.
function threeOf(endpoint, listed) {
  assert.ok(listed.length >= 3, `${endpoint.id}: fixture needs three visible records`);
  return [listed[0], listed[1], listed.at(-1)];
}

test("one URI, as an array or a single value, returns exactly that record's list view on all 14 endpoints (136-3)", async () => {
  for (const endpoint of endpoints) {
    const [first, , last] = threeOf(endpoint, await everything(endpoint));
    for (const chosen of [first, last]) {
      for (const value of [[chosen.uri], chosen.uri]) {
        const found = await page(endpoint, { uris: value }, true);
        assert.deepEqual(found.items, [chosen], `${endpoint.id}: ${JSON.stringify(value)}`);
        assert.equal(found.cursor, undefined, endpoint.id);
      }
    }
  }
});

test("missing URIs are left out without an error and the rest keep list order on all 14 endpoints (136-4, 136-14)", async () => {
  for (const endpoint of endpoints) {
    const collection = ADDED[endpoint.id];
    for (const sortDirection of ["desc", "asc"]) {
      const chosen = threeOf(endpoint, await everything(endpoint, { sortDirection }));
      // Input order is reversed and interleaved with missing records.
      const requested = [
        missingUri(collection, 1),
        chosen[2].uri,
        chosen[0].uri,
        missingUri(collection, 2),
        chosen[1].uri,
      ];
      const found = await page(endpoint, { uris: requested, sortDirection, limit: 100 });
      assert.deepEqual(found.items, chosen, `${endpoint.id} ${sortDirection}`);
      const none = await page(endpoint, {
        uris: [missingUri(collection, 3)],
        includeTotal: true,
      });
      assert.deepEqual(none, { items: [], cursor: undefined, totalCount: 0 }, endpoint.id);
    }
  }
});

test("a repeated URI returns its record once and counts it once on all 14 endpoints (136-5)", async () => {
  for (const endpoint of endpoints) {
    const [first, second] = threeOf(endpoint, await everything(endpoint));
    const found = await page(endpoint, {
      uris: [second.uri, first.uri, second.uri, first.uri, first.uri],
      includeTotal: true,
    });
    assert.deepEqual(found.items, [first, second], endpoint.id);
    assert.equal(found.totalCount, 2, endpoint.id);
  }
});

test("100 distinct URIs are accepted and every visible match is returned on all 14 endpoints (136-6)", async () => {
  for (const endpoint of endpoints) {
    const listed = await everything(endpoint);
    const collection = ADDED[endpoint.id];
    const requested = uris(listed).toReversed();
    for (let index = 0; requested.length < 100; index += 1) {
      requested.push(missingUri(collection, index));
    }
    assert.equal(new Set(requested).size, 100);
    const found = await page(endpoint, { uris: requested, includeTotal: true, limit: 100 });
    assert.deepEqual(found.items, listed, endpoint.id);
    assert.equal(found.totalCount, listed.length, endpoint.id);
  }
});

test("pages of a URI selection continue without gaps or repeats and count every page in both directions on all 14 endpoints (136-14, 136-15, 136-16)", async () => {
  for (const endpoint of endpoints) {
    for (const sortDirection of ["desc", "asc"]) {
      const chosen = threeOf(endpoint, await everything(endpoint, { sortDirection }));
      const walked = await pages(endpoint, {
        uris: uris(chosen).toReversed(),
        sortDirection,
        includeTotal: true,
      });
      const label = `${endpoint.id} ${sortDirection}`;
      assert.deepEqual(
        walked.flatMap(({ items }) => items),
        chosen,
        label,
      );
      for (const { totalCount } of walked) assert.equal(totalCount, chosen.length, label);
    }
  }
});

// The filter each list combines with `uris` here: the publisher, or the
// endpoint's documented replacement for it.
function otherFilter(endpoint, record) {
  if (endpoint.properties.authors) return { authors: [record.did] };
  if (endpoint.properties.actors) return { actors: [record.did] };
  return { badgeAward: record.record.badgeAward.uri };
}

test("uris with another filter returns only the named records that also pass that filter on all 14 endpoints (136-12, 136-18)", async () => {
  for (const endpoint of endpoints) {
    const listed = await everything(endpoint);
    // A filter value that keeps some records and drops others.
    let filter;
    let kept;
    for (const record of listed) {
      filter = otherFilter(endpoint, record);
      kept = await everything(endpoint, filter);
      if (kept.length > 0 && kept.length < listed.length) break;
    }
    const keptUris = new Set(uris(kept));
    const dropped = listed.filter((item) => !keptUris.has(item.uri));
    const label = `${endpoint.id} ${JSON.stringify(filter)}`;
    assert.ok(kept.length > 0, `${label}: the filter keeps no record`);
    assert.ok(dropped.length > 0, `${label}: the filter drops no record`);
    const requested = [...uris(dropped).slice(0, 2), ...uris(kept).slice(0, 2)];
    const expected = kept.slice(0, 2);
    const found = await page(endpoint, { ...filter, uris: requested, includeTotal: true });
    assert.deepEqual(found.items, expected, label);
    assert.equal(found.totalCount, expected.length, label);
  }
});
