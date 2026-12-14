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
