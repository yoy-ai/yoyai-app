// [re-anchor 2026-12-25 brian] desktop_verify added to permissionMap (desktopAutomation) in executor-prelude-family.js — all switch cases routable again.
// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js, executor-prelude-family.js, tool-enabled-set.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js + executor-prelude-family.js + tool-enabled-set.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
// fleet-tool-gate.test.js — fleet-audit 2026-10-24
//
// WHY: the W4 governance wave (2026-10-23) shipped tool definitions
// (tools.js + tool-defs-governance.js), executor switch cases, and
// enabled-set entries for browser_tab_arbitrate / browser_identity /
// safari_control / firefox_control — but MISSED the permission dispatch
// tables. Every call fell through to "Unknown tool: browser_tab_arbitrate"
// (57 failures in 14h across Brian/GraceRoy/HugoDay; read_attachment added
// 5 more of the same class).
//
// Contract under test: EVERY tool advertised to the model (enabled-set)
// must be dispatchable by the executor — i.e. appear in permissionMap,
// noPermRequired, the dynamic registry, or an early alias. A tool that is
// advertised but cannot dispatch is worse than a missing tool: the model
// wastes turns calling it and DNA lessons record the failures.

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
// [AME C499] executeTool family -> executor-execute-family.js — concatenate so this guard keeps auditing it (C484 precedent).
// [AME C554] _executeToolCore prelude band (permissionMap + noPermRequired + coreTools) moved
// verbatim to executor-prelude-family.js — concatenate it too so this audit keeps seeing it.
const SRC =
  fs.readFileSync(path.join(REPO, "src/tool-executor.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(REPO, "src/tool-handlers/executor-execute-family.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(REPO, "src/tool-handlers/executor-prelude-family.js"), "utf8");
// [AME C484] getEnabledToolDefinitions extracted to tool-handlers/tool-enabled-set.js.
// enabled-set additions now live there — concatenate so this guard keeps auditing them.
const SRC_ENABLED = SRC + "\n" + fs.readFileSync(path.join(REPO, "src/tool-handlers/tool-enabled-set.js"), "utf8");

/** Extract the enabled-set additions from getEnabledToolDefinitions. */
function extractEnabledToolNames(SRC_TEXT = SRC_ENABLED) {
  // two shapes in this file: enabled.add("x") and [ ... ].forEach(t => enabled.add(t))
  const adds = [];
  const re = /enabled\.add\(\s*"([a-z0-9_]+)"\s*\)|\[([^\]]*?)\]\.forEach\(/gs;
  let m;
  while ((m = re.exec(SRC))) {
    if (m[1]) adds.push(m[1]);
    else if (m[2]) {
      for (const t of m[2].match(/"([a-z0-9_]+)"/g) || []) adds.push(t.slice(1, -1));
    }
  }
  return adds;
}

/**
 * SINGLE OWNER for "read the literal tables the executor gate consults".
 *
 * WHY THIS REPLACED THREE COPIES: each copy hard-coded TWO shapes that were
 * never part of the contract — a quoted key (`"x":`) and an exact 8-space
 * indent (`^\s{8}`). When the permission band was lifted verbatim into
 * executor-prelude-family.js::_preludePermissionGate (row 162, CC68->sub-30),
 * every key gained a level of indent and lost its quotes. All three readers
 * silently returned 0 entries, so this guard reported 60 phantom
 * "unroutable" tools while every real tool was still routable. A pin that
 * fails on re-indentation measures formatting, not routing.
 *
 * Now: the block is fenced by its anchor + terminator, and the inside is
 * shape-agnostic (`x:` or `"x":`, any indentation). Real drift still reds —
 * a deleted permissionMap key, a new switch case with no bucket, or a
 * renamed table (anchor missing => empty block => guard reds loudly).
 */
function extractBlock(anchor, terminator) {
  const i = SRC.indexOf(anchor);
  if (i < 0) return "";
  const j = SRC.indexOf(terminator, i + anchor.length);
  return j < 0 ? "" : SRC.slice(i + anchor.length, j);
}

/** Keys of an object-literal block: `x:` or `"x":`, any indentation. */
function extractObjectKeys(block) {
  return [...block.matchAll(/^\s*"?([a-z0-9_]+)"?\s*:/gm)].map((m) => m[1]);
}

/** Members of a Set-literal block: "x" string literals, any indentation. */
function extractSetMembers(block) {
  return [...block.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
}

/** permissionMap keys (the gated bucket). */
function extractPermissionMapKeys() {
  return extractObjectKeys(extractBlock("const permissionMap = {", "};"));
}

/** coreTools keys (third bucket — always-available agent tools). */
function extractCoreToolsKeys() {
  return extractSetMembers(extractBlock("const coreTools = new Set([", "]);"));
}

/** Extract noPermRequired keys. */
function extractNoPermKeys() {
  return extractSetMembers(extractBlock("const noPermRequired = new Set([", "]);"));
}

describe("fleet audit 2026-10-24 — advertised tools must dispatch", () => {
  test("the 5 fleet-burned names are all dispatchable now", () => {
    const perm = new Set(extractPermissionMapKeys());
    const noPerm = new Set(extractNoPermKeys());
    for (const t of [
      "browser_tab_arbitrate", // noPermRequired (read-only consult)
      "browser_identity", // noPermRequired (read-only consult)
      "safari_control", // permissionMap: browserControl
      "firefox_control", // permissionMap: browserControl
      "read_attachment", // noPermRequired (guardrail-safe path)
    ]) {
      expect(perm.has(t) || noPerm.has(t)).toBe(true);
    }
  });

  test("every executor switch case can pass the gate (the W4 class of bug)", () => {
    // Contract: any tool with a `case "x":` handler in the executor switch
    // must be reachable — present in permissionMap or noPermRequired (MCP and
    // dynamic-registry tools arrive via default:, not cases, so they're out).
    const perm = new Set(extractPermissionMapKeys());
    const noPerm = new Set(extractNoPermKeys());
    const core = new Set(extractCoreToolsKeys());
    // find the main dispatch switch: from first `switch (toolName)` to the MCP default
    const si = SRC.indexOf("switch (toolName)");
    const di = SRC.indexOf("// ── MCP: check MCP Manager", si);
    const zone = SRC.slice(si, di > 0 ? di : si + 60000);
    const cases = [...zone.matchAll(/case\s+"([a-z0-9_]+)"/g)].map((m) => m[1]);
    expect(cases.length).toBeGreaterThan(140); // sanity: we found the big switch
    const earlyAlias = new Set(["shell_command"]); // normalized before the gate
    const unroutable = [...new Set(cases)].filter(
      (t) => !perm.has(t) && !noPerm.has(t) && !core.has(t) && !earlyAlias.has(t),
    );
    expect(unroutable).toEqual([]);
  });

  // [PR #5123, 2026-12-13, Grace] REAL re-anchor, not a false positive: this guard
  // caught a genuine W4-class bug — browser_site_consent shipped a switch case but was
  // in no routing bucket, so every call would have fallen through to "Unknown tool".
  // Pinned here so the consent tool can never regress to unroutable.
  test("browser_site_consent is routable (W4 class regression pin)", () => {
    const perm = new Set(extractPermissionMapKeys());
    const noPerm = new Set(extractNoPermKeys());
    const core = new Set(extractCoreToolsKeys());
    const t = "browser_site_consent";
    expect(perm.has(t) || noPerm.has(t) || core.has(t)).toBe(true);
  });

  test("shell_command alias normalizes before the gate", () => {
    // [AME C499] alias lives in executor-execute-family.js (executeTool wrapper);
    // the permission gate lives in tool-executor.js (_executeToolCore). Runtime
    // order is preserved: executeTool (mixin) aliases, then dispatches into the
    // core, where the gate is consulted — so pin the chain, not concat indexes.
    const MIXIN = fs.readFileSync(path.join(REPO, "src/tool-handlers/executor-execute-family.js"), "utf8");
    const HOST = fs.readFileSync(path.join(REPO, "src/tool-executor.js"), "utf8");
    const i = MIXIN.indexOf('if (toolName === "shell_command") toolName = "shell_exec";');
    expect(i).toBeGreaterThan(-1);
    // alias must precede the core dispatch call inside the same wrapper
    const coreCall = MIXIN.indexOf("this._executeToolCore(toolName, args)");
    expect(coreCall).toBeGreaterThan(i);
    // and the permission gate must still be consulted — [AME C554] the band
    // moved verbatim to executor-prelude-family.js; pin follows the code.
    const PRELUDE_MIXIN = fs.readFileSync(path.join(REPO, "src/tool-handlers/executor-prelude-family.js"), "utf8");
    const gate = Math.max(HOST.indexOf("const permissionMap = {"), PRELUDE_MIXIN.indexOf("const permissionMap = {"));
    expect(gate).toBeGreaterThan(-1);
  });
});

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
