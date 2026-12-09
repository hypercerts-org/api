import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertValidationSchema,
  resolveValidationDatabaseUrl,
} from "../../../tooling/validation-schema.js";

function fakeClient({ rows = [{ present: true }], failConnect } = {}) {
  const calls = [];
  return {
    calls,
    connect: async () => {
      calls.push("connect");
      if (failConnect) throw failConnect;
    },
    query: async (sql) => {
      calls.push(sql);
      return { rows };
    },
    end: async () => {
      calls.push("end");
    },
  };
}

test("passes when hc_validation.invalid_records exists and closes the connection", async () => {
  const client = fakeClient();
  await assertValidationSchema({ databaseUrl: "postgres://x", createClient: () => client });
  assert.deepEqual(client.calls, [
    "connect",
    "SELECT to_regclass('hc_validation.invalid_records') IS NOT NULL AS present",
    "end",
  ]);
});

test("refuses with the migration command when the table is missing", async () => {
  for (const rows of [[{ present: false }], []]) {
    const client = fakeClient({ rows });
    await assert.rejects(
      assertValidationSchema({ databaseUrl: "postgres://x", createClient: () => client }),
      (error) => {
        assert.match(error.message, /hc_validation\.invalid_records does not exist/);
        assert.match(error.message, /nothing was installed/i);
        assert.match(error.message, /record-validator.* migrate/);
        return true;
      },
    );
    assert.equal(client.calls.at(-1), "end");
  }
});

test("a connection failure is reported without echoing the connection string", async () => {
  const secret = "s3cret-password";
  const failure = Object.assign(new Error(`password authentication failed for ${secret}`), {
    code: "28P01",
  });
  const client = fakeClient({ failConnect: failure });
  await assert.rejects(
    assertValidationSchema({
      databaseUrl: `postgres://user:${secret}@db/hv`,
      createClient: () => client,
    }),
    (error) => {
      assert.match(error.message, /Could not check the HappyView database \(28P01\)/);
      assert.match(error.message, /HYPERCERTS_VALIDATION_DATABASE_URL/);
      assert.doesNotMatch(error.message, new RegExp(secret));
      return true;
    },
  );
  assert.equal(client.calls.at(-1), "end");
});

test("a malformed URL that makes client construction throw gets the same actionable message", async () => {
  await assert.rejects(
    assertValidationSchema({
      databaseUrl: "not a url with s3cret",
      createClient: () => {
        throw new TypeError("Invalid URL: not a url with s3cret");
      },
    }),
    (error) => {
      assert.match(error.message, /Could not check the HappyView database/);
      assert.match(error.message, /HYPERCERTS_VALIDATION_DATABASE_URL/);
      assert.doesNotMatch(error.message, /s3cret/);
      return true;
    },
  );
});

test("the database URL is required, trimmed, and the error names the skip flag", () => {
  assert.equal(
    resolveValidationDatabaseUrl({ HYPERCERTS_VALIDATION_DATABASE_URL: " postgres://x/y " }),
    "postgres://x/y",
  );
  for (const env of [{}, { HYPERCERTS_VALIDATION_DATABASE_URL: "  " }]) {
    assert.throws(
      () => resolveValidationDatabaseUrl(env),
      /HYPERCERTS_VALIDATION_DATABASE_URL is required.*--skip-validation-schema-check/s,
    );
  }
});

test("the CLI refuses before sending any request to HappyView when the check cannot pass", async () => {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const script = fileURLToPath(new URL("../../../tooling/installer.js", import.meta.url));
  const run = (extraEnv) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script], {
        env: {
          PATH: process.env.PATH ?? "",
          HAPPYVIEW_BASE_URL: `http://127.0.0.1:${server.address().port}`,
          HAPPYVIEW_ADMIN_TOKEN: "hv_cli-test-token",
          ...extraEnv,
        },
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("close", (status) => resolve({ status, stderr }));
    });
  try {
    const unset = await run({});
    assert.equal(unset.status, 1);
    assert.match(unset.stderr, /HYPERCERTS_VALIDATION_DATABASE_URL is required/);

    // Port 1 on loopback refuses connections at once.
    const unreachable = await run({
      HYPERCERTS_VALIDATION_DATABASE_URL: "postgres://nobody:secret@127.0.0.1:1/hv",
    });
    assert.equal(unreachable.status, 1);
    assert.match(unreachable.stderr, /Could not check the HappyView database/);
    assert.doesNotMatch(unreachable.stderr, /secret/);

    assert.equal(requests, 0, "nothing may reach HappyView before the check passes");
  } finally {
    server.close();
  }
});
