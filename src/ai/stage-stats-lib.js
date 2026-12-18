/**
 * stage-stats-lib.js — [AME C139 / speed-p3] stage-clock reader half.
 * The desktop writer (agent.js _logTokenStats) has persisted absolute epoch-ms
 * stamps per pipeline stage into ~/yoyai/qa/token-stats/YYYY-MM-DD.jsonl since
 * speed-p0/p1 — but no chat surface ever read them back: /tokenstats showed
 * tokens only, so "which stage eats the latency budget" was invisible.
 * Live 2026-10-20 data (C138 recon): GS p50 32.5s > recall p50 21.3s > TTFT p50 11.5s.
 * Pure functions, no deps: lower-median p50 (sorted[floor((n-1)/2)]) and
 * nearest-rank p95 (sorted[ceil(n*0.95)-1]). Spans outside 0..1h = clock garbage.
 * Lineage: computeStageStats verbatim from the C138 attempt (r138-validated),
 * loadStageEntries mirrors scripts/stage-stats.cjs (C69 reporter) path semantics.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const STAGE_SPANS = [
  ["recall", "recallStart", "recallDone"],
  ["gs", "gsStart", "gsDone"],
  ["mem", "recallStart", "memDone"],
  ["lesson", "memDone", "lessDone"],
  ["ctxBuild", "recallDone", "preLLM"],
  ["llmArm", "preLLM", "llmCall"],
  ["ttfb", "llmCall", "llmFirstToken"],
  ["totalToFirstToken", "agentStart", "llmFirstToken"],
];

function computeStageStats(entries) {
  const out = {};
  for (const [name, from, to] of STAGE_SPANS) {
    const ds = [];
    for (const e of entries) {
      const s = e?.stages;
      if (!s || typeof s[from] !== "number" || typeof s[to] !== "number") continue;
      const d = s[to] - s[from];
      if (d >= 0 && d < 36e5) ds.push(d);
    }
    if (!ds.length) continue;
    ds.sort((a, b) => a - b);
    out[name] = {
      n: ds.length,
      p50: ds[Math.floor((ds.length - 1) / 2)],
      p95: ds[Math.min(ds.length - 1, Math.ceil(ds.length * 0.95) - 1)],
    };
  }
  return out;
}

/* [W1110-A132] Unreadable rows used to disappear without a trace, so "the writer
 * has not produced data yet" and "every row is unreadable" looked identical on
 * /tokenstats (both render an empty summary). Count at module scope so the number
 * survives across calls, and print the first occurrence only — a per-call warn
 * would flood the log once per /tokenstats render. Rethrowing is not an option:
 * stage surfacing is decoration and must never take /tokenstats down. */
let stageStatsParseFailures = 0;

/* loadStageEntries(daysBack=3) — reads today..today-(daysBack-1) JSONL rows
 * (same file naming as scripts/stage-stats.cjs); missing files simply skipped. */
function loadStageEntries(daysBack = 3) {
  const files = stageStatFiles(daysBack); // [C141] enumeration deduped — one implementation
  const entries = [];
  for (const f of files) {
    for (const ln of fs.readFileSync(f, "utf8").split("\n")) {
      const t = ln.trim();
      if (!t) continue;
      try {
        entries.push(JSON.parse(t));
      } catch (err) {
        // Do not touch the caught value: a hostile getter would re-throw here.
        stageStatsParseFailures += 1;
        if (stageStatsParseFailures === 1) {
          console.warn(
            "[stage-stats] unreadable token-stats row skipped in " + f +
              " (.jsonl tail torn / malformed row) — stage numbers may be understated; " +
              "further skips are counted, not printed",
          );
        }
      }
    }
  }
  return entries;
}

/* Machine-readable probe: lets a health check tell "writer idle" (0) apart from
 * "writer broken / schema drifted" (>0) without scraping the log. */
loadStageEntries.getParseFailureCount = () => stageStatsParseFailures;
loadStageEntries.resetParseFailureCount = () => {
  stageStatsParseFailures = 0;
};

/* stageStatsLine() — "" when no stage data (never breaks /tokenstats output);
 * otherwise a one-line "⏱ Stages p50/p95" summary sorted by p50 desc. */
function stageStatsLine() {
  try {
    const stats = computeStageStats(loadStageEntries(3));
    const keys = Object.keys(stats).sort((a, b) => stats[b].p50 - stats[a].p50);
    if (!keys.length) return "";
    const fmt = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms");
    const parts = keys.map((k) => k + " " + fmt(stats[k].p50) + "/" + fmt(stats[k].p95));
    return "\n⏱ **Stages p50/p95** (3d): " + parts.join(" | ");
  } catch (_) {
    return ""; // stage surfacing must never take /tokenstats down
  }
}

module.exports = { STAGE_SPANS, computeStageStats, loadStageEntries, stageStatsLine };

/* ---- [C141] shared reporter half (additive; the r139-pinned exports line above stays verbatim). ----
 * scripts/stage-stats.cjs (C69 CLI) carried private copies of these four; now
 * lib + CLI share ONE implementation. Semantics are REPORTER semantics —
 * nearest-rank any-p with NO garbage filter, null on missing fields, em-dash
 * null fmt — deliberately different from computeStageStats' guarded p50/p95
 * above (both independently validated; do not merge). */
function pctNearestRank(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}
function segSpan(r, a, b) {
  return typeof r.stages[a] === "number" && typeof r.stages[b] === "number" ? r.stages[b] - r.stages[a] : null;
}
function fmtMs(v) {
  return v == null ? "—" : v >= 1000 ? (v / 1000).toFixed(1) + "s" : v + "ms";
}
function stageStatFiles(daysBack) {
  const now = Date.now();
  const dir = path.join(os.homedir(), "yoyai", "qa", "token-stats");
  return Array.from({ length: daysBack }, (_, i) => {
    const d = new Date(now - i * 86400000);
    return path.join(dir, d.toISOString().slice(0, 10) + ".jsonl");
  }).filter((f) => fs.existsSync(f));
}
module.exports.pctNearestRank = pctNearestRank;
module.exports.segSpan = segSpan;
module.exports.fmtMs = fmtMs;
module.exports.stageStatFiles = stageStatFiles;
