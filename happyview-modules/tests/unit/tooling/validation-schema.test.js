import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertValidationSchema,
  MISSING_OBJECTS_SQL,
  readValidationDatabaseUrl,
} from "../../../tooling/validation-schema.js";
import { createDatabase, migrationSources } from "../../pglite/happyview.js";

function fakeClient({ rows = [{ missing: [] }], failConnect } = {}) {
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

test("passes when the required table and functions exist and closes the connection", async () => {
  const client = fakeClient();
  await assertValidationSchema({ databaseUrl: "postgres://x", createClient: () => client });
  assert.deepEqual(client.calls, ["connect", MISSING_OBJECTS_SQL, "end"]);
});

test("refuses with the migration command when something is missing", async () => {
  for (const [rows, named] of [
    [[{ missing: ["hc_gin_keys(text[])"] }], /lacks hc_gin_keys\(text\[\]\),/],
    [[{ missing: null }], /lacks hc_validation\.invalid_records, hc_identity_account/],
    [[], /lacks hc_validation\.invalid_records, hc_identity_account/],
  ]) {
    const client = fakeClient({ rows });
    await assert.rejects(
      assertValidationSchema({ databaseUrl: "postgres://x", createClient: () => client }),
      (error) => {
        assert.match(error.message, named);
        assert.match(error.message, /nothing was installed/i);
        assert.match(error.message, /whatever that switch says/);
        assert.match(error.message, /record-validator.* migrate/);
        return true;
      },
    );
    assert.equal(client.calls.at(-1), "end");
  }
});

test("the catalog query names what each migration state lacks", async () => {
  const sources = migrationSources();
  const contributors = sources.findIndex((sql) => sql.includes("hc_activity_contributor_keys"));
  const sort = sources.findIndex((sql) => sql.includes("FUNCTION hc_record_sort_at"));
  const sortIndex = sources.findIndex((sql) =>
    sql.includes("INDEX CONCURRENTLY IF NOT EXISTS hc_record_sort"),
  );
  for (const [applied, missing] of [
    [sources, []],
    [sources.slice(0, sortIndex), ["hc_record_sort"]],
    [sources.slice(0, sort), ["hc_record_sort_at(text,text,text)", "hc_record_sort"]],
    [
      sources.slice(0, contributors),
      [
        "hc_identity_account(text)",
        "hc_activity_contributor_keys(jsonb)",
        "hc_gin_keys(text[])",
        "hc_record_sort_at(text,text,text)",
        "hc_record_sort",
      ],
    ],
    [
      [],
      [
        "hc_validation.invalid_records",
        "hc_identity_account(text)",
        "hc_activity_contributor_keys(jsonb)",
        "hc_gin_keys(text[])",
        "hc_record_sort_at(text,text,text)",
        "hc_record_sort",
      ],
    ],
  ]) {
    const db = await createDatabase(applied);
    try {
      const { rows } = await db.query(MISSING_OBJECTS_SQL);
      assert.deepEqual(rows, [{ missing }]);
    } finally {
      await db.close();
    }
  }
});

test("the catalog query flags an invalid hc_record_sort index", async () => {
  const db = await createDatabase();
  try {
    await db.exec(
      "UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'hc_record_sort'::regclass",
    );
    const { rows } = await db.query(MISSING_OBJECTS_SQL);
    assert.deepEqual(rows, [{ missing: ["hc_record_sort"] }]);
  } finally {
    await db.close();
  }
});

test("client construction and connection failures name the fix without echoing the connection string", async () => {
  const secret = "s3cret-password";
  const authFailure = Object.assign(new Error(`password authentication failed for ${secret}`), {
    code: "28P01",
  });
  const cases = [
    {
      label: "connection failure",
      createClient: () => fakeClient({ failConnect: authFailure }),
      code: / \(28P01\)/,
    },
    {
      label: "malformed URL",
      createClient: () => {
        throw new TypeError(`Invalid URL: ${secret}`);
      },
      code: /database: /,
    },
  ];
  for (const { label, createClient, code } of cases) {
    await assert.rejects(
      assertValidationSchema({ databaseUrl: `postgres://user:${secret}@db/hv`, createClient }),
      (error) => {
        assert.match(error.message, /Could not check the HappyView database/, label);
        assert.match(error.message, code, label);
        assert.match(error.message, /HYPERCERTS_VALIDATION_DATABASE_URL/, label);
        assert.doesNotMatch(error.message, new RegExp(secret), label);
        return true;
      },
    );
  }
});

test("the database URL is optional and trimmed", () => {
  assert.equal(
    readValidationDatabaseUrl({ HYPERCERTS_VALIDATION_DATABASE_URL: " postgres://x/y " }),
    "postgres://x/y",
  );
  for (const env of [{}, { HYPERCERTS_VALIDATION_DATABASE_URL: "  " }]) {
    assert.equal(readValidationDatabaseUrl(env), "");
  }
});

test("the CLI refuses before sending any request to HappyView when a configured check cannot pass", async () => {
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
