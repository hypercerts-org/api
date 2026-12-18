import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as presentationModule from "../web/src/presentation.mjs";

const { createPresentationSpec, normalizeBaseUrl } = presentationModule;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = JSON.parse(await readFile(path.join(root, "openapi.json"), "utf8"));

test("entity following exposes repeatable collection types and an optional relationship count", () => {
  const spec = createPresentationSpec(source);
  const id = "app.certified.graph.listEntityFollowing";
  const { parameters } = spec.paths[`/xrpc/${id}`].get;
  const types = parameters.find(({ name }) => name === "collectionTypes");
  assert.equal(types.explode, true);
  assert.equal(types.schema.maxItems, 100);
  assert.equal(types.schema.items.maxLength, 64);
  assert.equal(parameters.find(({ name }) => name === "includeTotal").schema.default, false);
  const output = spec.components.schemas[`${id}.output`];
  assert.equal(output.properties.totalCount.minimum, 0);
  assert.deepEqual(output.required, ["entities"]);
});

test("presentation preserves endpoint contracts and explains unresolved schema references", () => {
  const original = structuredClone(source);
  const presentation = createPresentationSpec(source);
  const endpointPath = "/xrpc/org.hypercerts.claim.listActivities";

  assert.deepEqual(source, original, "the authoritative generated artifact is not mutated");
  assert.deepEqual(
    presentation.paths[endpointPath].get.parameters,
    source.paths[endpointPath].get.parameters,
    "descriptions, requirements, array serialization, and constraints remain available",
  );
  for (const id of [
    "app.certified.actor.listProfiles",
    "app.certified.actor.listOrganizations",
    "app.certified.badge.listBadgeAwards",
    "app.certified.badge.listBadgeDefinitions",
    "app.certified.badge.listBadgeResponses",
    "app.certified.location.listLocations",
    "org.hypercerts.context.listAttachments",
    "org.hypercerts.context.listEvaluations",
    "org.hypercerts.context.listMeasurements",
    "org.hypercerts.context.listAcknowledgements",
    "org.hypercerts.entity.listFeatures",
    "org.hypercerts.claim.listContributions",
    "org.hypercerts.claim.listContributorInformation",
    "org.hypercerts.claim.listRights",
    "app.certified.link.listEvmLinks",
    "org.hypercerts.vocab.listVocabTags",
    "org.hypercerts.workscope.listWorkscopeTags",
    "org.hypercerts.claim.listActivities",
    "org.hypercerts.collection.listCollections",
    "org.hypercerts.funding.listReceipts",
    "app.certified.actor.searchProfiles",
    "app.certified.actor.searchOrganizations",
    "app.certified.actor.searchActors",
    "app.certified.badge.searchBadgeDefinitions",
    "org.hypercerts.claim.searchActivities",
    "org.hypercerts.collection.searchCollections",
  ]) {
    const operation = presentation.paths[`/xrpc/${id}`].get;
    if (!id.startsWith("app.certified.actor.")) {
      const uris = operation.parameters.find((parameter) => parameter.name === "uris");
      assert.equal(uris.required, false);
      assert.equal(uris.style, "form");
      assert.equal(uris.explode, true);
      assert.deepEqual(uris.schema, {
        type: "array",
        maxItems: 100,
        items: { type: "string", format: "at-uri" },
      });
    }
    const includeTotal = operation.parameters.find(
      (parameter) => parameter.name === "includeTotal",
    );
    const output = presentation.components.schemas[`${id}.output`];
    assert.deepEqual(includeTotal.schema, { type: "boolean", default: false });
    assert.equal(includeTotal.required, false);
    assert.equal(output.properties.totalCount.type, "integer");
    assert.equal(output.properties.totalCount.minimum, 0);
    assert.equal(output.required.includes("totalCount"), false);
  }
  assert.match(presentation.info.description, /Explore public Hypercerts XRPC queries/i);
  assert.doesNotMatch(
    presentation.info.description,
    /response schemas may be partial|CORS|browser/i,
  );
  assert.deepEqual(presentation.servers, [
    { url: "https://api.test.hypercerts.dev", description: "Selected server" },
  ]);
  assert.equal(Object.hasOwn(presentation, "x-hypercerts-source"), false);
  assert.equal(Object.hasOwn(presentation, "x-hypercerts-unresolved-references"), false);
  assert.equal(Object.hasOwn(presentation.paths[endpointPath].get, "x-hypercerts-coverage"), false);
  assert.equal(Object.hasOwn(presentation.paths[endpointPath].get, "x-hypercerts-source"), false);
  assert.doesNotMatch(
    JSON.stringify(presentation),
    /x-hypercerts-|x-lexicon-ref|branch-only|unmanifested-unsupported/,
  );
  assert.equal(
    presentation.components.schemas[
      "org.hypercerts.collection.listCollectionItems.collectionSummaryView"
    ].properties.title["x-lexicon-maxGraphemes"],
    80,
    "the Lexicon grapheme constraint remains in the presentation schema",
  );

  assert.deepEqual(
    source["x-hypercerts-unresolved-references"],
    [],
    "committed snapshots resolve every schema reference",
  );

  const incomplete = structuredClone(source);
  incomplete.components.schemas["demo.external.record"] = {
    description:
      "Schema reference demo.external.record is outside the committed local Lexicon snapshot.",
    "x-lexicon-ref": "demo.external.record",
  };
  const incompletePresentation = createPresentationSpec(incomplete);
  assert.deepEqual(incompletePresentation.components.schemas["demo.external.record"], {
    description:
      "Schema reference demo.external.record is outside the committed local Lexicon snapshot.",
  });
});

test("TypeScript samples follow the selected server without changing the download", () => {
  const custom = normalizeBaseUrl("https://example.test/api/$&/");
  const presentation = createPresentationSpec(source, custom);
  for (const [path, { get }] of Object.entries(source.paths)) {
    const sample = presentation.paths[path].get["x-codeSamples"].find(
      (s) => s.lang === "typescript",
    );
    assert.ok(sample.source.includes(`new Client("${custom}")`), path);
    assert.ok(sample.source.includes(`api.call(${get["x-lexicon-id"]},`), path);
    assert.ok(get["x-codeSamples"][0].source.includes(source.servers[0].url), path);
  }
});

test("build-time HappyView server config keeps an ordered default and rejects invalid settings", () => {
  const parse = presentationModule.parseHappyviewServers;
  assert.deepEqual(parse(undefined), [
    { label: "API test", url: "https://api.test.hypercerts.dev" },
  ]);
  assert.deepEqual(parse('[{"label":"Test","url":"https://test.api.hypercerts.dev/"}]'), [
    { label: "Test", url: "https://api.test.hypercerts.dev" },
  ]);
  assert.deepEqual(
    parse(
      JSON.stringify([
        { label: "Staging", url: "https://staging.example.test/api/" },
        { label: "Production", url: "https://api.example.test" },
      ]),
    ),
    [
      { label: "Staging", url: "https://staging.example.test/api" },
      { label: "Production", url: "https://api.example.test" },
    ],
  );

  for (const invalid of [
    "",
    "not json",
    "[]",
    '[{"url":"https://api.example.test"}]',
    '[{"label":"Test","url":"https://user:secret@api.example.test"}]',
    '[{"label":"Test","url":"https://api.example.test?token=secret"}]',
    '[{"label":"One","url":"https://api.example.test"},{"label":"Two","url":"https://api.example.test/"}]',
  ]) {
    assert.throws(() => parse(invalid), /VITE_HAPPYVIEW_SERVERS/, invalid);
  }
});

test("base URL validation accepts default and loopback URLs but rejects unsafe custom URLs", () => {
  assert.equal(normalizeBaseUrl("https://api.example.test/v1/"), "https://api.example.test/v1");
  assert.equal(normalizeBaseUrl("https://api.example.test/v1////"), "https://api.example.test/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");

  for (const invalid of [
    "ftp://api.example.test",
    "https://user:secret@api.example.test",
    "https://api.example.test?token=value",
    "https://api.example.test/#fragment",
    "not a URL",
  ]) {
    assert.throws(() => normalizeBaseUrl(invalid), TypeError, invalid);
  }
});
