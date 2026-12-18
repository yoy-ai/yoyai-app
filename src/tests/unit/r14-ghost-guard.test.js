/**
 * R14 — Ghost tool guard: schema↔dispatch 對賬
 * 契約: tools.js 暴露俾 LLM 嘅每個 execTool("x") 必須喺 executor dispatch 有 case
 *       （或者 MCP/AppControl dynamic registry 運行時存在）
 * 防回歸: 再有工具「schema 有、dispatch 冇」即刻紅燈
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const toolsSrc =
  fs.readFileSync(path.join(REPO, "runtime/sdk/tools.js"), "utf8") +
  // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
  // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
  // AME Cycle 6: defs split out; Cycle 15: defs split into 7 family packs — concat all
  fs.readFileSync(path.join(REPO, "runtime/sdk/tool-defs.js"), "utf8") +
  ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"]
    .map((n) => fs.readFileSync(path.join(REPO, "runtime/sdk/tool-defs-" + n + ".js"), "utf8"))
    .join("");
const execSrc =
  fs.readFileSync(path.join(REPO, "tool-executor.js"), "utf8") +
  // [AME C520] default arm lifted to executor-dynamic-default.js — the fallback
  // literal (and gated MCP/AppControl dispatch) lives in the mixin now; concat
  // keeps this source-level guard covering the whole dispatch chain.
  fs.readFileSync(path.join(REPO, "tool-handlers", "executor-dynamic-default.js"), "utf8");

// 抽 tools.js 所有 execTool 調用
const calls = new Set();
for (const m of toolsSrc.matchAll(/execTool\(\s*"([a-z_][a-z0-9_]*)"/g)) calls.add(m[1]);

// 抽 executor dispatch cases
const cases = new Set();
for (const m of execSrc.matchAll(/case "([a-z_][a-z0-9_]*)":/g)) cases.add(m[1]);

describe("R14 ghost-tool guard", () => {
  test("GHOST-GUARD: every LLM-exposed tool has a dispatch case", () => {
    const ghosts = [...calls].filter((c) => !cases.has(c));
    expect(ghosts).toEqual([]); // 空陣列 = 零幽靈
  });

  test("FIX1: search_failures now dispatched (was ghost)", () => {
    expect(cases.has("search_failures")).toBe(true);
    expect(calls.has("search_failures")).toBe(true);
  });

  test("FIX2: edit_image_gimp corpse removed from tools.js", () => {
    expect(toolsSrc.includes("editImageGimp")).toBe(false);
    expect(toolsSrc.includes("edit_image_gimp")).toBe(false);
  });

  test("executor default: unknown tool returns explicit failure (no silent success)", () => {
    expect(execSrc).toContain("Tool not implemented: \${toolName}");
  });
});
