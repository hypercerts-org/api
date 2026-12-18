import assert from "node:assert/strict";
import test from "node:test";
import { buildServiceOpenApi } from "../scripts/openapi.mjs";
import { typedCall } from "../scripts/typescript-sample.mjs";
import { createPresentationSpec } from "../web/src/presentation.mjs";

test("binary procedures keep their auth policy and use the selected server in typed calls", () => {
  const id = "app.example.repo.upload";
  const url = "https://example.test";
  const spec = buildServiceOpenApi(
    [{ id, defs: { main: { type: "procedure", input: { encoding: "*/*" } } } }],
    {
      servers: [{ url }],
      info: { title: "Test", version: "1" },
      securitySchemes: { token: { type: "http", scheme: "bearer" } },
      describe: () => ({
        security: [{ token: [] }],
        samples: [
          typedCall({
            packageName: "example",
            imports: "app",
            serverUrl: url,
            client: "service",
            id,
            before: [],
            args: "file, { headers }",
          }),
        ],
      }),
    },
  );
  const selected = createPresentationSpec(spec, "https://second.test", "Upload a file");
  const op = selected.paths[`/xrpc/${id}`].post;
  assert.equal(op.requestBody.content["*/*"].schema.format, "binary");
  assert.deepEqual(op.security, [{ token: [] }]);
  assert.match(op["x-codeSamples"][0].source, /new Client\("https:\/\/second.test"\)/);
  assert.equal(selected.info.description, "Upload a file");
  assert.equal(spec.servers[0].url, url);
});
