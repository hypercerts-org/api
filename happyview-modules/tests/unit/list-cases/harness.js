import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAssets } from "../../../tooling/installer.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * A Lua table with explicit keys, for shapes JS arrays and objects cannot express:
 * integer keys that are sparse or mixed with string keys. Numeric keys stay integers.
 */
export class LuaTable {
  constructor(entries) {
    this.entries = entries;
  }
}

/** Encodes a JS value as a Lua table/literal for the runner program. */
export function lua(value) {
  if (value instanceof LuaTable) {
    const fields = value.entries.map(([key, item]) => "[" + lua(key) + "]=" + lua(item));
    return "{" + fields.join(",") + "}";
  }
  // JSON's \uXXXX escape is \u{XXXX} in Lua 5.4; JSON emits it for control
  // characters such as a vertical tab. An escaped backslash is left alone.
  if (typeof value === "string") {
    return JSON.stringify(value).replace(/(?<!\\)((?:\\\\)*)\\u([0-9a-fA-F]{4})/g, "$1\\u{$2}");
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `{${value.map(lua).join(",")}}`;
  if (typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => `[${JSON.stringify(key)}]=${lua(item)}`)
      .join(",")}}`;
  }
  throw new TypeError(`Cannot encode ${typeof value} as a Lua literal`);
}

/** Hex-encodes JSON, the cursor wire format every list endpoint decodes. */
export function hexCursor(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("hex");
}

/**
 * Every manifest-declared Lua query whose lexicon takes `cursor`, with its
 * bundle path and lexicon parameter schema. Derived, never hardcoded.
 */
export async function listCursorEndpoints() {
  const manifestPath = path.join(root, "manifest.json");
  const { assets } = await loadAssets(manifestPath);
  const lexicons = new Map(assets.filter((a) => a.kind === "lexicon").map((a) => [a.id, a]));
  const endpoints = [];
  for (const asset of assets) {
    if (asset.kind !== "script" || !asset.id.startsWith("xrpc.query:")) continue;
    const id = asset.id.slice("xrpc.query:".length);
    const parameters = lexicons.get(id)?.lexicon_json?.defs?.main?.parameters;
    const properties = parameters?.properties ?? {};
    if (!properties.cursor) continue;
    endpoints.push({
      id,
      source: asset.body,
      required: parameters.required ?? [],
      properties,
    });
  }
  return endpoints.sort(compareIds);
}

function compareIds(a, b) {
  if (a.id < b.id) return -1;
  return a.id > b.id ? 1 : 0;
}

// Runs each case against a fresh copy of the bundle with a fake db that
// records every db.raw call and answers call N with `case.rowsByCall[N]`, else
// `case.rows`, else no rows. A `{ error }` answer raises that error instead.
// Output is one JSON line per case.
const RUNNER = String.raw`
local NULL = setmetatable({}, { __tostring = function() return "null" end })
local ARRAYS = setmetatable({}, { __mode = "k" })
local function enc(v)
  local t = type(v)
  if t == "string" then
    return '"' .. v:gsub('[%c"\\]', function(c) return string.format("\\u%04x", c:byte()) end) .. '"'
  elseif t == "number" then
    if math.type(v) == "float" then return '"<float ' .. string.format("%.17g", v) .. '>"' end
    return tostring(v)
  elseif t == "boolean" then return tostring(v)
  elseif v == NULL then return "null"
  elseif t == "table" then
    local n = 0
    for _ in pairs(v) do n = n + 1 end
    local out = {}
    if ARRAYS[v] or (n > 0 and n == #v) then
      for _, x in ipairs(v) do out[#out + 1] = enc(x) end
      return "[" .. table.concat(out, ",") .. "]"
    end
    local keys = {}
    for k in pairs(v) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    for _, k in ipairs(keys) do out[#out + 1] = enc(tostring(k)) .. ":" .. enc(v[k]) end
    return "{" .. table.concat(out, ",") .. "}"
  end
  return '"<' .. t .. '>"'
end
local function dec(s)
  local i = 1
  local function ws() i = s:find("%S", i) or #s + 1 end
  local val
  local function str()
    local j, out = i + 1, {}
    while true do
      local c = s:sub(j, j)
      if c == "" then error("json.decode: eof") end
      if c == '"' then i = j + 1; return table.concat(out) end
      if c == "\\" then
        local n = s:sub(j + 1, j + 1)
        if n == "u" then out[#out + 1] = utf8.char(tonumber(s:sub(j + 2, j + 5), 16)); j = j + 6
        else out[#out + 1] = ({ n = "\n", t = "\t", r = "\r", b = "\b", f = "\f" })[n] or n; j = j + 2 end
      else out[#out + 1] = c; j = j + 1 end
    end
  end
  function val()
    ws()
    local c = s:sub(i, i)
    if c == "{" then
      local o = {}
      i = i + 1; ws()
      if s:sub(i, i) == "}" then i = i + 1; return o end
      while true do
        ws(); local k = str(); ws()
        if s:sub(i, i) ~= ":" then error("json.decode: colon") end
        i = i + 1; o[k] = val(); ws()
        local d = s:sub(i, i); i = i + 1
        if d == "}" then return o elseif d ~= "," then error("json.decode: obj") end
      end
    elseif c == "[" then
      -- Like HappyView's json.decode, a decoded array stays an array when empty.
      local a = {}
      ARRAYS[a] = true
      i = i + 1; ws()
      if s:sub(i, i) == "]" then i = i + 1; return a end
      while true do
        a[#a + 1] = val(); ws()
        local d = s:sub(i, i); i = i + 1
        if d == "]" then return a elseif d ~= "," then error("json.decode: arr") end
      end
    elseif c == '"' then return str()
    elseif s:sub(i, i + 3) == "true" then i = i + 4; return true
    elseif s:sub(i, i + 4) == "false" then i = i + 5; return false
    elseif s:sub(i, i + 3) == "null" then i = i + 4; return NULL
    else
      local num = s:match("^-?%d+%.?%d*[eE]?[+-]?%d*", i)
      if not num or num == "" then error("json.decode: bad") end
      i = i + #num
      return tonumber(num)
    end
  end
  local r = val(); ws()
  if i <= #s then error("json.decode: trailing") end
  return r
end
local source = io.open(BUNDLE, "rb"):read("a")
for _, case in ipairs(CASES) do
  local calls = {}
  local env = setmetatable({}, { __index = _G })
  env.json = { encode = enc, decode = dec }
  -- HappyView serializes toarray(t) as a JSON array even when t is empty.
  env.toarray = function(t) ARRAYS[t] = true; return t end
  env.params = case.params
  -- HappyView exposes script variables as the global env table.
  env.env = SCRIPT_VARIABLES
  env.db = {
    backend = function() return "postgres" end,
    raw = function(sql, values)
      -- Snapshot: a handler may reuse and mutate its bind table between calls.
      local binds
      if values ~= nil then
        binds = {}
        for k, x in pairs(values) do binds[k] = x end
      end
      calls[#calls + 1] = { sql = sql, binds = binds }
      local by_call = case.rowsByCall and case.rowsByCall[#calls]
      -- A replayed database error, raised the way HappyView's db.raw raises it.
      if by_call and by_call.error then error(by_call.error, 0) end
      return by_call or case.rows or {}
    end,
  }
  local chunk = assert(load(source, "=bundle", "t", env))
  chunk()
  local ok, res = pcall(env.handle)
  local outcome
  if ok then outcome = { result = res }
  else outcome = { error = tostring(res) } end
  print(enc({ name = case.name, calls = calls, outcome = outcome }))
end
`;

/** Runs every case against one bundle source; returns parsed per-case records. */
export function runCases(source, cases, scriptVariables) {
  return withBundle(source, (bundle) => {
    const run = spawnSync("lua5.4", ["-E", "-"], {
      input: program(bundle, cases, scriptVariables),
      encoding: "utf8",
      maxBuffer: 64 << 20,
    });
    if (run.error || run.status !== 0) {
      throw new Error(`lua5.4 failed for ${bundle}: ${run.error ?? run.stderr}`);
    }
    return parseRecords(run.stdout);
  });
}

// Reads jobs from stdin, each a byte length line and then a runner program, and
// answers each with the runner's output and a NUL-marked end line. The runner
// gives every case a fresh environment, so jobs do not see each other's state.
const WORKER = String.raw`
while true do
  local size = io.read("n")
  if not size then break end
  io.read(1)
  local program = io.read(size)
  local ok, err = pcall(function() assert(load(program, "=runner", "t"))() end)
  if not ok then io.write("\0error ", (tostring(err):gsub("\n", " ")), "\n") end
  io.write("\0done\n")
  io.flush()
end
`;

/**
 * Long-lived Lua processes that run cases as runCases does. Starting a process per
 * call is slow from a Node process that holds a large PGlite heap. Call close() when done.
 */
export function luaPool(size) {
  const dir = mkdtempSync(path.join(tmpdir(), "list-cases-"));
  const bundles = new Map();
  const idle = [];
  const waiting = [];
  const start = () => {
    const worker = spawn("lua5.4", ["-E", "-e", WORKER], { stdio: ["pipe", "pipe", "inherit"] });
    let output = "";
    worker.stdout.setEncoding("utf8");
    worker.stdout.on("data", (chunk) => {
      output += chunk;
      const end = output.indexOf("\0done\n");
      if (end < 0) return;
      const answer = output.slice(0, end);
      output = output.slice(end + "\0done\n".length);
      worker.answer(answer);
    });
    worker.on("exit", (code) => worker.answer?.(`\0error lua5.4 exited with ${code}`));
    return worker;
  };
  const workers = Array.from({ length: size }, start);
  idle.push(...workers);
  const release = (worker) => {
    const next = waiting.shift();
    if (next) next(worker);
    else idle.push(worker);
  };
  const bundleFor = (source) => {
    if (!bundles.has(source)) {
      const bundle = path.join(dir, `${bundles.size}.lua`);
      writeFileSync(bundle, source);
      bundles.set(source, bundle);
    }
    return bundles.get(source);
  };
  return {
    async run(source, cases, scriptVariables) {
      const bundle = bundleFor(source);
      const worker = idle.pop() ?? (await new Promise((resolve) => waiting.push(resolve)));
      try {
        const answer = await new Promise((resolve) => {
          worker.answer = resolve;
          const job = program(bundle, cases, scriptVariables);
          worker.stdin.write(`${Buffer.byteLength(job)}\n${job}`);
        });
        const failed = answer.indexOf("\0error ");
        if (failed >= 0)
          throw new Error(`lua5.4 failed for ${bundle}: ${answer.slice(failed + 7)}`);
        return parseRecords(answer);
      } finally {
        worker.answer = undefined;
        release(worker);
      }
    },
    close() {
      for (const worker of workers) worker.stdin.end();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function withBundle(source, run) {
  const dir = mkdtempSync(path.join(tmpdir(), "list-cases-"));
  const bundle = path.join(dir, "bundle.lua");
  writeFileSync(bundle, source);
  try {
    return run(bundle);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function program(bundle, cases, scriptVariables) {
  const settings = scriptVariables === undefined ? "nil" : lua(scriptVariables);
  return `BUNDLE=${JSON.stringify(bundle)}\nSCRIPT_VARIABLES=${settings}\nCASES=${lua(cases.map(({ name, params, rows, rowsByCall }) => ({ name, params, rows, rowsByCall })))}\n${RUNNER}`;
}

function parseRecords(stdout) {
  const records = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const { name, outcome } of records) assertHandlerOutcome(name, outcome);
  return records;
}

/** Prefix of HappyView's db.raw failure, which a handler may let escape. */
export const DB_ERROR = "db.raw query failed: ";

// Handler rejections are `Name: message` (level-0 error, no source location).
// A located error (`bundle:12: ...`) is kept unstripped so it fails here. Anything else is a
// Lua runtime error, i.e. the harness or fixture rows are wrong, and a comparison
// that accepted it would check a crash instead of behavior.
function assertHandlerOutcome(name, { error }) {
  if (error === undefined || error.startsWith(DB_ERROR)) return;
  if (error.startsWith("stdin:") || !/^[A-Z][A-Za-z]+: /.test(error)) {
    throw new Error(`case "${name}" hit a Lua runtime error, not a handler outcome: ${error}`);
  }
}
