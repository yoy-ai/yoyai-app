"use strict";
/**
 * task-summary-card.js — 過程可見度系統 P1：摘要卡生成器
 * ─────────────────────────────────────────────────────────────────────────────
 * Spec: shared-knowledge/product/agent-visibility-spec-v1.md (Boss 拍板 2026-10-23)
 *
 * THREE-LAYER TRANSPARENCY — layer 1 (summary card, default view).
 * When a turn used MEANINGFUL tool work (≥3 distinct tools or ≥6 calls),
 * append a compact structured summary to the final message: what was done,
 * evidence, failures surfaced. Zero-LLM template (zero token cost).
 *
 * Data source: ActionLedger entries (tool, argsBrief, status ✅/❌, timing)
 * + turn elapsed. Future layers (P2 milestones/P3 live blocks) ride the same
 * ledger stream.
 *
 * [2026-11-18 Boss] The footer is now quiet by default:
 *   • no ❌ / ⚠️ markers — a single cross next to a count reads as "something is broken" to a user who cannot see
 *     what recovered. Failure counts stay on the card OBJECT for the detail view, never in the chat footer;
 *   • no repeated "指令×32" roll-call — consecutive steps that share a phase and tool set collapse into one line;
 *   • no "（三層透明 L2 …）" trailer on every single reply;
 *   • `level` ("off" | "summary" | "detailed") is user-configurable from Settings → Advanced (config.visibility).
 */

/** @typedef {{entries: Map<string, {tool:string,argsBrief:string,status:string,startTime:number}>}} LedgerLike */

const _TOOL_LABELS = {
  read_file: "讀取",
  save_file: "寫入",
  edit_file: "編輯",
  shell_exec: "指令",
  search_code: "搜索",
  list_directory: "目錄",
  run_tests: "測試",
  web_search: "搜尋",
  web_fetch: "網頁",
  web_navigate: "導航",
  block_run: "批次",
  git_commit: "提交",
};

function _label(tool) {
  return _TOOL_LABELS[tool] || tool;
}

/** Collect ledger entries defensively (legacy paths pass a plain object). */
function _entriesOf(ledger) {
  const entries = [];
  if (ledger && typeof ledger.entries?.values === "function") {
    for (const e of ledger.entries.values()) entries.push(e);
  }
  return entries;
}

/** Count calls and failures per tool. */
function _perToolCounts(entries, distinctTools) {
  const perTool = new Map();
  for (const e of entries) {
    const t = perTool.get(e.tool) || { n: 0, fail: 0 };
    t.n += 1;
    if (e.status === "❌") t.fail += 1;
    perTool.set(e.tool, t);
  }
  if (!perTool.size) {
    // no ledger (legacy path) — still emit a minimal card from toolsUsed
    for (const t of distinctTools) perTool.set(t, { n: 1, fail: 0 });
  }
  return perTool;
}

/** Files touched, taken from the argsBrief of write-ish tools. */
function _evidenceOf(entries, limit = 3) {
  const evidence = [];
  for (const e of entries) {
    if (!["save_file", "edit_file", "git_commit"].includes(e.tool) || !e.argsBrief) continue;
    const m = String(e.argsBrief).match(/[\w./-]+\.\w{1,4}/);
    if (m && !evidence.includes(m[0])) evidence.push(m[0]);
    if (evidence.length >= limit) break;
  }
  return evidence;
}

/**
 * Collapse consecutive milestones that share a phase and a tool set.
 * Six steps reading "指令、指令｜修改" are one fact, not six.
 * @returns {Array<{phase:string,text:string,from:string,until:string,count:number}>}
 */
function _collapseRuns(ms) {
  const runs = [];
  for (const m of ms) {
    const key = `${m.phase || ""}|${String(m.text)}`;
    const last = runs[runs.length - 1];
    if (last && last.key === key) {
      last.count += 1;
      last.until = m.time || last.until;
      continue;
    }
    runs.push({ key, phase: m.phase, text: m.text, from: m.time, until: m.time, count: 1 });
  }
  return runs;
}

/** Render the collapsed timeline; empty array when there is nothing worth showing. */
function _timelineLines(ms, limit = 5) {
  if (!Array.isArray(ms) || ms.length < 2) return [];
  const phaseLabel = { investigating: "調査", acting: "修改", thinking: "思考" };
  const runs = _collapseRuns(ms);
  const lines = ["⏱ 過程"];
  for (const r of runs.slice(0, limit)) {
    const ph = phaseLabel[r.phase] || "";
    const span = r.count > 1 ? `${r.from || ""}–${r.until || ""} ` : `${r.from || ""} `;
    const times = r.count > 1 ? ` ×${r.count}` : "";
    lines.push(`● ${span}${String(r.text).slice(0, 40)}${times}${ph ? `｜${ph}` : ""}`);
  }
  if (runs.length > limit) lines.push(`● …另外 ${runs.length - limit} 段`);
  return lines;
}

/**
 * Build the structured card + markdown footer.
 * @param {object} args
 * @param {string} [args.level] "off" (no footer), "summary" (default), "detailed" (adds collapsed timeline)
 * @returns {{card: object, markdown: string}|null} null = below threshold or level off
 */
function buildCard({
  ledger,
  toolsUsed = [],
  elapsedMs = 0,
  milestones = [],
  threshold = { tools: 3, calls: 6 },
  level = "summary",
} = {}) {
  if (level === "off") return null;

  const entries = _entriesOf(ledger);
  const distinctTools = new Set(toolsUsed);
  if (distinctTools.size < threshold.tools && entries.length < threshold.calls) return null;

  const perTool = _perToolCounts(entries, distinctTools);
  const totalCalls = [...perTool.values()].reduce((a, b) => a + b.n, 0);
  const failures = [...perTool.values()].reduce((a, b) => a + b.fail, 0);
  const secs = elapsedMs > 0 ? Math.max(1, Math.round(elapsedMs / 1000)) : null;
  const evidence = _evidenceOf(entries);

  // No failure markers in the footer: the count lives on the card object for the detail view.
  const toolLine = [...perTool.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 5)
    .map(([t, c]) => `${_label(t)}×${c.n}`)
    .join(" · ");

  const card = {
    type: "task_summary",
    v: 1,
    totalCalls,
    distinctTools: perTool.size,
    failures,
    elapsedSecs: secs,
    tools: Object.fromEntries(perTool),
    evidence,
  };

  const lines = [`📋 ${totalCalls} 個動作 · ${perTool.size} 個工具${secs ? ` · ${secs}s` : ""}`, toolLine];
  if (evidence.length) lines.push(`📄 ${evidence.join(" · ")}`);
  if (level === "detailed") lines.push(..._timelineLines(milestones));

  const markdown = "\n\n---\n" + lines.join("\n");
  return { card, markdown };
}

/**
 * P2: milestone record from a finished step (step boundary = natural segment).
 * Zero-LLM template; feeds renderer timeline via "stream-step" IPC +
 * taskCard.milestones for post-hoc replay.
 */
function buildMilestone(step, elapsedMs = 0) {
  const tools = Array.isArray(step.toolsUsed) ? step.toolsUsed : [];
  const time = new Date().toLocaleTimeString("zh-HK", { hour: "2-digit", minute: "2-digit", hour12: false });
  const base = {
    stepNumber: step.stepNumber || 0,
    time,
    tools,
    tokens: step.tokens || 0,
    elapsedSecs: Math.round(elapsedMs / 1000),
  };
  if (!tools.length) {
    base.text = `思路整理 · ${base.tokens} tok`;
    base.phase = "thinking";
    return base;
  }
  base.text = tools.map(_label).join("、");
  base.phase = tools.some((t) => ["save_file", "edit_file", "git_commit", "shell_exec"].includes(t))
    ? "acting"
    : "investigating";
  return base;
}

module.exports = { buildCard, buildMilestone };
