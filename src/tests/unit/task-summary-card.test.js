"use strict";
/**
 * Task summary card tests (過程可見度 P1, 2026-10-23)
 * Spec: shared-knowledge/product/agent-visibility-spec-v1.md
 * Contract: threshold gate (no card for trivial turns); per-tool counts with
 * failure marks; evidence extraction from write-ish argsBrief; elapsed line;
 * markdown compact format; legacy path (no ledger) still emits minimal card.
 */
const { buildCard } = require("../../runtime/sdk/task-summary-card");
const { buildTaskSummaryCard } = require("../../runtime/sdk/task-summary-card-runner");

function ledgerWith(rows) {
  const entries = new Map();
  rows.forEach(([tool, argsBrief, status], i) => {
    entries.set(`tc_${i}`, { tool, argsBrief, status, startTime: Date.now() });
  });
  return { entries };
}

describe("task-summary-card (P1 — 摘要卡生成器)", () => {
  test("below threshold (2 tools, 3 calls) → null (簡單對話零噪音)", () => {
    const r = buildCard({
      ledger: ledgerWith([
        ["read_file", "/a.md", "✅"],
        ["read_file", "/b.md", "✅"],
        ["search_code", "pattern", "✅"],
      ]),
      toolsUsed: ["read_file", "search_code"],
    });
    expect(r).toBeNull();
  });

  test(">=3 distinct tools → card with counts, evidence, elapsed", () => {
    const r = buildCard({
      ledger: ledgerWith([
        ["read_file", "/tmp/x.md", "✅"],
        ["search_code", "tab-governor", "✅"],
        ["save_file", '{"path":"src/tools/tab-governor.js","content":"..."}', "✅"],
        ["run_tests", "vitest", "✅"],
      ]),
      toolsUsed: ["read_file", "search_code", "save_file", "run_tests"],
      elapsedMs: 42000,
    });
    expect(r.card.type).toBe("task_summary");
    expect(r.card.totalCalls).toBe(4);
    expect(r.card.distinctTools).toBe(4);
    expect(r.card.elapsedSecs).toBe(42);
    expect(r.card.evidence.some((e) => e.includes("tab-governor.js"))).toBe(true);
    // [2026-11-18 Boss] the header is counts-only now; "任務摘要" was repeated on every single turn.
    expect(r.markdown).toContain("📋 4 個動作 · 4 個工具");
    expect(r.markdown).toContain("42s");
    expect(r.markdown).toContain("tab-governor.js");
  });

  test("failures are counted on the card but NOT marked in the footer", () => {
    const r = buildCard({
      ledger: ledgerWith([
        ["shell_exec", "npm test", "❌"],
        ["shell_exec", "npm test", "✅"],
        ["shell_exec", "git status", "✅"],
        ["read_file", "/x", "✅"],
        ["save_file", '{"path":"y.js"}', "✅"],
        ["run_tests", "vitest", "✅"],
      ]),
      toolsUsed: ["shell_exec", "read_file", "save_file", "run_tests"],
      elapsedMs: 5000,
    });
    // [2026-11-18 Boss] "有幾多個 fail 咗一個交叉…個 user 好擔心". The count is still recorded and available to the
    // detail view (r.card.failures), but the chat footer never prints ❌ or ⚠️ for it.
    expect(r.card.failures).toBe(1);
    expect(r.markdown).not.toContain("❌");
    expect(r.markdown).not.toContain("⚠️");
    expect(r.markdown).toContain("指令×3");
  });

  test("legacy path (no ledger entries but 3+ toolsUsed) → minimal card", () => {
    const r = buildCard({ ledger: { entries: new Map() }, toolsUsed: ["read_file", "edit_file", "git_commit"] });
    expect(r).not.toBeNull();
    expect(r.card.totalCalls).toBe(3);
  });

  test("markdown is compact (<=5 lines body) — no noise", () => {
    const r = buildCard({
      ledger: ledgerWith(Array.from({ length: 12 }, (_, i) => ["shell_exec", `cmd${i}`, i % 5 ? "✅" : "❌"])),
      toolsUsed: ["shell_exec", "read_file", "save_file"],
      elapsedMs: 90000,
    });
    const body = r.markdown.split("\n").filter((l) => l.trim() && !l.startsWith("---"));
    expect(body.length).toBeLessThanOrEqual(5);
    // only top-5 tools shown
    expect(r.markdown).not.toContain("×7");
  });

  test("level off → no footer at all", () => {
    const r = buildCard({
      ledger: ledgerWith([
        ["read_file", "/a", "✅"],
        ["search_code", "x", "✅"],
        ["save_file", '{"path":"b.js"}', "✅"],
      ]),
      toolsUsed: ["read_file", "search_code", "save_file"],
      elapsedMs: 3000,
      level: "off",
    });
    expect(r).toBeNull();
  });

  test("detailed level collapses identical consecutive steps into one line", () => {
    const steps = Array.from({ length: 6 }, (_, i) => ({
      time: `10:1${i}`,
      phase: "acting",
      text: "指令、指令",
    }));
    const r = buildCard({
      // six calls clears the >=6-call threshold (a single tool with 3 calls is deliberately below it)
      ledger: ledgerWith(Array.from({ length: 6 }, (_, i) => ["shell_exec", `cmd${i}`, "✅"])),
      toolsUsed: ["shell_exec"],
      elapsedMs: 6000,
      milestones: steps,
      level: "detailed",
    });
    expect(r.markdown).toContain("⏱ 過程");
    // six identical steps are ONE line with a ×6 count, not six lines
    expect(r.markdown).toMatch(/指令、指令 ×6/);
    // one bullet, not six: the collapsed line carries the span "10:10–10:15", so count bullets not timestamps
    const bullets = r.markdown.split("\n").filter((l) => l.trim().startsWith("●"));
    expect(bullets.length).toBe(1);
    // and the old transparency trailer is gone
    expect(r.markdown).not.toContain("三層透明");
  });
});

describe("task-summary-card — visibility setting (Settings → Advanced)", () => {
  // [2026-11-18 Boss] The footer verbosity is user-configurable; config.visibility is the key the Advanced select writes
  // and the runner reads. If this mapping drifts, the control silently stops doing anything.
  const heavy = () => ({
    ledger: {
      entries: new Map(
        Array.from({ length: 6 }, (_, i) => [`k${i}`, { tool: "shell_exec", argsBrief: `cmd${i}`, status: "✅" }]),
      ),
    },
    toolsUsed: ["shell_exec", "read_file", "save_file"],
    elapsedMs: 9000,
    milestones: Array.from({ length: 4 }, (_, i) => ({ time: `10:1${i}`, phase: "acting", text: "指令" })),
  });

  test("summary-off → no markdown at all", () => {
    const r = buildTaskSummaryCard({ ...heavy(), visibility: "summary-off" });
    // level "off" means buildCard emits nothing, so the runner returns null and the caller appends nothing
    expect(r).toBeNull();
  });

  test("default (unset) → counts line, no timeline", () => {
    const r = buildTaskSummaryCard({ ...heavy(), visibility: undefined });
    expect(r.markdown).toContain("個動作");
    expect(r.markdown).not.toContain("⏱ 過程");
  });

  test("summary-detailed → counts line plus collapsed timeline", () => {
    const r = buildTaskSummaryCard({ ...heavy(), visibility: "summary-detailed" });
    expect(r.markdown).toContain("⏱ 過程");
    expect(r.markdown).toContain("×4");
  });
});
