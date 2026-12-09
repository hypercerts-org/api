import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encode } from "@atcute/cbor";
import * as CID from "@atcute/cid";
import { activityFixtureRows } from "../../fixtures/activities.js";
import {
  actorFollowOrganizationRecords,
  actorFollowProfileRecords,
  actorFollowRecords,
} from "../../fixtures/actor-follows.js";
import { locationRecords, organizationRecords, profileRecords } from "../../fixtures/records.js";

const httpFixtureRoot = fileURLToPath(new URL("../../http/fixtures/", import.meta.url));
const sharedSeedRows = [
  ...locationRecords,
  ...profileRecords,
  ...organizationRecords,
  ...actorFollowRecords,
  ...actorFollowProfileRecords,
  ...actorFollowOrganizationRecords,
  ...activityFixtureRows,
];

function compareEntryNames(left, right) {
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
}

async function findFixtureModules(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort(compareEntryNames);
  const groups = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return findFixtureModules(entryPath);
      return entry.isFile() && entry.name.endsWith(".fixture.js") ? [entryPath] : [];
    }),
  );
  return groups.flat();
}

test("shared and recursively discovered HTTP seed rows have consistent URIs, unique identities, and matching CBOR CIDs", async () => {
  const fixtureModules = await findFixtureModules(httpFixtureRoot);
  assert.ok(fixtureModules.length > 0, "expected recursively discovered HTTP fixture modules");

  const records = sharedSeedRows.map((row) => ({ source: "shared fixtures", row }));
  for (const file of fixtureModules) {
    const fixture = await import(pathToFileURL(file).href);
    assert.ok(
      Array.isArray(fixture.seedRows) && fixture.seedRows.length > 0,
      `${file} must export nonempty seedRows`,
    );
    records.push(...fixture.seedRows.map((row) => ({ source: file, row })));
  }

  const uris = new Map();
  const identities = new Map();
  const identityTuples = new Set();
  for (const { source, row } of records) {
    const identity = `${row.did}/${row.collection}/${row.rkey}`;
    const identityTuple = JSON.stringify([row.did, row.collection, row.rkey]);
    assert.equal(row.uri, `at://${identity}`, `${source} has an inconsistent URI for ${identity}`);
    assert.equal(
      uris.has(row.uri),
      false,
      `${row.uri} is seeded by both ${uris.get(row.uri)} and ${source}`,
    );
    assert.equal(
      identities.has(identity),
      false,
      `${identity} is seeded by both ${identities.get(identity)} and ${source}`,
    );
    assert.equal(
      identityTuples.has(identityTuple),
      false,
      `Duplicate fixture identity: ${identityTuple}`,
    );
    uris.set(row.uri, source);
    identities.set(identity, source);
    identityTuples.add(identityTuple);
    assert.equal(
      CID.toString(await CID.create(0x71, encode(row.record))),
      row.cid,
      `${source} has a non-CBOR-derived CID for ${row.uri}`,
    );
  }
});

test("fixture invalidRecords name seeded records of the same collection and cover both a hiding and a stale cid", async () => {
  const fixtureModules = await findFixtureModules(httpFixtureRoot);
  const modules = await Promise.all(fixtureModules.map((file) => import(pathToFileURL(file).href)));
  const seeded = new Map(modules.flatMap(({ seedRows }) => seedRows.map((row) => [row.uri, row])));
  const invalid = modules.flatMap(({ invalidRecords = [] }) => invalidRecords);
  assert.ok(invalid.length > 0, "expected an HTTP fixture that lists invalid records");
  for (const { uri, cid, collection } of invalid) {
    const row = seeded.get(uri);
    assert.ok(row, `${uri} is listed as invalid but not seeded`);
    assert.equal(collection, row.collection, `${uri} collection`);
    assert.equal(typeof cid, "string");
  }
  assert.ok(
    invalid.some(({ uri, cid }) => seeded.get(uri).cid === cid),
    "at least one failure row must match the record's cid and hide it",
  );
  assert.ok(
    invalid.some(({ uri, cid }) => seeded.get(uri).cid !== cid),
    "at least one failure row must carry another cid and leave the record visible",
  );
});
