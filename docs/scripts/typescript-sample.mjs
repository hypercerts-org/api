// Illustrative inputs, not records tied to a particular deployment.
const actor = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const subject = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const recordUri = (collection) => `at://${subject}/${collection}/3k2abc`;
const activity = recordUri("org.hypercerts.claim.activity");
const collection = recordUri("org.hypercerts.collection");

function exampleValue({ name, schema, example }, record) {
  if (example !== undefined) return example;
  if (name === "limit") return Math.min(5, schema.maximum ?? 5);
  if (schema.default !== undefined) return schema.default;
  if (name === "search") return "restoration";
  if (name === "uri" && record) return recordUri(record);
  if (name === "collection" || name === "entity") return collection;
  if (name === "entities") return [collection];
  if (name === "actor") return actor;
  if (name === "actors") return [actor, subject];
  if (name === "subject") return schema.format === "did" ? subject : activity;
  if (name === "subjects") {
    if (schema.items.format === "did") return [subject];
    if (schema.items.format === "uri") return [subject, collection];
    return [activity];
  }
  throw new Error(`Missing TypeScript example for required parameter ${name}`);
}

export function typescriptSample({ id, parameters, serverUrl, output, view, record }) {
  const namespace = id.split(".")[0];
  const viewNamespace = view?.lexiconId.split(".")[0];
  const imports =
    viewNamespace && viewNamespace !== namespace
      ? `${namespace}, type ${viewNamespace}`
      : namespace;
  // $Params describes the resolved parameters, including Lexicon defaults.
  const fields = parameters
    .filter(
      (p) =>
        p.required ||
        p.example !== undefined ||
        p.schema.default !== undefined ||
        p.name === "limit",
    )
    .map((p) => {
      const value = exampleValue(p, record);
      const literal =
        Array.isArray(value) && value.length > 1
          ? JSON.stringify(value, null, 2).replaceAll("\n", "\n  ")
          : JSON.stringify(value);
      return `  ${p.name}: ${literal},`;
    });
  const results = [...(output?.required ?? [])];
  if (output?.properties?.cursor) results.push("cursor");
  const binding = results.length ? `{ ${results.join(", ")} }` : "result";
  const lines = [`const params: ${id}.$Params = {`, ...fields, "};", ""];
  const after = [];
  if (view) {
    const type = view.definitionName[0].toUpperCase() + view.definitionName.slice(1);
    after.push("", `type ${type} = ${view.lexiconId}.${type};`);
  }
  return typedCall({
    packageName: "@hypercerts-org/api",
    imports,
    serverUrl,
    client: "api",
    id,
    before: lines,
    args: "params",
    binding,
    output: `${id}.Output`,
    after,
  });
}

export function typedCall({
  packageName,
  imports,
  serverUrl,
  serverVariable,
  client,
  id,
  before,
  args,
  binding = "result",
  output = `${id}.$OutputBody`,
  after = [],
}) {
  const lines = [
    'import { Client } from "@atproto/lex";',
    `import { ${imports} } from "${packageName}";`,
    "",
    ...(serverVariable ? [`const ${serverVariable} = ${JSON.stringify(serverUrl)};`] : []),
    `const ${client} = new Client(${serverVariable ?? JSON.stringify(serverUrl)});`,
    ...before,
    `const ${binding}: ${output} =`,
    `  await ${client}.call(${id}, ${args});`,
    ...after,
  ];
  return { lang: "typescript", label: "TypeScript", source: lines.join("\n") };
}
