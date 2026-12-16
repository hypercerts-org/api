// Shared setup for the record URI filter tests: the endpoints with `uris`, the
// collection each lists, and a PGlite database seeded with the HTTP suites'
// dataset (as response parity seeds it), queried through the generated
// handlers with HappyView's parameter decoding.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { sharedSeedRows } from "../../../tooling/seed.js";
import {
  createDatabase,
  hideRecords,
  runHandler,
  seedRecords,
  xrpcParams,
} from "../../pglite/happyview.js";
import { walk } from "../helpers/walk.js";
import { listCursorEndpoints, luaPool } from "../list-cases/harness.js";

/** The 13 lists and the search that gained `uris`, with the collection each selects. */
export const ADDED = {
  "app.certified.badge.listBadgeAwards": "app.certified.badge.award",
  "app.certified.badge.listBadgeDefinitions": "app.certified.badge.definition",
  "app.certified.badge.listBadgeResponses": "app.certified.badge.response",
  "app.certified.badge.searchBadgeDefinitions": "app.certified.badge.definition",
  "app.certified.link.listEvmLinks": "app.certified.link.evm",
  "org.hypercerts.claim.listContributions": "org.hypercerts.claim.contribution",
  "org.hypercerts.claim.listContributorInformation": "org.hypercerts.claim.contributorInformation",
  "org.hypercerts.claim.listRights": "org.hypercerts.claim.rights",
  "org.hypercerts.context.listAcknowledgements": "org.hypercerts.context.acknowledgement",
  "org.hypercerts.context.listEvaluations": "org.hypercerts.context.evaluation",
  "org.hypercerts.context.listMeasurements": "org.hypercerts.context.measurement",
  "org.hypercerts.entity.listFeatures": "org.hypercerts.entity.feature",
  "org.hypercerts.vocab.listVocabTags": "org.hypercerts.vocab.tag",
  "org.hypercerts.workscope.listWorkscopeTags": "org.hypercerts.workscope.tag",
};

/** The four lists that already had `uris` and got the bounded AT-URI check. */
export const OLDER = {
  "org.hypercerts.claim.listActivities": "org.hypercerts.claim.activity",
  "org.hypercerts.funding.listReceipts": "org.hypercerts.funding.receipt",
  "app.certified.location.listLocations": "app.certified.location",
  "org.hypercerts.context.listAttachments": "org.hypercerts.context.attachment",
};

const all = await listCursorEndpoints();

/** Manifest endpoints `{ id, source, required, properties }` for the given ids. */
export function endpointsFor(ids) {
  return Object.keys(ids).map((id) => {
    const endpoint = all.find((item) => item.id === id);
    assert.ok(endpoint, `${id} is not a manifest list`);
    return endpoint;
  });
}

/** Required parameters with neutral values: a blank search term applies no text filter. */
const neutral = (endpoint) => (endpoint.required.includes("search") ? { search: "" } : {});

/** A well-formed URI in the endpoint's collection that names no record. */
export const missingUri = (collection, index = 0) =>
  `at://did:plc:nosuchrecordrepo/${collection}/missing${index}`;

/**
 * A database with the HTTP suites' rows and their recorded validation failures,
 * and runners for the list endpoints on it. Call close() when done.
 */
export async function seededDatabase() {
  const directory = new URL("../../http/fixtures/", import.meta.url);
  const fixtures = await Promise.all(
    readdirSync(directory)
      .filter((name) => name.endsWith(".fixture.js"))
      .toSorted()
      .map((name) => import(new URL(name, directory).href)),
  );
  const db = await createDatabase();
  await seedRecords(db, [...sharedSeedRows, ...fixtures.flatMap(({ seedRows }) => seedRows)]);
  await hideRecords(
    db,
    fixtures.flatMap(({ invalidRecords = [] }) => invalidRecords),
  );
  // One long-lived Lua worker: starting a process per handler run is the slow part.
  const lua = luaPool(1);

  /**
   * A successful response: `{ items, cursor, totalCount }`, items under the list's
   * array key. Parameters are decoded as a query string unless `raw` is set.
   */
  async function page(endpoint, params, raw = false) {
    const full = { ...neutral(endpoint), ...params };
    const decoded = raw ? full : xrpcParams(full, { properties: endpoint.properties });
    const [{ outcome }] = await runHandler(
      db,
      endpoint.source,
      [{ name: endpoint.id, params: decoded }],
      undefined,
      lua.run,
    );
    assert.ifError(outcome.error);
    const key = Object.keys(outcome.result).find((name) => Array.isArray(outcome.result[name]));
    assert.ok(key, `${endpoint.id}: no list in the response`);
    return {
      items: outcome.result[key],
      cursor: outcome.result.cursor,
      totalCount: outcome.result.totalCount,
    };
  }

  /** Every visible record of the list in its default order, in one page. */
  async function everything(endpoint, params = {}) {
    const found = await page(endpoint, { limit: 100, ...params });
    assert.equal(found.cursor, undefined, `${endpoint.id}: the dataset must fit on one page`);
    return found.items;
  }

  /** Every page of a walk with `params`, one record at a time. */
  const pages = (endpoint, params) => walk((next) => page(endpoint, next), { ...params, limit: 1 });

  async function close() {
    lua.close();
    await db.close();
  }

  return { db, page, everything, pages, close };
}
