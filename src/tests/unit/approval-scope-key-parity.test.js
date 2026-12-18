/**
 * approval-scope-key-parity.test.js — the WRITE key and the READ key must be the
 * SAME STRING for the same (tool, args).
 *
 * Row: security:approval-key-write-read-drift
 *
 * There are two owners of the approval trust key:
 *   WRITE  src/shared/approval-scope-tools.js  buildApprovalScopeKey()  (what "Always Allow" persists)
 *   READ   src/chatroom/relay-init-wiring.js   _trustScopeKey()         (what the gate recomputes)
 *
 * The older parity test only compared LIST MEMBERSHIP, so the two builders were
 * free to emit different strings and nothing failed. They did drift: a
 * selector-driven `web_click` persisted `web_click|\u0000no-argument` while the gate
 * recomputed the bare `web_click`, so the two never matched. The user's "won't ask
 * again" was a lie for the rest of the install — and, worse, a legacy BARE entry
 * still matched the read side and granted every payload.
 *
 * This test extracts the read side from the shipped source (never a hand copy —
 * that would just hide the drift behind a second transcription) and compares the
 * OUTPUT of both builders, then drives the gate's real comparison expression to
 * prove the user path: the persisted key grants the same call, a different
 * payload does not, and a bare entry never grants a scoped tool.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC_ROOT = path.resolve(__dirname, "../..");
const RELAY = path.join(SRC_ROOT, "chatroom/relay-init-wiring.js");
const SHARED = require(path.join(SRC_ROOT, "shared/approval-scope-tools.js"));

const relaySrc = fs.readFileSync(RELAY, "utf8");

/** Pull `const NAME = new Set([ ... ]);` verbatim out of the shipped source. */
function setBlock(constName) {
  const at = relaySrc.indexOf(`const ${constName} = new Set([`);
  assert.ok(at >= 0, `set anchor not found in shipped source: ${constName}`);
  const end = relaySrc.indexOf("]);", at);
  assert.ok(end > at, `unterminated set in shipped source: ${constName}`);
  return relaySrc.slice(at, end + 3);
}

/** Pull the gate's real trust expression out as a callable, so the test drives the
 *  shipped comparison and not a paraphrase of it. */
function extractGate() {
  const start = relaySrc.indexOf("const _bareStillValid =");
  assert.ok(start >= 0, "gate anchor not found: const _bareStillValid");
  const ret = relaySrc.indexOf("return true;", start);
  assert.ok(ret > start, "gate body not found: expected a `return true;` after _bareStillValid");
  const block = relaySrc.slice(start, ret + "return true;".length);
  assert.ok(
    block.includes("_approved.includes(_trustScopeKey(toolName, args))"),
    "gate no longer compares the scoped read key — this test would pass vacuously",
  );
  return block;
}

// Build a sandbox with the REAL read-side builders + the REAL gate expression.
const ctx = { require, String, process, console, _nonFatal: () => {} };
vm.createContext(ctx);
const program = [
  setBlock("_FILE_SCOPED_TOOLS"),
  setBlock("_COMMAND_SCOPED_TOOLS"),
  setBlock("_browserScoped"),
  'const _isScopeRequiredTool = (t) => typeof t === "string" && (_FILE_SCOPED_TOOLS.has(t) || _COMMAND_SCOPED_TOOLS.has(t) || _browserScoped.has(t) || t.startsWith("mcp_"));',
  relaySrc.slice(relaySrc.indexOf("const _commandScopeKey"), relaySrc.indexOf("// [SECURITY 2026-11-24] Hoisted")),
  relaySrc.slice(relaySrc.indexOf("const _trustScopeKey ="), relaySrc.indexOf("async function wireInitBootStages")),
  `const gateAllows = (toolName, args, _approved) => { ${extractGate()}; return false; };`,
  "globalThis.__read = _trustScopeKey;",
  "globalThis.__gate = gateAllows;",
].join("\n");
vm.runInContext(program, ctx);

const readKey = ctx.__read;
const gateAllows = ctx.__gate;
const writeKey = SHARED.buildApprovalScopeKey;

// The table Charles specified, every family, with AND without its scope field.
const TABLE = [
  { name: "file with path", tool: "read_file", args: { path: "~/a.txt" } },
  { name: "file without path", tool: "read_file", args: {} },
  { name: "shell with command", tool: "shell_exec", args: { command: "ls -la" } },
  { name: "shell without command", tool: "shell_exec", args: {} },
  { name: "browser with url", tool: "open_url", args: { url: "https://example.com/x" } },
  { name: "browser without url (selector only)", tool: "web_click", args: { selector: "#x" } },
  { name: "browser with no args", tool: "open_url", args: {} },
  { name: "mcp with args", tool: "mcp_foo", args: { b: 2, a: 1 } },
  { name: "mcp with no args", tool: "mcp_foo", args: {} },
  { name: "unknown tool", tool: "send_email", args: { to: "x" } },
];

describe("approval trust key: write builder vs read builder", () => {
  it("produce the SAME string for every (tool, args) pair", () => {
    const drift = [];
    for (const row of TABLE) {
      const w = writeKey(row.tool, row.args);
      const r = readKey(row.tool, row.args);
      if (w !== r) {
        drift.push(
          `${row.name}\n    tool=${JSON.stringify(row.tool)} args=${JSON.stringify(row.args)}\n` +
            `    write(buildApprovalScopeKey) = ${JSON.stringify(w)}\n` +
            `    read (_trustScopeKey)       = ${JSON.stringify(r)}`,
        );
      }
    }
    assert.equal(drift.length, 0, `write/read keys drifted:\n  ${drift.join("\n  ")}`);
  });

  it("persisted key grants the SAME call and refuses a DIFFERENT payload", () => {
    const pairs = [
      { tool: "shell_exec", a: { command: "ls -la" }, b: { command: "rm -rf ~/x" } },
      { tool: "read_file", a: { path: "~/a.txt" }, b: { path: "~/b.txt" } },
      { tool: "web_click", a: { selector: "#x" }, b: { selector: "#y" } },
      { tool: "mcp_foo", a: { a: 1 }, b: { a: 2 } },
    ];
    for (const p of pairs) {
      const persisted = [writeKey(p.tool, p.a)];
      assert.equal(
        gateAllows(p.tool, p.a, persisted),
        true,
        `the persisted key did not grant the very call it was written for: ${p.tool}`,
      );
      assert.equal(
        gateAllows(p.tool, p.b, persisted),
        false,
        `the persisted key over-granted a DIFFERENT payload: ${p.tool}`,
      );
    }
  });

  it("a BARE entry never grants a scope-required tool (over-grant direction)", () => {
    // Each payload deliberately OMITS its family's scope field: that is the exact
    // shape where the read side used to fall back to the bare tool name and the
    // bare entry then granted every payload.
    const bareCases = [
      ["shell_exec", {}],
      ["read_file", {}],
      ["web_click", { selector: "#x" }],
      ["open_url", {}],
      ["mcp_foo", {}],
    ];
    for (const [tool, args] of bareCases) {
      assert.equal(
        gateAllows(tool, args, [tool]),
        false,
        `a bare "${tool}" entry granted a scoped call (args=${JSON.stringify(args)}) — that is a blanket grant`,
      );
    }
  });

  it("a bare entry still grants a tool with no argument scope", () => {
    assert.equal(gateAllows("send_email", { to: "x" }, ["send_email"]), true);
    assert.equal(gateAllows("get_weather", { city: "Sydney" }, ["get_weather"]), true);
  });
});
