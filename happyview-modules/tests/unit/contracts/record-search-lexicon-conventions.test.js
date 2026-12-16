// The search conventions written down (TECH-1062): the five record search
// Lexicons share their parameter wording, and account searches explain actors.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#154.
import assert from "node:assert/strict";
import test from "node:test";
import { queryLexicon } from "../helpers/endpoints.js";
import { SEARCHES } from "./record-search-fixtures.js";

const parameters = SEARCHES.map(({ nsid }) => [nsid, queryLexicon(nsid).defs.main.parameters]);
const ACCOUNT_SEARCHES = new Set([
  "app.certified.actor.searchProfiles",
  "app.certified.actor.searchOrganizations",
]);

test("the five searches describe sortBy, sortDirection, cursor and includeTotal alike (154-19)", () => {
  for (const name of ["sortBy", "sortDirection", "cursor"]) {
    const wordings = new Set(parameters.map(([, p]) => p.properties[name]?.description));
    assert.equal(wordings.size, 1, `${name}: ${[...wordings].join(" | ")}`);
  }
  const [[, first]] = parameters;
  for (const [nsid, p] of parameters) {
    // searchOrganizations adds one sentence about organizations without a profile.
    assert.ok(
      p.properties.includeTotal.description.startsWith(first.properties.includeTotal.description),
      nsid,
    );
    assert.equal(p.properties.includeTotal.type, "boolean", nsid);
    assert.match(
      p.properties.limit.description,
      /^Maximum [a-z ]+ per page; defaults to 25\.$/,
      nsid,
    );
    assert.match(p.properties.cursor.description, /bound to sortBy and sortDirection/, nsid);
  }
});

test("each search term is described by the shared term rules (154-19)", () => {
  for (const [nsid, p] of parameters) {
    const { description } = p.properties.search;
    assert.match(description, /^Literal, case-insensitive substring of /, nsid);
    assert.match(
      description,
      /surrounding whitespace is trimmed, blank input applies no text filter, and a multi-word term matches as one phrase\.$/i,
      nsid,
    );
  }
});

test("account searches take actors in place of authors and uris, and say why (154-19)", () => {
  for (const [nsid, p] of parameters) {
    const names = Object.keys(p.properties);
    if (ACCOUNT_SEARCHES.has(nsid)) {
      assert.ok(names.includes("actors") && !names.includes("authors"), nsid);
      assert.ok(!names.includes("uris"), nsid);
      assert.match(p.properties.actors.description, /replaces the authors and uris filters/, nsid);
    } else {
      assert.ok(names.includes("authors") && names.includes("uris"), nsid);
      assert.ok(!names.includes("actors"), nsid);
    }
  }
});
