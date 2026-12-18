#!/usr/bin/env node
// stage-stats.cjs — [AME C69] P3 speed measurement reporter
// [C141] pct/seg/fmt + JSONL enumeration deduped into src/ai/stage-stats-lib.js
// (single implementation, required here); CLI keeps arg parsing, its 4
// reporter-specific segments (preLLM win / memT / lessT / saved+TTFT) + output.
// Aggregates ~/yoyai/qa/token-stats/*.jsonl stage clocks into segment stats.
// Usage: node scripts/stage-stats.cjs [daysBack=3] [--file /path/to.jsonl]
// Segments per row (when stages present):
//   preLLM window = preLLM - agentStart        (own-cost window before LLM)
//   recall win    = recallDone - recallStart   (parallel window, C66+)
//   memT (cf)     = memDone - recallStart      (memory arm, C69+ — serial counterfactual part 1)
//   lessT (cf)    = lessDone - recallStart     (lesson arm, C69+ — serial counterfactual part 2)
//   gs win        = gsDone - gsStart           (GS arm, C67+, only when gate fires)
//   serial (cf)   = memT + lessT               (what C65- sequential code would have paid*)
//   parallel win  = recallDone - recallStart   (what C66+ actually pays)
//   saved         = serial - parallel          (per-turn C66 savings, self-carried since C69)
//   TTFT          = llmFirstToken - llmCall
// p50/p90 via nearest-rank. Honest gaps printed when fields absent.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { pctNearestRank: pct, segSpan: seg, fmtMs: fmt, stageStatFiles } = require("../src/ai/stage-stats-lib.js"); // [C141] shared helpers, zero local copies

const args = process.argv.slice(2);
let daysBack = 3;
const fileIdx = args.indexOf("--file");
let explicitFile = null;
if (fileIdx !== -1 && args[fileIdx + 1]) {
  explicitFile = args[fileIdx + 1];
  args.splice(fileIdx, 2);
}
if (args.length && /^\d+$/.test(args[0])) daysBack = parseInt(args[0], 10);

const dir = path.join(os.homedir(), "yoyai", "qa", "token-stats"); // [C141] kept for the no-files message below
const files = explicitFile ? [explicitFile] : stageStatFiles(daysBack); // [C141] shared enumeration

if (!files.length) {
  console.log("STAGE-STATS: no JSONL files found (dir=" + dir + ", daysBack=" + daysBack + ")");
  process.exit(0);
}

const rows = [];
for (const f of files) {
  const lines = fs.readFileSync(f, "utf8").split("\n");
  for (const l of lines) {
    const t = l.trim();
    if (!t) continue;
    try { rows.push({ file: path.basename(f), ...JSON.parse(t) }); } catch {}
  }
}
const withStages = rows.filter((r) => r.stages && typeof r.stages.agentStart === "number");

const S = {
  preLLMwin: withStages.map((r) => seg(r, "agentStart", "preLLM")).filter((v) => v != null),
  recallWin: withStages.map((r) => seg(r, "recallStart", "recallDone")).filter((v) => v != null),
  gsWin: withStages.map((r) => seg(r, "gsStart", "gsDone")).filter((v) => v != null),
  ttft: withStages.map((r) => seg(r, "llmCall", "llmFirstToken")).filter((v) => v != null),
  midPre: withStages.map((r) => seg(r, "recallDone", "preLLM")).filter((v) => v != null),
};
// C69+ counterfactual rows (memDone/lessDone present)
const cfRows = withStages.filter((r) => typeof r.stages.memDone === "number" || typeof r.stages.lessDone === "number");
const memT = cfRows.map((r) => seg(r, "recallStart", "memDone")).filter((v) => v != null);
const lessT = cfRows.map((r) => seg(r, "recallStart", "lessDone")).filter((v) => v != null);
const pairs = cfRows.filter((r) => typeof r.stages.memDone === "number" && typeof r.stages.lessDone === "number");
const saved = pairs.map((r) => r.stages.memDone - r.stages.recallStart + (r.stages.lessDone - r.stages.recallStart) - (r.stages.recallDone - r.stages.recallStart));

console.log("STAGE-STATS daysBack=" + daysBack + " files=[" + files.map((f) => path.basename(f)).join(",") + "] rows=" + rows.length + " withStages=" + withStages.length);
console.log("  preLLM window (agentStart→preLLM) p50=" + fmt(pct(S.preLLMwin, 50)) + " p90=" + fmt(pct(S.preLLMwin, 90)) + " n=" + S.preLLMwin.length);
console.log("  recall window (recallStart→recallDone) p50=" + fmt(pct(S.recallWin, 50)) + " p90=" + fmt(pct(S.recallWin, 90)) + " n=" + S.recallWin.length);
console.log("  post-recall (recallDone→preLLM) p50=" + fmt(pct(S.midPre, 50)) + " n=" + S.midPre.length);
console.log("  GS window (gsStart→gsDone) p50=" + fmt(pct(S.gsWin, 50)) + " n=" + S.gsWin.length + (S.gsWin.length ? "" : " (gate not fired in sample)"));
console.log("  TTFT (llmCall→llmFirstToken) p50=" + fmt(pct(S.ttft, 50)) + " p90=" + fmt(pct(S.ttft, 90)) + " n=" + S.ttft.length);
console.log("  [C69 counterfactual] memT p50=" + fmt(pct(memT, 50)) + " n=" + memT.length + " | lessT p50=" + fmt(pct(lessT, 50)) + " n=" + lessT.length + " | serial(memT+lessT) vs parallel saved n=" + saved.length + (saved.length ? " p50=" + fmt(pct(saved, 50)) + " max=" + fmt(Math.max(...saved)) : " (no rows yet — needs app restart + one recall turn)"));
process.exit(0);
