// searchActors documented gaps and unsearched text on PGlite: no accent
// folding, no Turkish dotless i, a plus sign is a literal character, and DIDs
// are not searched. Pinning the gaps catches an unannounced behaviour change.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { database, names, ok, PROFILE, row } from "./search-actors-db.js";

const did = (name) => `did:web:${name}.example`;
const db = await database([
  row(did("atolye"), PROFILE, 1, { displayName: "Atölye Kadın" }),
  row(did("plus"), PROFILE, 2, { displayName: "A+B Studio" }),
  row(did("space"), PROFILE, 3, { displayName: "A B Studio" }),
  row(did("forest"), PROFILE, 4, { displayName: "Zed" }),
]);
after(() => db.close());

const found = async (search) =>
  names(await ok(db, { search, sortDirection: "asc" })).map((name) =>
    name.slice("did:web:".length, -".example".length),
  );

test("searchActors does not fold accents or the Turkish dotless i (155-7)", async () => {
  assert.deepEqual(await found("atolye"), []);
  assert.deepEqual(await found("KADIN"), []);
  // The exact spelling still matches.
  assert.deepEqual(await found("Atölye"), ["atolye"]);
  assert.deepEqual(await found("kadın"), ["atolye"]);
});

test("searchActors treats a plus sign in the term as a literal plus (155-7)", async () => {
  assert.deepEqual(await found("a+b"), ["plus"]);
  assert.deepEqual(await found("a b"), ["space"]);
});

test("searchActors does not match text in an account's DID (155-5)", async () => {
  assert.deepEqual(await found("forest"), []);
  assert.deepEqual(await found("did:web"), []);
  assert.deepEqual(await found("zed"), ["forest"]);
});
