// listProfiles and listOrganizations totals (TECH-962), run with the real
// handlers on PGlite. Each list counts its own visible records: a missing
// sidecar (the other record type) does not exclude an account, an account with
// both records is in both totals, and a hidden record is in neither page nor total.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#135.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { clock, recordRow } from "../helpers/records.js";
import { walk } from "../helpers/walk.js";
import { luaPool } from "../list-cases/harness.js";

const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";

// Per account: which records it has, and which of them fail validation.
const accounts = {
  "did:plc:profileonly": { profile: true },
  "did:plc:organizationonly": { organization: true },
  "did:plc:both": { profile: true, organization: true },
  "did:plc:hiddenorganization": { profile: true, organization: "hidden" },
  "did:plc:hiddenprofile": { profile: "hidden", organization: true },
};

const tick = clock();
const rows = [];
const hidden = [];
for (const [did, account] of Object.entries(accounts)) {
  for (const [kind, collection, body] of [
    ["profile", PROFILE, { displayName: did }],
    ["organization", ORGANIZATION, { organizationType: ["nonprofit"], visibility: "public" }],
  ]) {
    if (!account[kind]) continue;
    const row = recordRow(did, collection, "self", body, { at: tick().at });
    rows.push(row);
    if (account[kind] === "hidden") hidden.push(row);
  }
}

const db = await createDatabase();
const lua = luaPool(1);
after(async () => {
  lua.close();
  await db.close();
});
await seedRecords(db, rows);
await hideRecords(db, hidden);

async function list(name, params) {
  const [{ outcome }] = await runHandler(
    db,
    handlerSource(name),
    [{ name, params }],
    undefined,
    lua.run,
  );
  assert.ifError(outcome.error);
  return outcome.result;
}

const didOf = (view) => view.did ?? view.uri.split("/")[2];

for (const [name, key, kind, visible] of [
  [
    "listProfiles",
    "profiles",
    "profile",
    ["did:plc:both", "did:plc:hiddenorganization", "did:plc:profileonly"],
  ],
  [
    "listOrganizations",
    "actors",
    "organization",
    ["did:plc:both", "did:plc:hiddenprofile", "did:plc:organizationonly"],
  ],
]) {
  test(`${name} counts each visible ${kind} record, with or without the other sidecar, and no hidden one (135-12, 135-15)`, async () => {
    const plain = await list(name, { limit: 100 });
    assert.deepEqual(plain[key].map(didOf).toSorted(), visible);
    assert.deepEqual(await list(name, { limit: 100, includeTotal: true }), {
      ...plain,
      totalCount: 3,
    });
    const pages = await walk((params) => list(name, params), { limit: 1, includeTotal: true });
    for (const page of pages) assert.equal(page.totalCount, 3);
    assert.deepEqual(
      pages.flatMap((page) => page[key]),
      plain[key],
    );
  });
}
