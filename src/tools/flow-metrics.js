/**
 * flow-metrics.js — YOY Flow & Latency Metrics (P0)
 *
 * Answers THE smoothness question: how long does the user wait between agent
 * actions, and where does that time go? Three measurements, all in-executor:
 *
 *   1. PER-TOOL LATENCY — ring of the last 240 samples per tool → p50/p95/p99
 *      (avg hides the tail; p95 is what the user FEELS).
 *   2. STEP GAP — one tool END → next tool START ≈ LLM thinking + network.
 *      THIS is the metric P1 JIT action blocks must move:
 *        zeroLlmActionPct (gap < 50ms)  target > 60%
 *        p95 step gap                   target < 800ms
 *   3. FLOW SEGMENTATION — consecutive calls (idle < 120s) = one user task;
 *      tracks steps/flow, LLM trips/flow, success rate, wall time.
 *
 * Agent-facing `flow_report` lets the agent audit its own smoothness. Wired from
 * tool-executor.executeTool(), the single choke point ALL PC tools pass through;
 * hooks are try/catch'd and a failure here can NEVER break tool execution.
 */

const fs = require("fs");
const path = require("path");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const logger = require("../runtime/logger");
const { emsg: _errMsg } = require("./warn-once-owner"); // single owner: local error-message twin deleted (debt beat)

let getPath, getDataDir;
try {
  ({ getPath, getDataDir } = require("../runtime/paths"));
} catch (e) {
  // Runs at most once per process, so a bare warn is already bounded — no dedup
  // ring needed. Swallowing this made a paths load failure resurface later as
  // "getDataDir is not a function": right symptom, wrong file (W1110).
  getPath = null;
  logger.warn(`[flow-metrics] runtime/paths unavailable, persistence degraded: ${_errMsg(e)}`);
}

// ── Tunables ──────────────────────────────────────────────────────────────
const MAX_SAMPLES = 240; // per-tool latency ring buffer
const MAX_GAPS = 240; // per-tool gap ring buffer
const GAP_LLM_THRESHOLD_MS = 50; // gap below this = zero-LLM (batched)
const FLOW_IDLE_MS = 120_000; // idle > 2min → new flow
const MAX_FLOWS = 50; // keep last 50 flows
const PERSIST_EVERY = 20; // throttle disk writes

// ── State ─────────────────────────────────────────────────────────────────
let _state = null;

// ── Visible-failure helpers (W1110) ───────────────────────────────────────
// H1: empty catches hid a corrupt-state reset and a permanently failing persist
// (C770/C771). One warn per failure class per process (this runs on every tool
// call, so per-occurrence logging would flood stderr); persist failures are
// rate-limited by a streak that resets on success, so no guard-catch is needed.
// Full narrative + proofs: src/tests/unit/w1110-flow-metrics-silent-persist.test.js
const _warnedKeys = new Set();
let _persistFailStreak = 0;

/** True only for the first occurrence of `key` in this process (settle-once). */
function _firstWarn(key) {
  if (_warnedKeys.has(key)) return false;
  _warnedKeys.add(key);
  return true;
}

function _file() {
  try {
    const dir =
      process.env.YOY_DATA_DIR ||
      (() => {
        try {
          return require("electron").app.getPath("userData");
        } catch (_) {
          return getDataDir();
        }
      })();
    if (getPath) return getPath("flowMetrics", dir);
    return path.join(dir, "system", "flow-metrics.json");
  } catch (e) {
    // Returning null stops persistence for the whole process, so it must be
    // visible once — silence here looks exactly like "no metrics yet".
    if (_firstWarn("file")) {
      logger.warn(`[flow-metrics] data dir unresolved, persistence disabled: ${_errMsg(e)}`);
    }
    return null;
  }
}

function _load() {
  if (_state) return _state;
  try {
    const f = _file();
    if (f && fs.existsSync(f)) _state = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    // Corrupt/unreadable state → fresh state. Must be visible: this discards
    // accumulated metrics, and silence made the loss indistinguishable from
    // "nothing recorded yet".
    if (_firstWarn("load")) {
      logger.warn(
        `[flow-metrics] state load failed (metrics reset to fresh; further occurrences suppressed): ${_errMsg(e)}`,
      );
    }
  }
  if (!_state || typeof _state !== "object") {
    _state = {
      sessionStart: new Date().toISOString(),
      totalActions: 0,
      zeroLlmActions: 0,
      llmTrips: 0,
      gapSamples: [], // global ring: { gap, from, to }
      tools: {}, // name → { latencies:[], gaps:[] }
      flows: [], // completed flows
      currentFlow: null,
      lastToolEnd: null, // epoch ms
      _dirty: 0,
    };
  }
  // runtime fields (not persisted shape-dependent)
  _state.currentFlow = _state.currentFlow || null;
  _state.lastToolEnd = _state.lastToolEnd || null;
  _state._dirty = 0;
  return _state;
}

function _persist(force) {
  try {
    const s = _load();
    s._dirty = (s._dirty || 0) + 1;
    if (!force && s._dirty % PERSIST_EVERY !== 0) return;
    const f = _file();
    if (!f) return;
    const dir = path.dirname(f);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const clone = JSON.parse(JSON.stringify(s));
    delete clone._dirty;
    writeJsonAtomicSync(f, clone, 2);
    _persistFailStreak = 0;
  } catch (e) {
    // Never fatal, never invisible: 1st failure, then every 200th (a success resets the streak).
    _persistFailStreak++;
    if (_persistFailStreak === 1 || _persistFailStreak % 200 === 0) {
      logger.warn(`[flow-metrics] persist failed (streak=${_persistFailStreak}, non-fatal): ${_errMsg(e)}`);
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────
function _ringPush(arr, v, max) {
  arr.push(v);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

function _pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[i];
}

/** Single owner of the zero-LLM gap classification (previously 2 call sites). */
function _isZeroLlm(gap) {
  return gap < GAP_LLM_THRESHOLD_MS;
}

/** Single owner of the zero-LLM percentage (previously computed at 2 sites). */
function _zeroLlmPct(s) {
  return s.totalActions ? Math.round((s.zeroLlmActions / s.totalActions) * 100) : null;
}

function _stats(nums) {
  if (!nums.length) return { n: 0, p50: null, p95: null, p99: null, avg: null, max: null };
  const s = [...nums].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: s.length,
    p50: _pct(s, 0.5),
    p95: _pct(s, 0.95),
    p99: _pct(s, 0.99),
    avg: Math.round(sum / s.length),
    max: s[s.length - 1],
  };
}

function _tool(name) {
  const s = _load();
  if (!s.tools[name]) s.tools[name] = { latencies: [], gaps: [] };
  return s.tools[name];
}

// ── Hooks (called from tool-executor.executeTool) ─────────────────────────

/**
 * Call at executeTool() ENTRY, before the tool runs.
 * Measures the step gap (LLM wait) since the previous tool ended.
 */
function onToolStart(toolName) {
  try {
    const s = _load();
    const now = Date.now();
    let gap = null;
    if (s.lastToolEnd) {
      gap = now - s.lastToolEnd;
      // classify
      s.totalActions++;
      if (_isZeroLlm(gap)) s.zeroLlmActions++;
      else s.llmTrips++;
      _ringPush(s.gapSamples, { gap, from: s._lastToolName || "?", to: toolName }, MAX_GAPS);
      _ringPush(_tool(toolName).gaps, gap, MAX_GAPS);
    }
    s._lastToolName = toolName;

    // flow segmentation
    if (!s.currentFlow || now - (s.currentFlow.lastEnd || 0) > FLOW_IDLE_MS) {
      // close previous flow
      if (s.currentFlow && s.currentFlow.steps > 0) _ringPush(s.flows, s.currentFlow, MAX_FLOWS);
      s.currentFlow = {
        startedAt: new Date(now).toISOString(),
        steps: 0,
        successes: 0,
        failures: 0,
        llmTrips: 0,
        zeroLlmSteps: 0,
        execMs: 0,
        wallStartMs: now,
        lastEnd: now,
        tools: [],
      };
    }
    s.currentFlow.steps++;
    if (gap !== null) {
      if (_isZeroLlm(gap)) s.currentFlow.zeroLlmSteps++;
      else s.currentFlow.llmTrips++;
    }
    if (!s.currentFlow.tools.includes(toolName)) s.currentFlow.tools.push(toolName);
    _persist(false);
  } catch (e) {
    // Must never break the tool call; an invisible throw silently under-counts the report.
    if (_firstWarn("onToolStart")) {
      logger.warn(`[flow-metrics] onToolStart recording failed (further occurrences suppressed): ${_errMsg(e)}`);
    }
  }
}

/**
 * Call at executeTool() EXIT, after the tool result is known.
 */
function onToolEnd(toolName, elapsedMs, success) {
  try {
    const s = _load();
    const now = Date.now();
    _ringPush(_tool(toolName).latencies, elapsedMs || 0, MAX_SAMPLES);
    s.lastToolEnd = now;
    s._lastToolName = toolName;
    if (s.currentFlow) {
      s.currentFlow.lastEnd = now;
      s.currentFlow.execMs += elapsedMs || 0;
      if (success) s.currentFlow.successes++;
      else s.currentFlow.failures++;
    }
    _persist(false);
  } catch (e) {
    if (_firstWarn("onToolEnd")) {
      logger.warn(`[flow-metrics] onToolEnd recording failed (further occurrences suppressed): ${_errMsg(e)}`);
    }
  }
}

// ── Report ────────────────────────────────────────────────────────────────

/** Section owner: smoothness scorecard (the P1 targets). */
function _scorecardLines(s, gapStats, zeroPct) {
  const ms = (v) => (v !== null ? v + "ms" : "n/a");
  return [
    "### Smoothness Scorecard (the P1 targets)",
    "| Metric | Now | P1 Target |",
    "|--------|-----|-----------|",
    `| Zero-LLM actions | ${zeroPct !== null ? zeroPct + "%" : "n/a"} (${s.zeroLlmActions}/${s.totalActions}) | > 60% |`,
    `| p95 step gap (LLM wait) | ${ms(gapStats.p95)} | < 800ms |`,
    `| p50 step gap | ${ms(gapStats.p50)} | < 300ms |`,
    "",
  ];
}

/** Section owner: top LLM-wait offenders, grouped by the preceding tool. */
function _offenderLines(s, gapStats) {
  if (!(gapStats.n > 0)) return [];
  const byFrom = {};
  for (const g of s.gapSamples) (byFrom[g.from] = byFrom[g.from] || []).push(g.gap);
  const offenders = Object.entries(byFrom)
    .map(([from, arr]) => ({ from, ..._stats(arr) }))
    .filter((o) => o.n >= 2)
    .sort((a, b) => (b.p95 || 0) - (a.p95 || 0))
    .slice(0, 5);
  if (!offenders.length) return [];
  const L = [
    "### Top LLM-wait offenders (after this tool, agent waits longest)",
    "| After tool | Steps | p50 | p95 |",
    "|------------|-------|-----|-----|",
  ];
  for (const o of offenders) L.push(`| ${o.from} | ${o.n} | ${o.p50}ms | ${o.p95}ms |`);
  L.push("");
  return L;
}

/** Section owner: per-tool latency table (p95 = what the user feels). */
function _toolLatencyLines(s) {
  const rows = Object.entries(s.tools)
    .map(([name, t]) => ({ name, lat: _stats(t.latencies), gap: _stats(t.gaps) }))
    .filter((r) => r.lat.n > 0)
    .sort((a, b) => (b.lat.p95 || 0) - (a.lat.p95 || 0));
  if (!rows.length) return [];
  const L = [
    "### Per-tool latency (p95 = what the user feels)",
    "| Tool | n | p50 | p95 | p99 | avg |",
    "|------|---|-----|-----|-----|-----|",
  ];
  for (const r of rows) {
    L.push(`| ${r.name} | ${r.lat.n} | ${r.lat.p50}ms | ${r.lat.p95}ms | ${r.lat.p99}ms | ${r.lat.avg}ms |`);
  }
  L.push("");
  return L;
}

/** Section owner: recent-flows table (one row per user task). */
function _flowLines(s) {
  const flows = [...s.flows, s.currentFlow]
    .filter(Boolean)
    .filter((f) => f.steps > 0)
    .slice(-10);
  if (!flows.length) return [];
  const L = [
    "### Recent flows (user tasks)",
    "| Started | Steps | LLM trips | Zero-LLM | Exec ms | OK% |",
    "|---------|-------|-----------|----------|---------|-----|",
  ];
  for (const f of flows) {
    const ok = f.steps > 0 ? Math.round((f.successes / f.steps) * 100) : 0;
    L.push(`| ${f.startedAt.slice(11, 19)} | ${f.steps} | ${f.llmTrips} | ${f.zeroLlmSteps} | ${f.execMs} | ${ok}% |`);
  }
  L.push("");
  return L;
}

/**
 * Agent-facing report. mode: "summary" (default) | "tools" | "flows" | "json"
 * Thin sequencer: each section is owned by exactly one _*Lines() helper above,
 * so adding a table no longer adds a branch to this function.
 */
function report(mode = "summary") {
  const s = _load();
  const gapStats = _stats(s.gapSamples.map((g) => g.gap));
  const zeroPct = _zeroLlmPct(s);
  if (mode === "json") return { success: true, ..._reportData(s) };

  const sections = [
    ["## Flow Metrics Report", `Session start: ${s.sessionStart}`, ""],
    _scorecardLines(s, gapStats, zeroPct),
    _offenderLines(s, gapStats),
  ];
  if (mode === "tools" || mode === "summary") sections.push(_toolLatencyLines(s));
  if (mode === "flows" || mode === "summary") sections.push(_flowLines(s));
  sections.push([
    "_Guidance: p95 step gap is the #1 smoothness lever. Offender rows show",
    "exactly where JIT action blocks (P1) will pay off most._",
  ]);
  const L = [].concat(...sections);
  return { success: true, output: L.join("\n"), zeroLlmPct: zeroPct, p95Gap: gapStats.p95 };
}

function _reportData(s) {
  const gaps = s.gapSamples.map((g) => g.gap);
  return {
    sessionStart: s.sessionStart,
    totalActions: s.totalActions,
    zeroLlmActions: s.zeroLlmActions,
    llmTrips: s.llmTrips,
    zeroLlmPct: _zeroLlmPct(s),
    gap: _stats(gaps),
    tools: Object.fromEntries(
      Object.entries(s.tools).map(([k, t]) => [k, { latency: _stats(t.latencies), gap: _stats(t.gaps) }]),
    ),
    flows: s.flows.slice(-10),
  };
}

// ── flush on exit ─────────────────────────────────────────────────────────
process.once("exit", () => _persist(true));

/** Force immediate persist (used by tests / shutdown paths). */
function flush() {
  _persist(true);
}

module.exports = { onToolStart, onToolEnd, report, flush, GAP_LLM_THRESHOLD_MS };
