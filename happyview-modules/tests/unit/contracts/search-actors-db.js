// Shared setup for the searchActors (TECH-908) tests: profile and organization
// rows, a PGlite database with the record validator's migrations, and a runner
// for the real searchActors handler.
import assert from "node:assert/strict";
import { createDatabase, hideRecords, runHandler, seedRecords } from "../../pglite/happyview.js";
import { handlerSource } from "../helpers/endpoints.js";
import { recordRow, stamp } from "../helpers/records.js";
import { walk as walkPages } from "../helpers/walk.js";

export const PROFILE = "app.certified.actor.profile";
export const ORGANIZATION = "app.certified.actor.organization";

const source = handlerSource("searchActors");

/** An account's record indexed at `minute`, under the `self` key unless `rkey` is given. */
export const row = (did, collection, minute, value, rkey = "self") =>
  recordRow(did, collection, rkey, value, { at: stamp(minute) });

export const account = (name) => `did:plc:${name}`;

/** A database seeded with `rows`, hiding `hidden` as Lexicon-invalid. */
export async function database(rows, hidden = []) {
  const db = await createDatabase();
  await seedRecords(db, rows);
  await hideRecords(db, hidden);
  return db;
}

/** Runs searchActors once and returns `{ result }` or `{ error }`. */
export async function search(db, params) {
  const [{ outcome }] = await runHandler(db, source, [{ name: "searchActors", params }]);
  return outcome;
}

/** Runs searchActors and fails on an error. */
export async function ok(db, params) {
  const outcome = await search(db, params);
  assert.ifError(outcome.error);
  return outcome.result;
}

/** The DIDs of a page, without the did:plc: prefix where present. */
export const names = (body) => body.actors.map((actor) => actor.did.replace(/^did:plc:/, ""));

/** Every page of a walk, `limit` accounts at a time. */
export const walk = (db, params, limit = 1) =>
  walkPages((next) => ok(db, next), { ...params, limit });
