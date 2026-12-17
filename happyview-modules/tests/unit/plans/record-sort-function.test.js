// The sort timestamp function of TECH-1055: hc_record_sort_at (record
// validator migration 012), which the hc_record_sort index (migration 013) is
// built on.
//   - It returns exactly the value the lists sorted by before (the inline
//     expression below, and the three per-list expressions it replaces), for
//     edge cases and generated records.
//   - It never raises, so no write fails on it (W1).
//   - Its value does not depend on the session's TimeZone or DateStyle, which
//     is what makes IMMUTABLE, and so the index, safe.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDatabase } from "../../pglite/happyview.js";

// The sort key every list computed inline before migration 012 (createdAtSort.lua
// on main), over columns c (createdAt text), i (indexed_at) and r (created_at).
const PATTERN =
  "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$";
const OLD_SORT = `CASE WHEN jsonb_typeof(doc->'createdAt') = 'string' AND doc->>'createdAt' ~ '${PATTERN}'
  AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamptz')
  THEN (doc->>'createdAt')::timestamptz ELSE COALESCE(i::timestamptz, r::timestamptz) END`;
const NEW_SORT = "hc_record_sort_at(doc::text, i, r)";

// The three lists that had their own sort expression on main, before they
// moved to the shared one (TECH-1055), over the same columns.
const ZONED = PATTERN;
const ENDPOINT_SORTS = {
  // acknowledgementList.lua: NULL instead of ELSE, then COALESCE. Same value.
  listAcknowledgements: `COALESCE(CASE WHEN jsonb_typeof(doc->'createdAt') = 'string' AND doc->>'createdAt' ~ '${ZONED}'
    AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamptz')
    THEN (doc->>'createdAt')::timestamptz ELSE NULL END, i::timestamptz, r::timestamptz)`,
  // listContributions.lua: 'epoch' when both fallbacks are null. HappyView's
  // created_at is NOT NULL, so that branch never applies to a stored row.
  listContributions: `CASE WHEN jsonb_typeof(doc->'createdAt') = 'string' AND doc->>'createdAt' ~ '${ZONED}'
    AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamptz')
    THEN (doc->>'createdAt')::timestamptz ELSE COALESCE(i::timestamptz, r::timestamptz, 'epoch'::timestamptz) END`,
  // workscopeTagList.lua: a looser pattern that also takes hour 24, minute or
  // second 60 and offsets up to 99:99, and fallbacks guarded by pg_input_is_valid.
  listWorkscopeTags: `COALESCE(CASE WHEN doc->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamp with time zone')
    THEN (doc->>'createdAt')::timestamptz END,
    CASE WHEN pg_input_is_valid(i, 'timestamp with time zone') THEN i::timestamptz END,
    CASE WHEN pg_input_is_valid(r, 'timestamp with time zone') THEN r::timestamptz END)`,
};

const ROW = "2026-03-04T05:06:07.123456+00:00";
const CREATED = "2026-01-02T03:04:05Z";

// [name, record JSON, indexed_at, created_at]
const EDGE_CASES = [
  ["Z", { createdAt: "2025-06-01T12:00:00Z" }, ROW, CREATED],
  ["positive offset", { createdAt: "2025-06-01T12:00:00+05:30" }, ROW, CREATED],
  ["negative offset", { createdAt: "2025-06-01T12:00:00-08:00" }, ROW, CREATED],
  ["fraction", { createdAt: "2025-06-01T12:00:00.123456789Z" }, ROW, CREATED],
  ["offset +23:59", { createdAt: "2025-06-01T12:00:00+23:59" }, ROW, CREATED],
  ["-00:00 is unknown offset", { createdAt: "2025-06-01T12:00:00-00:00" }, ROW, CREATED],
  ["no zone", { createdAt: "2025-06-01T12:00:00" }, ROW, CREATED],
  ["lower-case z", { createdAt: "2025-06-01T12:00:00z" }, ROW, CREATED],
  ["impossible date", { createdAt: "2025-02-30T12:00:00Z" }, ROW, CREATED],
  ["hour 24", { createdAt: "2025-01-01T24:00:00Z" }, ROW, CREATED],
  ["second 60", { createdAt: "2025-01-01T00:00:60Z" }, ROW, CREATED],
  ["space separator", { createdAt: "2025-06-01 12:00:00Z" }, ROW, CREATED],
  ["number", { createdAt: 1_717_243_200 }, ROW, CREATED],
  ["object", { createdAt: { at: "2025-06-01T12:00:00Z" } }, ROW, CREATED],
  ["missing", {}, ROW, CREATED],
  ["record is an array", [], ROW, CREATED],
  ["null indexed_at", { createdAt: "bad" }, null, CREATED],
  ["indexed_at as PostgreSQL text", { createdAt: "bad" }, "2026-03-18 10:00:00.123+00", CREATED],
  ["indexed_at with Z", { createdAt: "bad" }, "2026-03-18T10:00:00Z", CREATED],
  ["date-only fallbacks", { createdAt: "bad" }, "2026-01-01", "2026-01-02"],
  ["fallback without seconds", { createdAt: "bad" }, "2026-03-18T10:00Z", CREATED],
  ["fallback without a zone", { createdAt: "bad" }, "2026-03-18T10:00:00", CREATED],
  ["year 1", { createdAt: "0001-01-01T00:00:00Z" }, ROW, CREATED],
  ["year 9999", { createdAt: "9999-12-31T23:59:59.999999Z" }, ROW, CREATED],
];

// Deterministic generated records: valid and invalid createdAt values in many
// zones, around DST changes and leap days, with and without fallbacks.
function generatedCases(count) {
  let seed = 1055;
  const next = (n) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  const zones = [
    "Z",
    "+00:00",
    "+01:00",
    "-05:00",
    "+05:45",
    "+14:00",
    "-12:00",
    "-00:00",
    "",
    "+24:00",
  ];
  return Array.from({ length: count }, (_, index) => {
    const year = 1970 + next(80);
    const created = `${year}-${pad(1 + next(12))}-${pad(1 + next(31))}T${pad(next(25))}:${pad(next(61))}:${pad(next(61))}${next(2) ? `.${pad(next(1000), 3)}` : ""}${zones[next(zones.length)]}`;
    const record = next(10) === 0 ? {} : { createdAt: created };
    return [`generated ${index}`, record, next(8) === 0 ? null : ROW, CREATED];
  });
}

const db = await createDatabase();
after(() => db.close());

async function sortValues(cases, expression) {
  const values = cases.flatMap(([, record, indexed, created]) => [
    JSON.stringify(record),
    indexed,
    created,
  ]);
  const rows = cases
    .map(
      (_, index) => `($${index * 3 + 1}::jsonb, $${index * 3 + 2}::text, $${index * 3 + 3}::text)`,
    )
    .join(", ");
  const { rows: result } = await db.query(
    `SELECT (${expression})::text AS sort_at FROM (VALUES ${rows}) AS t(doc, i, r)`,
    values,
  );
  return result.map(({ sort_at }) => sort_at);
}

test("hc_record_sort_at returns the old sort key for every edge case and 1,000 generated records (B3)", async () => {
  const cases = [...EDGE_CASES, ...generatedCases(1000)];
  await db.exec("SET TimeZone = 'UTC'");
  const before = await sortValues(cases, OLD_SORT);
  const now = await sortValues(cases, NEW_SORT);
  for (const [index, [name]] of cases.entries()) assert.equal(now[index], before[index], name);
  // The generated set exercises the fallback branch as well as createdAt.
  const fallbacks = cases.filter(([, record]) => !record.createdAt).length;
  assert.ok(fallbacks > 50, `${fallbacks} fallbacks`);
});

// A createdAt only workscopeTagList.lua's looser pattern took: a time of day
// with hour 24 or minute or second 60, which PostgreSQL rolls over (T24:00 is
// the next midnight). The shared function falls back for these instead.
const ROLLOVER = /T(24:\d\d:\d\d|\d\d:60:\d\d|\d\d:\d\d:60)/;

test("hc_record_sort_at matches the three replaced per-list sort keys, except workscope tags' rolled-over times (B3)", async () => {
  const cases = [...EDGE_CASES, ...generatedCases(1000)];
  await db.exec("SET TimeZone = 'UTC'");
  const now = await sortValues(cases, NEW_SORT);
  for (const [list, expression] of Object.entries(ENDPOINT_SORTS)) {
    const before = await sortValues(cases, expression);
    const differing = cases.filter((_, index) => now[index] !== before[index]);
    if (list !== "listWorkscopeTags") {
      assert.deepEqual(
        differing.map(([name]) => name),
        [],
        list,
      );
      continue;
    }
    // Every difference is a rolled-over time, and the old value was a real
    // timestamp, which the new key replaces with the row's fallback.
    assert.ok(differing.length > 0, "the generated set includes rolled-over times");
    for (const [name, record] of differing) {
      assert.match(String(record.createdAt), ROLLOVER, `${name}: ${record.createdAt}`);
    }
  }
});

test("hc_record_sort_at and the guarded inline fallback match workscope tags on malformed indexed_at (B3)", async () => {
  const guardedInline = `CASE WHEN jsonb_typeof(doc->'createdAt') = 'string' AND doc->>'createdAt' ~ '${PATTERN}'
    AND doc->>'createdAt' !~ '-00:00$' AND pg_input_is_valid(doc->>'createdAt', 'timestamptz')
    THEN (doc->>'createdAt')::timestamptz
    ELSE COALESCE(
      CASE WHEN pg_input_is_valid(i, 'timestamptz') THEN i::timestamptz END,
      CASE WHEN pg_input_is_valid(r, 'timestamptz') THEN r::timestamptz END
    ) END`;
  const cases = [
    ["malformed indexed_at falls back to created_at", { createdAt: "bad" }, "not-a-date", CREATED],
    ["empty indexed_at falls back to created_at", { createdAt: "bad" }, "", CREATED],
    ["both fallbacks malformed returns null", { createdAt: "bad" }, "not-a-date", "also-bad"],
  ];
  await db.exec("SET TimeZone = 'UTC'");
  const oldWorkscope = await sortValues(cases, ENDPOINT_SORTS.listWorkscopeTags);
  const fnValues = await sortValues(cases, NEW_SORT);
  const inlineValues = await sortValues(cases, guardedInline);
  assert.deepEqual(fnValues, oldWorkscope);
  assert.deepEqual(inlineValues, oldWorkscope);
});

test("hc_record_sort_at never raises, so no write fails on it: records that are not jsonb sort by their fallback (W1)", async () => {
  const texts = [
    '{"createdAt":"2025-06-01T12:00:00Z","name":"a\\u0000b"}',
    '{"createdAt":"2025-06-01T12:00:00Z"',
    "not json",
    "",
  ];
  for (const text of texts) {
    const { rows } = await db.query("SELECT hc_record_sort_at($1, $2, $3)::text AS sort_at", [
      text,
      "2026-03-18T10:00:00Z",
      CREATED,
    ]);
    assert.equal(rows[0].sort_at, "2026-03-18 10:00:00+00", text);
  }
});

test("hc_record_sort_at does not depend on TimeZone or DateStyle (B4)", async () => {
  const cases = [...EDGE_CASES, ...generatedCases(1000)];
  const epoch = `extract(epoch FROM ${NEW_SORT})`;
  const results = [];
  for (const zone of ["UTC", "America/New_York", "Asia/Kolkata"]) {
    for (const style of ["ISO, MDY", "SQL, DMY"]) {
      await db.exec(`SET TimeZone = '${zone}'; SET DateStyle = '${style}'`);
      results.push([`${zone} ${style}`, await sortValues(cases, epoch)]);
    }
  }
  await db.exec("RESET TimeZone; RESET DateStyle");
  const [, reference] = results[0];
  for (const [setting, values] of results) assert.deepEqual(values, reference, setting);
});

test("a fallback without a zone is read as UTC, and words such as 'now' are never cast (B4)", async () => {
  await db.exec("SET TimeZone = 'Asia/Kolkata'");
  const { rows } = await db.query(
    `SELECT hc_record_sort_at(NULL, '2026-03-18T10:00:00', 'x')::text AS plain,
            hc_record_sort_at(NULL, 'now', '2026-01-02T03:04:05Z') AS word,
            hc_record_sort_at(NULL, 'today', 'tomorrow') AS none`,
  );
  await db.exec("RESET TimeZone");
  assert.equal(rows[0].plain, "2026-03-18 15:30:00+05:30");
  assert.equal(new Date(rows[0].word).toISOString(), "2026-01-02T03:04:05.000Z");
  assert.equal(rows[0].none, null);
});
