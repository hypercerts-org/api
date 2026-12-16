// A URI naming a hidden record selects nothing, and a record whose other
// version failed validation is selected once, at its current CID. Runs the
// generated handlers on PGlite seeded with the HTTP suites' dataset.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#136.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { hideRecords } from "../../pglite/happyview.js";
import { ADDED, endpointsFor, seededDatabase } from "./uris-filter-dataset.js";

const endpoints = endpointsFor(ADDED);
const { db, page, everything, close } = await seededDatabase();
after(close);

// Records validation failures for the test's duration only.
async function withFailures(failures, check) {
  await hideRecords(db, failures);
  try {
    await check();
  } finally {
    for (const { uri } of failures) {
      await db.query("DELETE FROM hc_validation.invalid_records WHERE uri = $1", [uri]);
    }
  }
}

test("a URI of a record whose current version failed validation is omitted and not counted on all 14 endpoints (136-10)", async () => {
  for (const endpoint of endpoints) {
    const [hidden, shown] = await everything(endpoint);
    const collection = ADDED[endpoint.id];
    await withFailures([{ uri: hidden.uri, cid: hidden.cid, collection }], async () => {
      const found = await page(endpoint, {
        uris: [hidden.uri, shown.uri],
        includeTotal: true,
      });
      assert.deepEqual(found.items, [shown], endpoint.id);
      assert.equal(found.totalCount, 1, endpoint.id);
      const alone = await page(endpoint, { uris: [hidden.uri], includeTotal: true });
      assert.deepEqual(alone, { items: [], cursor: undefined, totalCount: 0 }, endpoint.id);
    });
  }
});

test("a record with another, failed version is returned once at its current CID on all 14 endpoints (136-11)", async () => {
  for (const endpoint of endpoints) {
    const [current] = await everything(endpoint);
    const collection = ADDED[endpoint.id];
    const older = { uri: current.uri, cid: `${current.cid}-older`, collection };
    await withFailures([older], async () => {
      const found = await page(endpoint, { uris: [current.uri], includeTotal: true });
      assert.deepEqual(found.items, [current], endpoint.id);
      assert.equal(found.items[0].cid, current.cid, endpoint.id);
      assert.equal(found.totalCount, 1, endpoint.id);
    });
  }
});
