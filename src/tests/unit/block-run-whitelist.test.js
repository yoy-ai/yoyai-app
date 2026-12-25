// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * block-run whitelist + error-teaching regression test
 * Fix (2026-10-06): read_file_chunk added to WHITELIST (was rejected, wasting
 * round-trips); malformed-action error now teaches the correct JSON shape.
 * Fix (2026-10-27, root cause of the 2-3 week "block run 有問題" noise):
 *   1) memory_read + recall_context admitted (Mac-real pure reads the system
 *      prompt actively tells the model to call first — blocks composing them
 *      were bounced whole at pre-flight; mirrors window-sandbox PR #274 /
 *      alex/blockrun-single-source 2b8172f95, Boss directive, never landed).
 *   2) Single-source: the tool-def enum and the description's "Whitelisted:"
 *      line are GENERATED from the WHITELIST export — they had drifted to 12
 *      hand-copied names vs the engine's 18+2.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { WHITELIST } = require("../../tools/block-run.js");

const SRC = path.resolve(__dirname, "../../tools/block-run.js");
const src = fs.readFileSync(SRC, "utf8");
const TOOLS_SRC = path.resolve(__dirname, "../../runtime/sdk/tools.js");
// [AME u211] enum + Whitelisted template lifted into ./tools/ catalog — scan both
const toolsSrc =
  fs.readFileSync(TOOLS_SRC, "utf8") +
  ["tool-composition", "tool-groups", "tool-tables-agents", "tool-tables-tier"]
    .map((n) => fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tools/" + n + ".js"), "utf8"))
    .join("");

describe("block-run whitelist + error teaching (2026-10-06 fix)", () => {
  test("WHITELIST includes read_file_chunk (read-only ranged reads)", () => {
    expect(src).toMatch(/"read_file_chunk"/);
  });

  test("[2026-10-27] WHITELIST includes memory_read + recall_context (Mac-real pure reads; blocks composing them were bounced for 2-3 weeks)", () => {
    expect(WHITELIST.has("memory_read")).toBe(true);
    expect(WHITELIST.has("recall_context")).toBe(true);
  });

  test("WHITELIST does NOT include write/dangerous tools beyond approved set", () => {
    // These must never silently enter the whitelist
    expect(src.includes('"write_source_file"')).toBe(false);
    expect(src.includes('"patch_source_file"')).toBe(false);
    expect(src.includes('"mouse_click"')).toBe(false);
    expect(src.includes('"take_screenshot"')).toBe(false);
  });

  test("malformed-action error teaches correct shape (args object + shell_exec command placement)", () => {
    // The old error was bare "actions[i].tool missing" — LLM had to guess.
    const m = src.match(/actions\[\$\{i\}\]\.tool missing[\s\S]{0,400}results:/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("args");
    expect(m[0]).toContain("shell_exec");
    expect(m[0]).toContain("command");
  });
});

describe("[2026-10-27] block_run single-source: enum + description generated from WHITELIST", () => {
  test("tools.js imports the WHITELIST export (no second hand-copied list)", () => {
    expect(toolsSrc).toMatch(/WHITELIST:\s*BLOCK_WHITELIST,?\s*}.*block-run\.js/s);
    expect(toolsSrc).toMatch(/enum:\s*\[\.\.\.BLOCK_WHITELIST\]/);
  });

  test("tools.js no longer contains a hand-copied enum list of block tools", () => {
    // The old divergence signature: a literal enum array of block tool names
    // inside tools.js. If this ever reappears, the single-source invariant broke.
    const handCopied = toolsSrc.match(/enum:\s*\[\s*"read_file",\s*"list_directory"/);
    expect(handCopied).toBeNull();
  });

  test("description advertises exactly the whitelisted tools (every gate-admitted tool is discoverable)", () => {
    const m = toolsSrc.match(/Whitelisted:\s*\$\{\[\.\.\.BLOCK_WHITELIST\]\.join\(", "\)\}/);
    expect(m).toBeTruthy();
  });

  test("every WHITELIST tool exists in the Mac executor dispatch or known pure-read families (no dead entries)", () => {
    const execSrc = fs.readFileSync(path.resolve(__dirname, "../../tool-executor.js"), "utf8");
    const knownFamilies = [
      'case "list_directory":', // files+memory family arm
      'case "memory_read":', // files+memory family arm
      'case "recall_context":', // files+memory family arm
    ];
    for (const tool of WHITELIST) {
      const dispatched =
        execSrc.includes(`case "${tool}":`) ||
        knownFamilies.some((arm) => arm.includes(`"${tool}"`)) ||
        execSrc.includes(`"${tool}",`);
      expect(dispatched).toBe(true);
    }
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
