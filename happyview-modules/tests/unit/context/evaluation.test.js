import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lua } from "../helpers/lua.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const EVALUATION = "org.hypercerts.context.evaluation";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const authorDid = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const evaluatorDid = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const missingDid = "did:plc:cccccccccccccccccccccccccccc";
const omittedDid = "did:plc:dddddddddddddddddddddddddddd";
const lookaheadEvaluatorDid = "did:plc:999999999999999999999999";
const evaluationUri = `at://${authorDid}/${EVALUATION}/review-one`;
const subjectUri =
  "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.claim.activity/activity-one";
const createdAt = "2025-01-02T03:04:05Z";
const evaluationRecord = {
  $type: EVALUATION,
  evaluators: [
    { did: evaluatorDid },
    { did: evaluatorDid },
    { did: missingDid },
    ...Array.from({ length: 97 }, () => ({ did: evaluatorDid })),
    { did: omittedDid },
  ],
  summary: "Original evaluation summary",
  createdAt,
  subject: { uri: subjectUri, cid: "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  score: { min: "0", max: "5", value: "3.75" },
  extension: { preserve: true },
};

function databaseRow(row) {
  const result = { ...row };
  delete result.record_json;
  return result;
}

const evaluationRow = {
  uri: evaluationUri,
  did: authorDid,
  collection: EVALUATION,
  cid: "bafyreiffffffffffffffffffffffffffffffffffffffffffffffffffff",
  indexed_at: createdAt,
  record: "evaluation-record",
  record_json: evaluationRecord,
};

const authorProfile = {
  uri: `at://${authorDid}/${PROFILE}/self`,
  did: authorDid,
  collection: PROFILE,
  cid: "bafyreigggggggggggggggggggggggggggggggggggggggggggggggggg",
  indexed_at: createdAt,
  record: "author-profile",
  record_json: { $type: PROFILE, displayName: "Evaluation publisher", createdAt },
};
const evaluatorProfile = {
  uri: `at://${evaluatorDid}/${PROFILE}/self`,
  did: evaluatorDid,
  collection: PROFILE,
  cid: "bafyreihhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh",
  indexed_at: createdAt,
  record: "evaluator-profile",
  record_json: { $type: PROFILE, displayName: "Named evaluator", createdAt },
};
const evaluatorOrganization = {
  uri: `at://${evaluatorDid}/${ORGANIZATION}/self`,
  did: evaluatorDid,
  collection: ORGANIZATION,
  cid: "bafyreijjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjj",
  indexed_at: createdAt,
  record: "evaluator-organization",
  record_json: { $type: ORGANIZATION, organizationType: ["nonprofit"], createdAt },
};

function runLua({
  endpoint,
  params,
  queryResults,
  assertions = "",
  expectError,
  backend = "postgres",
  queryFailureAt = 0,
}) {
  const rows = queryResults.flat();
  const records = Object.fromEntries(rows.map(({ record, record_json }) => [record, record_json]));
  const databaseResults = queryResults.map((result) => result.map(databaseRow));
  const source = `
local RECORDS = ${lua(records)}
local RESULTS = ${lua(databaseResults)}
local NULL = {}
local calls = {}
local function decode_cursor(value)
  return {
    v = tonumber(value:match('"v":(%d+)')),
    d = value:match('"d":"([^"]*)"'),
    t = value:match('"t":"([^"]*)"'),
    u = value:match('"u":"([^"]*)"'),
  }
end
json = {
  decode = function(value)
    if value == 'null' then return NULL end
    if RECORDS[value] then return RECORDS[value] end
    if value:sub(1, 1) == '{' then return decode_cursor(value) end
    return decode_cursor(value:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end))
  end,
  encode = function(value)
    return string.format('{"v":%d,"d":"%s","t":"%s","u":"%s"}', value.v, value.d, value.t, value.u)
  end,
}
toarray = function(value) return value end
params = ${lua(params)}
db = {
  backend = function() return '${backend}' end,
  raw = function(sql, values)
    calls[#calls + 1] = { sql = sql, values = values }
    if ${queryFailureAt} == #calls then error('fixture database failure') end
    return RESULTS[#calls] or {}
  end,
}
dofile('lua/endpoints/${endpoint}.lua')
local ok, result = pcall(handle)
${
  expectError
    ? `assert(not ok, 'expected request to fail')\nassert(tostring(result):find('${expectError}', 1, true), tostring(result))`
    : `assert(ok, tostring(result))\n${assertions}`
}
`;
  return spawnSync("lua5.4", ["-e", source], { cwd: root, encoding: "utf8" });
}

test("getEvaluation preserves the complete record and evaluator positions while hydrating only the first 100", () => {
  const result = runLua({
    endpoint: "getEvaluation",
    params: { uri: evaluationUri },
    queryResults: [[evaluationRow], [authorProfile, evaluatorProfile], [evaluatorOrganization]],
    assertions: `
local view = result.evaluation
assert(view.uri == '${evaluationUri}' and view.did == '${authorDid}')
assert(view.record.summary == 'Original evaluation summary' and view.record.score.value == '3.75')
assert(view.record.subject.uri == '${subjectUri}' and view.record.extension.preserve == true)
assert(#view.record.evaluators == 101 and view.record.evaluators[1].did == '${evaluatorDid}' and view.record.evaluators[2].did == '${evaluatorDid}')
assert(view.record.evaluators[1].hydrationStatus == nil)
assert(#view.evaluators == 101 and view.evaluators[1].did == '${evaluatorDid}' and view.evaluators[2].did == '${evaluatorDid}')
assert(view.evaluators[1].hydrationStatus == nil)
assert(view.evaluators[1].profile.record.displayName == 'Named evaluator')
assert(view.evaluators[1].organization.record.organizationType[1] == 'nonprofit')
assert(view.evaluators[2].did == '${evaluatorDid}')
assert(view.evaluators[3].did == '${missingDid}' and view.evaluators[3].profile == nil and view.evaluators[3].organization == nil)
assert(view.evaluators[101].did == '${omittedDid}')
assert(view.evaluators[101].profile == nil and view.evaluators[101].organization == nil)
assert(view.author.did == '${authorDid}' and view.author.profile.record.displayName == 'Evaluation publisher')
assert(view.author.organization == NULL)
assert(#calls == 3, 'one exact lookup and one bulk lookup for each Certified collection')
local profile_values = table.concat(calls[2].values, '|')
assert(profile_values:find('${authorDid}', 1, true) and profile_values:find('${evaluatorDid}', 1, true))
assert(profile_values:find('${missingDid}', 1, true) and not profile_values:find('${omittedDid}', 1, true))
assert(#calls[2].values == 3 and #calls[3].values == 3, 'identity lookups deduplicate evaluator DIDs')
assert(calls[1].sql:find("collection = '${EVALUATION}'", 1, true) and calls[1].values[1] == '${evaluationUri}')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("getEvaluation preserves raw entries and densely hydrates valid evaluator objects only", () => {
  const legacyDid = "did:plc:ffffffffffffffffffffffff";
  const mixedRecord = {
    ...evaluationRecord,
    evaluators: [
      { did: evaluatorDid },
      legacyDid,
      { did: "reviewer.example" },
      { did: missingDid },
      { did: evaluatorDid },
    ],
  };
  const row = { ...evaluationRow, record: "mixed-evaluation", record_json: mixedRecord };
  const result = runLua({
    endpoint: "getEvaluation",
    params: { uri: evaluationUri },
    queryResults: [[row], [authorProfile, evaluatorProfile], [evaluatorOrganization]],
    assertions: `
local view = result.evaluation
assert(view.record.evaluators[2] == '${legacyDid}' and view.record.evaluators[3].did == 'reviewer.example')
assert(view.record.evaluators[4].did == '${missingDid}' and view.record.evaluators[5].did == '${evaluatorDid}')
assert(view.record.evaluators[1].hydrationStatus == nil)
assert(#view.evaluators == 3, 'invalid entries are skipped and the projected array is dense')
assert(view.evaluators[1].did == '${evaluatorDid}')
assert(view.evaluators[1].profile.record.displayName == 'Named evaluator')
assert(view.evaluators[1].organization.record.organizationType[1] == 'nonprofit')
assert(view.evaluators[2].did == '${missingDid}')
assert(view.evaluators[2].profile == nil and view.evaluators[2].organization == nil)
assert(view.evaluators[3].did == '${evaluatorDid}')
local profile_values = table.concat(calls[2].values, '|')
assert(profile_values:find('${authorDid}', 1, true) and profile_values:find('${evaluatorDid}', 1, true))
assert(profile_values:find('${missingDid}', 1, true))
assert(not profile_values:find('${legacyDid}', 1, true) and not profile_values:find('reviewer.example', 1, true))
assert(#calls == 3)
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("getEvaluation counts the 100-entry hydration limit on response entries, not source positions", () => {
  const legacyDid = "did:plc:ffffffffffffffffffffffff";
  const row = {
    ...evaluationRow,
    record: "invalid-prefix-evaluation",
    record_json: {
      ...evaluationRecord,
      evaluators: [...Array(100).fill(legacyDid), { did: omittedDid }],
    },
  };
  const result = runLua({
    endpoint: "getEvaluation",
    params: { uri: evaluationUri },
    queryResults: [[row], [authorProfile], []],
    assertions: `
local view = result.evaluation
assert(#view.record.evaluators == 101 and view.record.evaluators[1] == '${legacyDid}')
assert(#view.evaluators == 1 and view.evaluators[1].did == '${omittedDid}')
assert(view.evaluators[1].hydrationStatus == nil)
assert(table.concat(calls[2].values, '|'):find('${omittedDid}', 1, true), 'the first response entries are hydrated even after skipped source entries')
assert(#calls == 3)
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("getEvaluation returns empty evaluator projections for all-invalid, non-array, and absent containers", () => {
  const legacyDid = "did:plc:ffffffffffffffffffffffff";
  const cases = [
    {
      name: "all-invalid",
      record_json: { ...evaluationRecord, evaluators: [legacyDid, { did: "reviewer.example" }] },
      rawAssertion: `assert(view.record.evaluators[1] == '${legacyDid}' and view.record.evaluators[2].did == 'reviewer.example')`,
    },
    {
      name: "non-array",
      record_json: { ...evaluationRecord, evaluators: { legacy: { did: evaluatorDid } } },
      rawAssertion: `assert(view.record.evaluators.legacy.did == '${evaluatorDid}')`,
    },
    {
      name: "absent",
      record_json: Object.fromEntries(
        Object.entries(evaluationRecord).filter(([key]) => key !== "evaluators"),
      ),
      rawAssertion: "assert(view.record.evaluators == nil)",
    },
  ];

  for (const { name, record_json, rawAssertion } of cases) {
    const row = { ...evaluationRow, record: `${name}-evaluation`, record_json };
    const result = runLua({
      endpoint: "getEvaluation",
      params: { uri: evaluationUri },
      queryResults: [[row], [authorProfile], []],
      assertions: `
local view = result.evaluation
assert(view.record.summary == 'Original evaluation summary')
${rawAssertion}
assert(type(view.evaluators) == 'table' and #view.evaluators == 0)
assert(view.author.profile.record.displayName == 'Evaluation publisher')
assert(#calls == 3, 'only the publisher is sent for sidecar hydration')
`,
    });
    assert.equal(result.status, 0, `${name}\n${result.stderr}${result.stdout}`);
  }
});

test("getEvaluation rejects evaluator arrays over the retained 1000-entry resource limit", () => {
  const row = {
    ...evaluationRow,
    record: "over-limit-evaluation",
    record_json: {
      ...evaluationRecord,
      evaluators: Array(1001).fill("did:plc:ffffffffffffffffffffffff"),
    },
  };
  const result = runLua({
    endpoint: "getEvaluation",
    params: { uri: evaluationUri },
    queryResults: [[row]],
    expectError: "exceeds the evaluator limit",
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations retains malformed evaluator records and paginates without dropping them", () => {
  const legacyDid = "did:plc:ffffffffffffffffffffffff";
  const malformed = {
    ...evaluationRow,
    uri: `at://${authorDid}/${EVALUATION}/malformed`,
    record: "malformed-evaluation",
    record_json: {
      ...evaluationRecord,
      evaluators: [legacyDid, { did: "reviewer.example" }, { did: evaluatorDid }],
    },
    sort_timestamp: "2025-01-03T00:00:00.000000Z",
  };
  const good = {
    ...evaluationRow,
    uri: `at://${authorDid}/${EVALUATION}/good`,
    record: "good-evaluation",
    sort_timestamp: "2025-01-02T00:00:00.000000Z",
  };
  const last = {
    ...evaluationRow,
    uri: `at://${authorDid}/${EVALUATION}/last`,
    record: "last-evaluation",
    sort_timestamp: "2025-01-01T00:00:00.000000Z",
  };
  const result = runLua({
    endpoint: "listEvaluations",
    params: { limit: "1" },
    queryResults: [
      [malformed, good],
      [authorProfile, evaluatorProfile],
      [evaluatorOrganization],
      [good, last],
      [authorProfile, evaluatorProfile],
      [evaluatorOrganization],
      [last],
      [authorProfile, evaluatorProfile],
      [evaluatorOrganization],
    ],
    assertions: `
assert(#result.evaluations == 1 and result.evaluations[1].uri == '${malformed.uri}')
local first = result.evaluations[1]
assert(first.record.evaluators[1] == '${legacyDid}' and first.record.evaluators[2].did == 'reviewer.example')
assert(#first.evaluators == 1 and first.evaluators[1].did == '${evaluatorDid}')
assert(first.evaluators[1].profile.record.displayName == 'Named evaluator')
local cursor = json.decode(result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end))
assert(cursor.u == '${malformed.uri}')
params.cursor = result.cursor
local second_page = handle()
assert(#second_page.evaluations == 1 and second_page.evaluations[1].uri == '${good.uri}')
assert(second_page.cursor ~= nil)
local second_cursor = json.decode(second_page.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end))
assert(second_cursor.u == '${good.uri}')
params.cursor = second_page.cursor
local third_page = handle()
assert(#third_page.evaluations == 1 and third_page.evaluations[1].uri == '${last.uri}' and third_page.cursor == nil)
assert(calls[4].values[1] == '${malformed.sort_timestamp}' and calls[4].values[2] == '${malformed.uri}')
assert(calls[7].values[1] == '${good.sort_timestamp}' and calls[7].values[2] == '${good.uri}')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations returns all-invalid, non-array, and absent evaluator containers with empty projections", () => {
  const legacyDid = "did:plc:ffffffffffffffffffffffff";
  const cases = [
    { name: "all-invalid", evaluators: [legacyDid, { did: "reviewer.example" }] },
    { name: "non-array", evaluators: { legacy: { did: evaluatorDid } } },
    { name: "absent" },
  ];
  const rows = cases.map(({ name, evaluators }) => {
    const record_json = { $type: EVALUATION, summary: name, createdAt };
    if (evaluators !== undefined) record_json.evaluators = evaluators;
    return {
      ...evaluationRow,
      uri: `at://${authorDid}/${EVALUATION}/${name}`,
      record: `${name}-evaluation`,
      record_json,
      sort_timestamp: "2025-01-02T00:00:00.000000Z",
    };
  });
  const result = runLua({
    endpoint: "listEvaluations",
    params: {},
    queryResults: [[...rows], [authorProfile], []],
    assertions: `
assert(#result.evaluations == 3)
assert(result.evaluations[1].uri == '${rows[0].uri}')
assert(result.evaluations[2].uri == '${rows[1].uri}')
assert(result.evaluations[3].uri == '${rows[2].uri}')
for _, evaluation in ipairs(result.evaluations) do assert(#evaluation.evaluators == 0) end
assert(result.evaluations[1].record.evaluators[1] == '${legacyDid}')
assert(result.evaluations[2].record.evaluators.legacy.did == '${evaluatorDid}')
assert(result.evaluations[3].record.evaluators == nil)
assert(#calls == 3, 'authors still hydrate when evaluator projections are empty')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations bounds scans of over-limit evaluator arrays and returns a continuation cursor", () => {
  const tooManyEvaluators = Array(1001).fill("did:plc:ffffffffffffffffffffffff");
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...evaluationRow,
    uri: `at://${authorDid}/${EVALUATION}/over-limit-${index}`,
    record: "over-limit-evaluation",
    record_json: { ...evaluationRecord, evaluators: tooManyEvaluators },
    sort_timestamp: `2025-01-01T00:00:${String(59 - index).padStart(2, "0")}.000000Z`,
  }));
  const queryResults = Array.from({ length: 10 }, (_, index) => [rows[index], rows[index + 1]]);
  const result = runLua({
    endpoint: "listEvaluations",
    params: { limit: "1" },
    queryResults,
    assertions: `
assert(#result.evaluations == 0 and result.cursor ~= nil)
assert(#calls == 10, 'stop after ten query batches instead of scanning indefinitely')
local token = json.decode(result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end))
assert(token.u == '${rows[9].uri}', 'continuation cursor must advance past the last inspected over-limit row')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const counted = runLua({
    endpoint: "listEvaluations",
    params: { limit: "1", includeTotal: true },
    queryResults: [
      queryResults[0].map((row) => ({ ...row, total_count: "0" })),
      ...queryResults.slice(1),
    ],
    assertions: `
assert(result.totalCount == 0 and #result.evaluations == 0 and result.cursor ~= nil)
assert(#calls == 10 and calls[1].sql:find('COUNT(*)', 1, true))
for i = 2, #calls do
  assert(not calls[i].sql:find('COUNT(*)', 1, true), 'only count in the first batch')
end
`,
  });
  assert.equal(counted.status, 0, `${counted.stderr}${counted.stdout}`);
});

test("listEvaluations emits a cursor when a later batch hits limit with unscanned rows remaining", () => {
  const tooManyEvaluators = Array(1001).fill("did:plc:ffffffffffffffffffffffff");
  const makeRow = (name, second, recordJson = evaluationRecord) => ({
    ...evaluationRow,
    uri: `at://${authorDid}/${EVALUATION}/${name}`,
    record: name,
    record_json: recordJson,
    sort_timestamp: `2025-01-01T00:00:${String(second).padStart(2, "0")}.000000Z`,
  });
  const valid1 = makeRow("valid-1", 59);
  const invalid2 = makeRow("invalid-2", 58, { ...evaluationRecord, evaluators: tooManyEvaluators });
  const valid3 = makeRow("valid-3", 57);
  const valid4 = makeRow("valid-4", 56);
  // Batch 1 (limit=2 -> LIMIT 3) returns [valid1, invalid2, valid3]; lookahead sets continuation.
  // Batch 2 (limit=2 -> LIMIT 3) returns only [valid3, valid4] (continuation is nil),
  // hits limit after valid3, and must still emit a cursor so valid4 remains reachable.
  const result = runLua({
    endpoint: "listEvaluations",
    params: { limit: "2", includeTotal: true },
    queryResults: [
      [valid1, invalid2, valid3].map((row) => ({ ...row, total_count: "3" })),
      [valid3, valid4],
      [authorProfile, evaluatorProfile],
      [evaluatorOrganization],
    ],
    assertions: `
assert(result.totalCount == 3)
assert(#result.evaluations == 2)
assert(result.evaluations[1].uri == '${valid1.uri}')
assert(result.evaluations[2].uri == '${valid3.uri}')
assert(result.cursor ~= nil, 'unscanned valid4 in batch 2 must emit a cursor')
local token = json.decode(result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end))
assert(token.u == '${valid3.uri}', 'cursor must point at the last scanned row (valid3)')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations accepts 100 entries per filter and a 100-record page", () => {
  const result = runLua({
    endpoint: "listEvaluations",
    params: {
      authors: Array(100).fill(authorDid),
      evaluators: Array(100).fill(evaluatorDid),
      subjects: Array(100).fill(subjectUri),
      limit: "100",
    },
    queryResults: [[]],
    assertions: `
assert(#result.evaluations == 0 and result.cursor == nil)
assert(#calls[1].values == 4 and calls[1].values[4] == 101)
assert(calls[1].sql:find('evaluation.did IN ($1)', 1, true))
assert(calls[1].sql:find("evaluation.record::jsonb->'evaluators' @> ANY (ARRAY(SELECT jsonb_build_array(jsonb_build_object('did', wanted.value)) " ..
  "FROM unnest(ARRAY[$2::text]) AS wanted(value)))", 1, true))
assert(calls[1].sql:find("evaluation.record::jsonb->'subject'->>'uri' IN ($3)", 1, true))
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations combines OR-within/AND-across filters and matches evaluators past position 100", () => {
  const row = { ...evaluationRow, record: "filtered-evaluation" };
  const otherAuthor = "did:plc:ffffffffffffffffffffffff";
  const otherSubject =
    "at://did:plc:eeeeeeeeeeeeeeeeeeeeeeee/org.hypercerts.claim.activity/activity-two";
  const result = runLua({
    endpoint: "listEvaluations",
    params: {
      authors: [authorDid, authorDid, otherAuthor],
      evaluators: [omittedDid, omittedDid, evaluatorDid],
      subjects: [subjectUri, otherSubject, subjectUri],
      sortDirection: "asc",
      limit: "10",
    },
    queryResults: [[row], [authorProfile, evaluatorProfile], [evaluatorOrganization]],
    assertions: `
assert(#result.evaluations == 1 and result.evaluations[1].uri == '${evaluationUri}')
assert(result.evaluations[1].record.evaluators[101].did == '${omittedDid}')
assert(result.evaluations[1].evaluators[101].did == '${omittedDid}')
assert(result.evaluations[1].evaluators[101].profile == nil and result.evaluations[1].evaluators[101].organization == nil)
local sql = calls[1].sql
assert(sql:find('evaluation.did IN ($1, $2)', 1, true), 'authors use OR and duplicate input DIDs are removed')
assert(sql:find("evaluation.record::jsonb->'evaluators' @> ANY (ARRAY(SELECT jsonb_build_array(jsonb_build_object('did', wanted.value)) " ..
  "FROM unnest(ARRAY[$3::text, $4::text]) AS wanted(value)))", 1, true),
  'evaluator filtering matches every original DID object, not only hydrated positions')
assert(sql:find("evaluation.record::jsonb->'subject'->>'uri' IN ($5, $6)", 1, true),
  'subjects match their original strong-reference URI values')
assert(sql:find(' AND ', 1, true), 'different filters combine with AND')
assert(calls[1].values[3] == '${omittedDid}' and calls[1].values[4] == '${evaluatorDid}')
local hydrated_dids = table.concat(calls[2].values, '|')
assert(not hydrated_dids:find('${omittedDid}', 1, true), 'entries beyond position 100 are filtered but not hydrated')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations orders by createdAt and URI and emits a direction-bound cursor from the last returned row", () => {
  const firstUri = `at://${authorDid}/${EVALUATION}/first`;
  const lookaheadUri = `at://${authorDid}/${EVALUATION}/lookahead`;
  const first = {
    ...evaluationRow,
    uri: firstUri,
    record: "first-evaluation",
    sort_timestamp: "2025-01-01T00:00:00.000000Z",
  };
  const lookaheadRecord = { ...evaluationRecord, evaluators: [{ did: lookaheadEvaluatorDid }] };
  const lookahead = {
    ...evaluationRow,
    uri: lookaheadUri,
    record: "lookahead-evaluation",
    record_json: lookaheadRecord,
    sort_timestamp: "2025-01-02T00:00:00.000000Z",
  };
  const result = runLua({
    endpoint: "listEvaluations",
    params: { sortDirection: "asc", limit: "1" },
    queryResults: [[first, lookahead], [authorProfile, evaluatorProfile], [evaluatorOrganization]],
    assertions: `
assert(#result.evaluations == 1 and result.evaluations[1].uri == '${firstUri}')
assert(result.cursor ~= nil)
local cursor_json = result.cursor:gsub('..', function(pair) return string.char(tonumber(pair, 16)) end)
local token = json.decode(cursor_json)
assert(token.v == 1 and token.d == 'asc' and token.t == '2025-01-01T00:00:00.000000Z' and token.u == '${firstUri}')
assert(calls[1].sql:find(" ORDER BY hc_record_sort_at(evaluation.record::jsonb->>'createdAt', evaluation.indexed_at, evaluation.created_at) ASC, evaluation.uri ASC LIMIT 2)", 1, true), calls[1].sql)
assert(calls[1].sql:find(' ORDER BY page.sort_at ASC, page.uri ASC', 1, true), calls[1].sql)
assert(#calls[1].values == 0, 'the limit is written into the SQL, not bound')
assert(not table.concat(calls[2].values, '|'):find('${lookaheadEvaluatorDid}', 1, true), 'lookahead rows are not hydrated')
`,
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
});

test("listEvaluations applies an ascending tuple cursor and rejects cursors bound to another direction", () => {
  const beforeUri = `at://${authorDid}/${EVALUATION}/before`;
  const afterUri = `at://${authorDid}/${EVALUATION}/after`;
  const cursor = Buffer.from(
    JSON.stringify({
      v: 1,
      d: "asc",
      t: "2025-01-01T00:00:00.000000Z",
      u: beforeUri,
    }),
  ).toString("hex");
  const after = {
    ...evaluationRow,
    uri: afterUri,
    record: "after-evaluation",
    sort_timestamp: "2025-01-02T00:00:00.000000Z",
  };
  const page = runLua({
    endpoint: "listEvaluations",
    params: { sortDirection: "asc", cursor, limit: "1" },
    queryResults: [[after], [authorProfile, evaluatorProfile], [evaluatorOrganization]],
    assertions: `
assert(#result.evaluations == 1 and result.evaluations[1].uri == '${afterUri}' and result.cursor == nil)
assert(calls[1].sql:find("(hc_record_sort_at(evaluation.record::jsonb->>'createdAt', evaluation.indexed_at, evaluation.created_at), evaluation.uri) > (($1)::timestamptz, $2)", 1, true), calls[1].sql)
assert(calls[1].sql:find(' LIMIT 2)', 1, true), calls[1].sql)
assert(calls[1].values[1] == '2025-01-01T00:00:00.000000Z' and calls[1].values[2] == '${beforeUri}')
assert(#calls[1].values == 2, 'the limit is written into the SQL, not bound')
`,
  });
  assert.equal(page.status, 0, `${page.stderr}${page.stdout}`);

  const mismatched = runLua({
    endpoint: "listEvaluations",
    params: { sortDirection: "desc", cursor },
    queryResults: [],
    expectError: "InvalidRequest:",
  });
  assert.equal(mismatched.status, 0, `${mismatched.stderr}${mismatched.stdout}`);
});

test("listEvaluations rejects invalid filters and separates database failures from empty results", () => {
  const malformed = [
    { unknown: "value" },
    { authors: ["alice.example"] },
    { authors: Array(101).fill(authorDid) },
    { evaluators: ["did:plc:invalid:"] },
    { subjects: ["at://alice.example/org.hypercerts.claim.activity/x"] },
    { subjects: [`at://${authorDid}/notnsid/x`] },
    { subjects: ["not-an-at-uri"] },
    { limit: "0" },
    { limit: "101" },
    { limit: ["1", "2"] },
    { sortDirection: "sideways" },
    { cursor: "not-hex" },
  ];
  for (const params of malformed) {
    const invalid = runLua({
      endpoint: "listEvaluations",
      params,
      queryResults: [],
      expectError: "InvalidRequest:",
    });
    assert.equal(
      invalid.status,
      0,
      `${JSON.stringify(params)}\n${invalid.stderr}${invalid.stdout}`,
    );
  }

  const empty = runLua({
    endpoint: "listEvaluations",
    params: {},
    queryResults: [[]],
    assertions: `
assert(type(result.evaluations) == 'table' and #result.evaluations == 0 and result.cursor == nil)
assert(calls[1].sql:find("evaluation.collection = '${EVALUATION}'", 1, true) and #calls[1].values == 0)
assert(calls[1].sql:find(" ORDER BY hc_record_sort_at(evaluation.record::jsonb->>'createdAt', evaluation.indexed_at, evaluation.created_at) DESC, evaluation.uri DESC LIMIT 26)", 1, true), calls[1].sql)
assert(#calls == 1, 'an empty page does not hydrate actors')
`,
  });
  assert.equal(empty.status, 0, `${empty.stderr}${empty.stdout}`);

  const queryFailure = runLua({
    endpoint: "listEvaluations",
    params: {},
    queryResults: [],
    queryFailureAt: 1,
    expectError: "EvaluationQueryFailed:",
  });
  assert.equal(queryFailure.status, 0, `${queryFailure.stderr}${queryFailure.stdout}`);

  const hydrationFailure = runLua({
    endpoint: "listEvaluations",
    params: {},
    queryResults: [[evaluationRow]],
    queryFailureAt: 2,
    expectError: "EvaluationQueryFailed:",
  });
  assert.equal(hydrationFailure.status, 0, `${hydrationFailure.stderr}${hydrationFailure.stdout}`);
});
