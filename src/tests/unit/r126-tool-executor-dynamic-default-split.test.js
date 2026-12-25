// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched executor-prelude-family.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched executor-prelude-family.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * r126 — tool-executor.js dynamic default arm split + SWITCH SEAL pin
 * [AME C520, 2026-11-01]
 *
 * The FINAL inline block of the _executeToolCore main switch (the default:
 * arm — MCP Manager dispatch (no mcpPlugins gate since 2026-12-19), dynamic-registry AppControl
 * dispatch gated by appControl, and the not-implemented fallback) moved out
 * of tool-executor.js into tool-handlers/executor-dynamic-default.js.
 *
 * With this cut every arm of the main switch is a thin delegator or a small
 * action-guard router — the switch is SEALED. G8 enforces that structurally.
 *
 * Deps contract: ZERO module-scope captures; logger resolved via lazy
 * call-time require inside the method (r121 idiom), everything else is
 * instance/global live state.
 *
 * Gates:
 *   G1  mixin method body embeds the pre-split default-arm text BYTE-EXACT
 *       (zero substitutions; the only additions wrap around it — the method
 *       header and the local logger line)
 *   G2  default: label stays in the main file dispatch as a thin delegator
 *   G3  mixin require + apply wired in TE
 *   G4a runtime apply: prototype method exists on ToolExecutor
 *   G4b hermetic behaviour: MCP-present+blocked / registry-present+blocked /
 *       absent-everything fallback — zero I/O, global stubbed and restored
 *   G5  band literals left the main file (exact post-split counts; the
 *       perm-gate fast path keeps its own appControl block — C520 scope note)
 *   G6  deps: mixin module scope has NOTHING but the function + exports
 *   G7  TE byte band — post-split size stays split (anti-regrowth)
 *   G8  SWITCH SEAL: inside the main switch every case body <= 6 lines
 *       (thin delegators + action guards only — no family may return inline)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..", "..");
const TE = path.join(REPO, "src", "tool-executor.js");
const MIXIN = path.join(REPO, "src", "tool-handlers", "executor-dynamic-default.js");
const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");

// [re-anchor 2026-12-19] G1 used to compare the mixin arm byte-exact against
// backups/tool-executor.js.pre-c520-default-20261101.bak — but backups/ is NOT
// tracked by git, so the pin was silently SKIPPED on CI (testBak) and only ever
// ran on dev machines. Two things then drifted it: the arm moved one indent
// level shallower into the mixin method (C520), and commit 3eacb693c removed
// the mcpPlugins gate (2026-12-19, MCP always on). G1 now pins the arm against
// a CHECKED-IN fixture so the guard runs everywhere and keeps its teeth.
const ARM_FIXTURE = path.join(__dirname, "..", "fixtures", "r126-default-arm-20261219.txt");

// Arm markers in the mixin (4-space indent: the arm body lives inside the
// _caseDynamicDefault method, one level shallower than the pre-split switch).
const ARM_HEAD = "    // \u2500\u2500 MCP: check MCP Manager for external tools";
const ARM_TAIL = "    return { success: false, error: `Tool not implemented: ${toolName}` };";

function sliceArm(src) {
  const i = src.indexOf("\n" + ARM_HEAD);
  if (i < 0) return null;
  const start = i + 1;
  const j = src.indexOf("\n" + ARM_TAIL, start);
  if (j < 0) return null;
  return src.slice(start, j + 1 + ARM_TAIL.length);
}

// \u2500\u2500 G1: byte-identity of the moved arm (checked-in fixture) \u2500\u2500
test("G1: mixin default arm matches the checked-in fixture byte-exact (zero substitutions)", () => {
  const armMix = sliceArm(mixin);
  const armFixture = fs.readFileSync(ARM_FIXTURE, "utf8");
  expect(armMix).toBeTruthy();
  expect(armMix).toBe(armFixture); // zero substitutions permitted
  expect(armMix.includes("mcpPlugins")).toBe(false); // gate removed 2026-12-19 (3eacb693c)
});

// \u2500\u2500 G2: dispatch parity \u2500\u2500
test("G2: default label + thin delegator intact in main switch", () => {
  expect(te.includes("      default:")).toBe(true);
  expect(te.includes("return await this._caseDynamicDefault(toolName, args);")).toBe(true);
});

// \u2500\u2500 G3: wiring \u2500\u2500
test("G3: mixin required + applied in TE", () => {
  expect(te.includes('require("./tool-handlers/executor-dynamic-default")')).toBe(true);
  expect(te.includes("applyDynamicDefaultFamily(ToolExecutor);")).toBe(true);
  expect(mixin.includes("module.exports = { applyDynamicDefaultFamily };")).toBe(true);
});

// \u2500\u2500 G4a: runtime apply \u2500\u2500
test("G4a: mixin applies at runtime \u2014 prototype method exists", () => {
  const { ToolExecutor } = require(TE);
  const { applyDynamicDefaultFamily } = require(MIXIN);
  class Host {}
  applyDynamicDefaultFamily(Host);
  expect(typeof Host.prototype._caseDynamicDefault).toBe("function");
  expect(typeof ToolExecutor.prototype._caseDynamicDefault).toBe("function");
});

// \u2500\u2500 G4b: hermetic behaviour (globals stubbed + restored) \u2500\u2500
test("G4b: gated dispatch + fallback hermetic", async () => {
  const { applyDynamicDefaultFamily } = require(MIXIN);
  class Host {}
  applyDynamicDefaultFamily(Host);
  const inst = Object.create(Host.prototype);

  // 1. MCP tool present → dispatch passes straight through. The separate
  //    mcpPlugins security flag was removed 2026-12-19 (Boss directive) —
  //    per-server on/off lives in Extensions; Safe Mode still hides every
  //    MCP tool upstream via SAFE_MODE_TOOLS.
  const prev = global.mcpManager;
  global.mcpManager = { hasTool: () => true, executeTool: async (n, a) => ({ success: true, via: "mcp-direct", n }) };
  try {
    inst.checkSecurity = () => false; // no grant needed any more
    const direct = await inst._caseDynamicDefault("mcp_x", {});
    expect(direct.success).toBe(true);
    expect(direct.via).toBe("mcp-direct");

    // 2. MCP absent, registry present, appControl BLOCKED
    global.mcpManager = undefined;
    inst._dynamicRegistry = { has: () => true, execute: async () => ({ success: true }) };
    const blocked2 = await inst._caseDynamicDefault("app_x", {});
    expect(blocked2.success).toBe(false);
    expect(blocked2.blocked).toBe(true);
    expect(blocked2.error).toContain("App Control is disabled");

    // 3. MCP allowed through
    global.mcpManager = { hasTool: () => true, executeTool: async (n, a) => ({ success: true, via: "mcp", n }) };
    inst.checkSecurity = () => true;
    const ok = await inst._caseDynamicDefault("mcp_x", { q: 1 });
    expect(ok.success).toBe(true);
    expect(ok.via).toBe("mcp");

    // 4. nothing present \u2014 fallback
    global.mcpManager = undefined;
    delete inst._dynamicRegistry;
    const dflt = await inst._caseDynamicDefault("nope", {});
    expect(dflt.success).toBe(false);
    expect(dflt.error).toBe("Tool not implemented: nope");
  } finally {
    global.mcpManager = prev;
  }
});

// \u2500\u2500 G5: band literals left the main file (exact post-split counts) \u2500\u2500
test("G5: default-arm literals gone from TE (perm-gate keeps its own block)", () => {
  expect((te.match(/MCP plugins are disabled/g) || []).length).toBe(0);
  expect((te.match(/Tool not implemented/g) || []).length).toBe(0);
  expect((te.match(/AppControl dispatch \(switch default\)/g) || []).length).toBe(0);
  // the perm-gate fast path (pre-switch) keeps exactly one appControl block
  // [AME C554] the perm-gate fast path moved verbatim with the prelude band into
  // tool-handlers/executor-prelude-family.js — pin follows the code (C510 convention).
  expect((te.match(/App Control is disabled/g) || []).length).toBe(0);
  expect((te.match(/AppControl dispatch \(perm-gate\)/g) || []).length).toBe(0);
  const preludeSrc = fs.readFileSync(path.join(REPO, "src/tool-handlers/executor-prelude-family.js"), "utf8");
  expect((preludeSrc.match(/App Control is disabled/g) || []).length).toBe(1);
  expect((preludeSrc.match(/AppControl dispatch \(perm-gate\)/g) || []).length).toBe(1);
});

// \u2500\u2500 G6: deps contract \u2500\u2500
test("G6: zero module-scope captures \u2014 module top has only function + exports", () => {
  const body = mixin
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*"));
  const topLevel = body.filter((l) => /^(const|let|var|class|require\()/.test(l));
  // the only top-level statements allowed: module.exports assignment
  expect(topLevel.filter((l) => !l.startsWith("module.exports")).length).toBe(0);
  expect(mixin.includes('require("../runtime/logger")')).toBe(true); // lazy, inside method body
  const reqIdx = mixin.indexOf('require("../runtime/logger")');
  const fnIdx = mixin.indexOf("ToolExecutor.prototype._caseDynamicDefault = async function");
  expect(fnIdx).toBeGreaterThan(-1);
  expect(reqIdx).toBeGreaterThan(fnIdx); // require sits INSIDE the method, not at module scope
});

// \u2500\u2500 G7: TE byte band \u2500\u2500
test("G7: TE byte band \u2014 stays split (< 59,200B)", () => {
  expect(Buffer.byteLength(te)).toBeLessThan(59200);
  // [AME C554] sanity floor re-anchored: the 443-line _executeToolCore prelude
  // band moved verbatim to executor-prelude-family.js (TE 60,163B -> ~41.4KB).
  // [AME C748 re-anchor] the 2026-11-05 dispatcher dedup gates moved byte-parity
  // to tool-handlers/executor-deliverable-dedup.js (TE ~34.5KB -> 32.7KB); the
  // dedup family is still wired into the main switch (r126 G8 + g2-gate-coverage).
  expect(Buffer.byteLength(te)).toBeGreaterThan(30000) /* [C752] sync-bidi 2ea8b4cf3 TE 30,722B; was 32000 */;
});

// \u2500\u2500 G8: SWITCH SEAL \u2014 the structural end-state of the C5-C campaign \u2500\u2500
test("G8: main switch SEALED \u2014 no case body longer than 6 lines", () => {
  const lines = te.split("\n");
  const swIdx = lines.findIndex((l) => /switch \(toolName\) \{/.test(l));
  expect(swIdx).toBeGreaterThan(-1);
  // collect case labels + default until the switch closes (first "    }" at switch depth)
  const marks = [];
  let closeIdx = -1;
  for (let i = swIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*case\s+"[^"]+"\s*:/.test(l) || /^\s*default\s*:/.test(l)) {
      marks.push({ line: i, label: (l.match(/"([^"]+)"/) || [, "default"])[1] });
    }
    if (/^    \}/.test(l)) {
      closeIdx = i;
      break;
    } // switch close at this indent
  }
  expect(closeIdx).toBeGreaterThan(-1); // found the real switch close
  expect(marks.length).toBeGreaterThan(100); // the full fleet is still here
  // [C602 fix] The seal is about LOGIC in the switch, not about row count: a pure
  // action-router arm (blank / comment / `[if (args.x === "...")] return await this._y(...)`)
  // is still a thin delegator no matter how many routes it lists. manage_schedule grew
  // from 5 to 7 rows when the merged scheduler stack added the `idle` route.
  const isRouterRow = (l) =>
    /^\s*(\/\/|\*|\/\*)/.test(l) ||
    l.trim() === "" ||
    /^\s*(if \(.*\) )?return (await )?this\.[A-Za-z_]+(\(.*\))?;?\s*$/.test(l);
  const fat = [];
  for (let m = 0; m < marks.length; m++) {
    const end = m + 1 < marks.length ? marks[m + 1].line : closeIdx;
    const body = lines.slice(marks[m].line + 1, end);
    const logic = body.filter((l) => !isRouterRow(l)).length;
    if (logic > 6) fat.push(marks[m].label + ":" + logic + "L(logic)");
  }
  expect(fat).toEqual([]); // every arm is thin \u2014 the switch is sealed
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-handlers/executor-prelude-family.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.
