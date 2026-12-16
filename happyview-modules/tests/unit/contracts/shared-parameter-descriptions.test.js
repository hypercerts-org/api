// Shared query parameters use one wording each, with an endpoint-specific fact
// kept as an added sentence. Later families (search totals, relationship totals,
// searchActors) are checked only for the promises the shared wording makes, not
// for exact text.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#141.
import assert from "node:assert/strict";
import test from "node:test";
import { cursorFor } from "../list-cases/fixtures.js";
import { listCursorEndpoints } from "../list-cases/harness.js";

const endpoints = await listCursorEndpoints();
const byName = (id) => id.split(".").pop();
const withParameter = (name) => endpoints.filter(({ properties }) => properties[name]);
const description = (endpoint, name) => endpoint.properties[name].description;

/** Asserts each endpoint's description is `base` plus its listed note, or `base` alone. */
function assertBaseWithNotes(group, name, base, notes) {
  for (const endpoint of group) {
    const note = notes[byName(endpoint.id)];
    const expected = note ? `${base} ${note}` : base;
    assert.equal(description(endpoint, name), expected, `${endpoint.id}: ${name}`);
  }
  const seen = new Set(group.map(({ id }) => byName(id)));
  for (const noted of Object.keys(notes)) assert.ok(seen.has(noted), `${noted} has ${name}`);
}

test("every uris description names the endpoint's own collection in one pattern (141-10)", () => {
  const group = withParameter("uris");
  assert.equal(group.length, 21);
  for (const endpoint of group) {
    const collection = cursorFor(endpoint, "desc").u.split("/")[3];
    let expected = `Select these ${collection} records by AT-URI with a DID authority, up to 100. Matching uses the URI, not a CID version. Results follow the list's sort order, not input order.`;
    if (byName(endpoint.id) === "listBadgeAwards") {
      expected += " Use badgeUris to select awards by their definition.";
    }
    assert.equal(description(endpoint, "uris"), expected, endpoint.id);
  }
});

test("every authors description uses one wording, with notes only on measurements and receipts (141-11)", () => {
  const group = withParameter("authors");
  assert.equal(group.length, 19);
  assertBaseWithNotes(
    group,
    "authors",
    "DIDs of the repositories that published the records, up to 100; a record matches any of them.",
    {
      listMeasurements: "This is the publisher, not record.measurers.",
      listReceipts: "Includes facilitator, personal and group repositories.",
    },
  );
});

test("record-list includeTotal descriptions use one wording, with notes only on profiles, organizations and evaluations (141-11)", () => {
  const recordLists = withParameter("includeTotal").filter(
    ({ id }) =>
      !byName(id).startsWith("search") &&
      !id.startsWith("app.certified.feed.") &&
      !id.startsWith("app.certified.graph."),
  );
  assertBaseWithNotes(
    recordLists,
    "includeTotal",
    "When true, include totalCount: the exact number of visible records matching all filters, before cursor and limit, also on an empty page. Omit or set to false to skip counting.",
    {
      listProfiles: "Accounts that also have an organization record count too.",
      listOrganizations: "Organizations without a profile count too.",
      listEvaluations: "Records over the 1,000-evaluator limit are not listed and do not count.",
    },
  );
});

test("every includeTotal description promises an exact count before cursor and limit, also on an empty page (141-11)", () => {
  for (const endpoint of withParameter("includeTotal")) {
    assert.match(
      description(endpoint, "includeTotal"),
      /^(When true, include totalCount: the exact number of |Accepted so clients can send the same parameters to every list; ).*before cursor and limit, also on an empty page\./,
      endpoint.id,
    );
  }
});

const ACCOUNT_WORDING =
  "Filter by whether the account has an app.certified.actor.organization/self record. false keeps accounts without one, regardless of profile presence; it does not prove the account is a person.";
const RECORD_WORDING =
  "Filter by whether the record's publisher has an app.certified.actor.organization/self record. false keeps records whose publisher has none, regardless of profile presence.";

test("hasOrganizationRecord uses one wording for record lists and one for profile lists (141-11)", () => {
  const group = withParameter("hasOrganizationRecord").filter(
    ({ id }) => byName(id) !== "searchActors",
  );
  assert.equal(group.length, 7);
  for (const endpoint of group) {
    const accounts = endpoint.id.startsWith("app.certified.actor.");
    assert.equal(
      description(endpoint, "hasOrganizationRecord"),
      accounts ? ACCOUNT_WORDING : RECORD_WORDING,
      endpoint.id,
    );
  }
});

test("searchActors describes hasOrganizationRecord with the shared account wording (141-11)", () => {
  const searchActors = endpoints.find(({ id }) => id === "app.certified.actor.searchActors");
  assert.equal(description(searchActors, "hasOrganizationRecord"), ACCOUNT_WORDING);
});
