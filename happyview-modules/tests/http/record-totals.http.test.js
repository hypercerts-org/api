import assert from "node:assert/strict";
import test from "node:test";
import { contractUrl, requireContractTarget } from "./helpers.js";

const base = requireContractTarget();

async function get(nsid, params) {
  const response = await fetch(contractUrl(base, nsid, params), {
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

for (const [nsid, key] of [
  ["app.certified.badge.listBadgeAwards", "badgeAwards"],
  ["app.certified.badge.listBadgeDefinitions", "badgeDefinitions"],
  ["app.certified.badge.listBadgeResponses", "badgeResponses"],
  ["app.certified.location.listLocations", "locations"],
  ["app.certified.link.listEvmLinks", "evmLinks"],
  ["org.hypercerts.claim.listContributions", "contributions"],
  ["org.hypercerts.claim.listContributorInformation", "contributorInformation"],
  ["org.hypercerts.claim.listRights", "rights"],
  ["org.hypercerts.context.listAcknowledgements", "acknowledgements"],
  ["org.hypercerts.context.listAttachments", "attachments"],
  ["org.hypercerts.context.listEvaluations", "evaluations"],
  ["org.hypercerts.context.listMeasurements", "measurements"],
  ["org.hypercerts.entity.listFeatures", "features"],
  ["org.hypercerts.vocab.listVocabTags", "vocabTags"],
  ["org.hypercerts.workscope.listWorkscopeTags", "workscopeTags"],
]) {
  test(`${nsid} selects current records by URI in list order before counting and paging`, async () => {
    const records = (await get(nsid, { limit: 100 }))[key];
    const first = records[0];
    const last = records.at(-1);
    const missing = first.uri.replace(/\/[^/]+$/, "/missing");
    const uris = [last.uri, missing, first.uri, last.uri];
    const page = await get(nsid, { uris, limit: 1, includeTotal: true });
    assert.deepEqual(page[key], [first]);
    assert.equal(page.totalCount, 2);
    assert.ok(page.cursor);
    const next = await get(nsid, {
      uris: [first.uri, last.uri, missing],
      cursor: page.cursor,
      includeTotal: true,
    });
    assert.deepEqual(next, { [key]: [last], totalCount: 2 });
    assert.deepEqual(await get(nsid, { uris, sortDirection: "asc" }), { [key]: [last, first] });
    assert.deepEqual(await get(nsid, { uris: first.uri }), { [key]: [first] });

    const excluded =
      key === "badgeResponses"
        ? { badgeAward: "at://did:web:absent.invalid/app.certified.badge.award/missing" }
        : { [key === "evmLinks" ? "actors" : "authors"]: ["did:web:absent.invalid"] };
    assert.deepEqual(await get(nsid, { ...excluded, uris, includeTotal: true }), {
      [key]: [],
      totalCount: 0,
    });
  });

  test(`${nsid} counts visible matches independently of cursor and limit`, async () => {
    const plain = await get(nsid, { limit: 100 });
    assert.equal(plain.cursor, undefined, "fixture should fit on a single page");
    assert.equal(plain.totalCount, undefined);
    const records = plain[key];
    assert.ok(records.length > 1, "need a second page");
    const first = await get(nsid, { limit: 1, includeTotal: true });
    assert.equal(first.totalCount, records.length);
    assert.deepEqual(first[key], records.slice(0, 1));
    assert.ok(first.cursor);
    const rest = await get(nsid, { limit: 100, includeTotal: true, cursor: first.cursor });
    assert.deepEqual(rest, { [key]: records.slice(1), totalCount: records.length });

    // Compare the filtered total with the same ordinary list, including its hydrated views.
    const publisher = records[0].uri.split("/")[2];
    const filter =
      key === "badgeResponses"
        ? { badgeAward: records[0].record.badgeAward.uri }
        : { [key === "evmLinks" ? "actors" : "authors"]: [publisher, publisher] };
    const params = { ...filter, sortDirection: "asc", limit: 100 };
    const filtered = await get(nsid, { ...params, includeTotal: false });
    assert.ok(filtered[key].length > 0);
    assert.equal(filtered.totalCount, undefined);
    assert.deepEqual(await get(nsid, { ...params, includeTotal: true }), {
      ...filtered,
      totalCount: filtered[key].length,
    });
  });
}
