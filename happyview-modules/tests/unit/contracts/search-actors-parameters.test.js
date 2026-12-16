// searchActors parameters on PGlite: an unknown parameter, a bad sortBy or
// sortDirection, and a repeated scalar are InvalidRequest. HappyView passes a
// repeated key to Lua as an array of strings.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#155.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { account, database, ok, PROFILE, row, search } from "./search-actors-db.js";

const db = await database([row(account("person"), PROFILE, 1, { displayName: "Forest Walker" })]);
after(() => db.close());

test("searchActors rejects a bad sortDirection or sortBy (155-22)", async () => {
  for (const sortDirection of ["up", "DESC", "", "ascending"]) {
    const { error } = await search(db, { search: "forest", sortDirection });
    assert.match(error ?? "", /^InvalidRequest: sortDirection must be/, sortDirection);
  }
  for (const sortBy of ["score", "CreatedAt", ""]) {
    const { error } = await search(db, { search: "forest", sortBy });
    assert.match(error ?? "", /^InvalidRequest: sortBy must be/, sortBy);
  }
  // Both directions themselves are accepted.
  for (const sortDirection of ["asc", "desc"]) await ok(db, { search: "forest", sortDirection });
});

test("searchActors rejects a repeated scalar parameter (155-22)", async () => {
  for (const [key, values] of [
    ["search", ["forest", "walker"]],
    ["sortBy", ["createdAt", "createdAt"]],
    ["sortDirection", ["desc", "asc"]],
    ["limit", ["1", "2"]],
    ["includeTotal", ["true", "true"]],
    ["hasOrganizationRecord", ["true", "false"]],
    ["excludeUnlisted", ["true", "true"]],
    ["cursor", ["00", "00"]],
  ]) {
    const { error } = await search(db, { search: "forest", [key]: values });
    assert.match(error ?? "", new RegExp(`^InvalidRequest: ${key} must occur once`), key);
  }
});

test("searchActors rejects unknown parameters, including record-search filters (155-22)", async () => {
  for (const key of ["uris", "authors", "q", "term", "handle"]) {
    const { error } = await search(db, { search: "forest", [key]: "x" });
    assert.match(error ?? "", /^InvalidRequest: unknown query parameter/, key);
  }
});
