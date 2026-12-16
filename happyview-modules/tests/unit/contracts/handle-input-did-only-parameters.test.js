// Only the single-account getters take a handle (TECH-1063). Every other
// account parameter, scalar or array, takes DIDs: a handle there is an
// InvalidRequest and never reaches the resolver.
// Row IDs refer to the acceptance matrix in the description of hypercerts-org/api#156.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { handlerSource, queryLexicon } from "../helpers/endpoints.js";
import { runCases } from "../list-cases/harness.js";
import { miniDoc, RESOLVER, stubbedError, withResolverStub } from "./handle-input-resolver-stub.js";

const queries = readdirSync(new URL("../../../lexicons/", import.meta.url))
  .filter((file) => file.endsWith(".json"))
  .map((file) => queryLexicon(file.slice(0, -".json".length)))
  .filter((lexicon) => lexicon.defs?.main?.type === "query");

const SINGLE_ACCOUNT_GETTERS = [
  "app.certified.actor.getActor",
  "app.certified.actor.getOrganization",
  "app.certified.actor.getProfile",
];
const DID = "did:plc:forestcommonsaaaaaaaaaaa";
const HANDLE = "forest.example";
const RECORD = `at://${DID}/app.certified.actor.profile/self`;

const formatOf = (schema) => (schema.type === "array" ? schema.items?.format : schema.format);

// Every query parameter that names accounts: `[{ id, name, schema, parameters }]`.
const accountParameters = queries.flatMap((lexicon) => {
  const parameters = lexicon.defs.main.parameters ?? {};
  return Object.entries(parameters.properties ?? {})
    .filter(([, schema]) => ["did", "at-identifier"].includes(formatOf(schema)))
    .map(([name, schema]) => ({ id: lexicon.id, name, schema, parameters }));
});

// A valid value for a required parameter, by format.
function sample(schema) {
  const value = { did: DID, "at-uri": RECORD }[formatOf(schema)] ?? "forest";
  return schema.type === "array" ? [value] : value;
}

test("only getActor, getProfile and getOrganization take a handle; every other account parameter is a DID (156-17)", () => {
  const handles = accountParameters
    .filter(({ schema }) => formatOf(schema) === "at-identifier")
    .map(({ id, name }) => `${id} ${name}`);
  assert.deepEqual(
    handles.toSorted(),
    SINGLE_ACCOUNT_GETTERS.map((id) => `${id} actor`),
  );
  // The parameters CONTRIBUTING.md names are among the DID-only ones.
  const didOnly = new Set(
    accountParameters
      .filter(({ schema }) => formatOf(schema) === "did")
      .map(({ id, name }) => `${id.split(".").at(-1)} ${name}`),
  );
  for (const named of [
    "getActorLikes actor",
    "getActorReposts actor",
    "listActorFollowers actor",
    "listActorFollowing actor",
    "listEntityFollowing actor",
    "getFollow actor",
    "getFollows actor",
    "getEntityFollow actor",
    "getEntityFollows actor",
    "getActorReactions actor",
    "getActors actors",
    "listActivities authors",
    "listActivities contributors",
    "listActivities involvedActors",
    "listEvaluations evaluators",
    "getFollows subjects",
  ]) {
    assert.ok(didOnly.has(named), `${named} should take DIDs only`);
  }
});

test("a handle in any DID-only account parameter is an InvalidRequest with no resolver call (156-17)", () => {
  const didOnly = accountParameters.filter(({ schema }) => formatOf(schema) === "did");
  assert.ok(didOnly.length > 30, "expected every DID-only account parameter");
  for (const { id, name, schema, parameters } of didOnly) {
    const base = Object.fromEntries(
      (parameters.required ?? []).map((key) => [key, sample(parameters.properties[key])]),
    );
    const account = (value) => ({ ...base, [name]: schema.type === "array" ? [value] : value });
    const source = withResolverStub(handlerSource(id), [miniDoc(DID, HANDLE)]);
    const [withDid, withHandle] = runCases(
      source,
      [
        { name: `${id} ${name} DID`, params: account(DID) },
        { name: `${id} ${name} handle`, params: account(HANDLE) },
      ],
      { HYPERCERTS_HANDLE_RESOLVER_URL: RESOLVER },
    );
    // The same request with a DID passes validation, so the handle is what fails.
    assert.doesNotMatch(withDid.outcome.error ?? "", /^InvalidRequest: /, `${id} ${name} DID`);
    const rejected = stubbedError(withHandle.outcome.error);
    assert.ok(rejected, `${id} ${name}: expected a rejection, got a result`);
    assert.match(rejected.message, /^InvalidRequest: /, `${id} ${name}`);
    assert.equal(rejected.resolverRequests, 0, `${id} ${name} called the resolver`);
  }
});
