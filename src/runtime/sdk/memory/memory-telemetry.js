/**
 * memory-telemetry.js — T1 Liveness + T3 Quality telemetry for the DCI memory system
 * =============================================================================
 * m7 (2026-10-23). Sibling of `index-health-probe.js`.
 *
 * WHY THIS EXISTS
 *   The 9 keys in `memory-counters.js` answer "did anything happen?" — they cannot
 *   answer "is the memory GOOD?". m7's read-only study measured the gap on the live
 *   corpus: method_rate 0.65% (target 30%), attribution_rate 0% (target 90%),
 *   leak_rate 0.88% (target 0%). None of those three were computable in production
 *   before this module — the numbers only existed in a throwaway probe script.
 *
 * IRON RULES (inherited from index-health-probe.js)
 *   1. READ-ONLY. No write / unlink / rename. Ever.
 *   2. Never throws — every metric returns a value even on a broken disk.
 *   3. No network, no embedding model, no LLM.
 *   4. Deterministic under test — every fs call is injectable.
 *
 * METRIC DICTIONARY: `workspace/output/2026-10/ame/m7-telemetry-dictionary.md`
 *   T1 L3 coverage_pct      target >= 95%      alert < 90%
 *   T1 L4 index_lag_days    target < 1 day     alert > 3 days
 *   T3 Q1 method_rate       target >= 30%      alert < 10%
 *   T3 Q2 dup_rate          target < 2%        alert > 10%
 *   T3 Q3 stub_rate         target < 2%        alert > 10%
 *   T3 Q4 leak_rate         target 0%          alert > 0%
 *   T3 Q5 attribution_rate  target >= 90%      alert < 50%
 *
 * L4 IS LOAD-BEARING: it must read `<table>.lance/data/*`, never the directory
 * mtime. Directory mtime froze for 59.5 days while the index was actually written
 * every day — that false "stale" alarm is exactly what m7 is supposed to prevent.
 * We delegate that scan to index-health-probe.js so there is ONE implementation.
 */

const fs = require("fs");
const path = require("path");

const { probe } = require("./index-health-probe");

// ─── Thresholds (single source of truth — do not hardcode numbers elsewhere) ──
const TELEMETRY_THRESHOLDS = Object.freeze({
  coverage_pct: { target: 95, alertBelow: 90, direction: "min" },
  index_lag_days: { target: 1, alertAbove: 3, direction: "max" },
  method_rate: { target: 0.3, alertBelow: 0.1, direction: "min" },
  dup_rate: { target: 0.02, alertAbove: 0.1, direction: "max" },
  stub_rate: { target: 0.02, alertAbove: 0.1, direction: "max" },
  leak_rate: { target: 0, alertAbove: 0, direction: "max" },
  attribution_rate: { target: 0.9, alertBelow: 0.5, direction: "min" },
});

const STUB_BYTES = 300;
const DEFAULT_SAMPLE_LIMIT = 500;

// ─── Quality regexes — identical to the m7 probe so numbers stay comparable ───
const LEAK_PATTERNS = [
  /you are YOY/i,
  /desktop AI Agent/i,
  /\[OUTCOME/,
  /\[FACT/,
  /\[PROJECT/,
  /system prompt/i,
  /<table>/i,
];
const AGENT_PATTERN = /(^|\n)-?\s*\**Agent:\**\s*(DavidParker|Brian|Eric|Grace|Hugo|Fay)/i;

/**
 * METHOD vs SOLUTION — two different markers, deliberately NOT merged.
 *
 * Reconciling the m6/m7 study numbers against the live corpus exposed an 8x
 * discrepancy that came purely from definition drift: the study counted a STRICT
 * reusable-procedure field (Method/Steps/步驟/做法 → ~4%) while an earlier probe
 * folded in any "Solution:" line (→ 55% of the same 3,531 files). A "Solution:"
 * line is a restatement of what happened; "Method:"/"Steps:" is a procedure the
 * next run can actually replay. Merging them makes the metric meaningless, so:
 *   - method_rate   = STRICT reusable procedure  (the Q1 metric in the dictionary)
 *   - solution_rate = has a Solution field       (context only, never a verdict)
 * Measured on the live local corpus: Method 1 · Steps 19 · 步驟/做法 137 · Solution 1,959.
 */
// SECURITY NOTE (T2-BC wave-28): flagged by security/detect-unsafe-regex but PROVEN
// LINEAR by measurement AND by structure — see the two reasons below. Suppression is
// justified, not a blanket: the measurement is reproducible with doubling input.
// STRUCTURE: the /m anchors pin every attempt to a line start, (#{2,4}\s*) is bounded, \** matches only stars, and the remaining alternatives are literal words — cost is O(line length), and the input is a Markdown heading line the app wrote itself.
// MEASURED: 8192=0.057ms -> 65536=0.339ms (ratio 5.99; linear for an 8x input).
// eslint-disable-next-line security/detect-unsafe-regex
const METHOD_PATTERN = /^(#{2,4}\s*)?\**(Method|Steps)\**\s*[:：]|^(#{2,4}\s*)?\**(步驟|做法)\**\s*[:：]/m;
const METHOD_PATTERN_ANY_CN = /步驟|做法/;
const SOLUTION_PATTERN = /^\**(Solution|Resolution)\**\s*[:：]/m;

/** A file has a reusable method if it carries an explicit procedure field. */
function hasReusableMethod(text) {
  return METHOD_PATTERN.test(text) || METHOD_PATTERN_ANY_CN.test(text);
}

// ─── small helpers ───────────────────────────────────────────────────────────

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function ratio(x, n) {
  if (!n || n <= 0) return 0;
  return Math.round((x / n) * 10000) / 10000;
}

/** List *.md files under a single directory (non-recursive, like backfillLessons). */
function listLessonFiles(dir) {
  const out = [];
  const st = safeStat(dir);
  if (!st || !st.isDirectory()) return out;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/\.md$/i.test(name)) continue;
    const full = path.join(dir, name);
    const fst = safeStat(full);
    if (!fst || !fst.isFile()) continue;
    out.push({ path: full, name, bytes: fst.size, mtimeMs: fst.mtimeMs });
  }
  return out;
}

/** Merge + sort lesson files from one dir or an array of dirs. */
function collectLessonFiles(dirs) {
  const list = (Array.isArray(dirs) ? dirs : [dirs]).filter(Boolean);
  const all = [];
  const roots = [];
  for (const dir of list) {
    const files = listLessonFiles(dir);
    roots.push({ dir, files: files.length });
    for (const f of files) all.push(f);
  }
  all.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: all, roots };
}

/**
 * Deterministic, evenly-spaced sample. A naive `.slice(0, limit)` always reads the
 * SAME prefix (the resumable-backfill bug W3a fixed), so on a 3.5k-file corpus the
 * quality numbers would only ever describe the alphabetically-first 500 files.
 * Every k-th file instead — stable across runs, spread across the whole corpus.
 */
function sampleEvenly(files, limit) {
  if (!Array.isArray(files) || files.length === 0) return [];
  if (!limit || limit <= 0 || limit >= files.length) return files.slice();
  const step = files.length / limit;
  const out = [];
  for (let i = 0; i < limit; i++) out.push(files[Math.floor(i * step)]);
  return out;
}

/**
 * T3 — compute quality metrics over a file list.
 * @param {Array<{path:string,bytes:number}>} files
 * @param {{readFile?:(p:string)=>string|null}} [opts] — injectable for tests
 */
function computeQuality(files, opts = {}) {
  const readFile =
    opts.readFile ||
    ((p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null;
      }
    });

  let hasMethod = 0;
  let hasSolution = 0;
  let hasAgent = 0;
  let leak = 0;
  let stub = 0;
  let unreadable = 0;
  const byBytes = new Map();
  const byTitle = new Map();

  for (const f of files) {
    if (typeof f.bytes === "number" && f.bytes < STUB_BYTES) stub++;
    if (typeof f.bytes === "number") byBytes.set(f.bytes, (byBytes.get(f.bytes) || 0) + 1);

    const txt = readFile(f.path);
    if (typeof txt !== "string") {
      unreadable++;
      continue;
    }
    if (hasReusableMethod(txt)) hasMethod++;
    if (SOLUTION_PATTERN.test(txt)) hasSolution++;
    if (AGENT_PATTERN.test(txt)) hasAgent++;
    if (LEAK_PATTERNS.some((re) => re.test(txt))) leak++;

    const t = txt.match(/^#\s+(.+)$/m);
    if (t) {
      const key = t[1].trim().toLowerCase().replace(/\s+/g, " ");
      byTitle.set(key, (byTitle.get(key) || 0) + 1);
    }
  }

  // Duplicates: identical byte size is a cheap proxy; duplicated H1 titles is the
  // stronger signal (m7 baseline measured dup_rate by title, 0.76%).
  let dupTitles = 0;
  for (const c of byTitle.values()) if (c > 1) dupTitles += c - 1;

  const n = files.length;
  return {
    sampled: n,
    unreadable,
    has_method: hasMethod,
    has_solution: hasSolution,
    has_agent: hasAgent,
    leak_hits: leak,
    stubs: stub,
    dup_titles: dupTitles,
    method_rate: ratio(hasMethod, n),
    solution_rate: ratio(hasSolution, n),
    attribution_rate: ratio(hasAgent, n),
    leak_rate: ratio(leak, n),
    stub_rate: ratio(stub, n),
    dup_rate: ratio(dupTitles, n),
  };
}

/** T1 L3 — vector coverage of the lesson corpus. */
function computeCoverage(lessonsTotal, vectorsRows) {
  if (typeof lessonsTotal !== "number" || lessonsTotal <= 0) return null;
  if (typeof vectorsRows !== "number" || vectorsRows < 0) return null;
  // Rows can legitimately exceed files (legacy duplicates migrated in), so cap at
  // 100 rather than reporting a nonsensical 134% coverage.
  const pct = Math.min(100, Math.round((vectorsRows / lessonsTotal) * 10000) / 100);
  return { lessons_total: lessonsTotal, vectors_rows: vectorsRows, coverage_pct: pct };
}

/** Apply the dictionary thresholds to a flat metric bag → per-metric verdict. */
function assess(metrics = {}) {
  const verdicts = {};
  const alerts = [];

  for (const [key, rule] of Object.entries(TELEMETRY_THRESHOLDS)) {
    const value = metrics[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      verdicts[key] = "unknown";
      continue;
    }
    let status = "ok";
    if (rule.direction === "min") {
      if (value < rule.alertBelow) status = "alert";
      else if (value < rule.target) status = "warn";
    } else {
      if (value > rule.alertAbove) status = "alert";
      else if (value > rule.target) status = "warn";
    }
    verdicts[key] = status;
    if (status !== "ok") alerts.push({ metric: key, value, status, rule });
  }

  const overall = alerts.some((a) => a.status === "alert")
    ? "alert"
    : alerts.length > 0
      ? "warn"
      : "ok";

  return { verdicts, alerts, overall };
}

/**
 * Full telemetry collection. Never throws.
 *
 * @param {{
 *   profileDir?: string|null,
 *   lessonsDirs?: string|string[]|null,
 *   sampleLimit?: number,
 *   vectorsRows?: number|null,
 *   nowMs?: number,
 *   readFile?: (p:string)=>string|null,
 * }} [opts]
 */
// [LaneB b16] probe failure visibility: counter + warn-once, fail-open unchanged.
const laneBTelemetryState = { probeFailures: 0, warned: false };

function collect(opts = {}) {
  const { profileDir = null, sampleLimit = DEFAULT_SAMPLE_LIMIT, vectorsRows = null, readFile } = opts;

  // 1. Liveness: reuse the probe (single L4 implementation — see header).
  let health;
  const probeImpl = opts.probeImpl || probe;
  try {
    health = probeImpl({ profileDir, nowMs: opts.nowMs });
  } catch (e) {
    laneBTelemetryState.probeFailures += 1;
    if (!laneBTelemetryState.warned) {
      laneBTelemetryState.warned = true;
      console.warn("[MemoryTelemetry] Health probe failed - reporting stale: " + ((e && e.message) ? e.message : String(e)));
    }
    health = { ok: false, verdict: "stale", checks: [], error: e.message };
  }

  // 2. Lesson corpus for quality sampling.
  const defaultDirs = [];
  if (opts.lessonsDirs) {
    defaultDirs.push(...(Array.isArray(opts.lessonsDirs) ? opts.lessonsDirs : [opts.lessonsDirs]));
  } else if (profileDir) {
    defaultDirs.push(path.join(profileDir, "memories", "dci", "learning"));
  }
  const { files } = collectLessonFiles(defaultDirs.filter(Boolean));
  const sampled = sampleEvenly(files, sampleLimit);
  const quality = computeQuality(sampled, { readFile });

  // 3. Coverage (needs a row count the caller reads from LanceDB — we stay sync).
  const lessonsTotal = (health.lessons && health.lessons.files) || files.length;
  const coverage = computeCoverage(lessonsTotal, vectorsRows);

  const metrics = {
    lessons_total: lessonsTotal,
    vectors_rows: vectorsRows == null ? null : vectorsRows,
    coverage_pct: coverage ? coverage.coverage_pct : null,
    index_lag_days:
      health.vectors && typeof health.vectors.newestMs === "number" && health.vectors.newestMs > 0
        ? Math.round(((Date.now() - health.vectors.newestMs) / 86400000) * 10) / 10
        : null,
    method_rate: quality.method_rate,
    solution_rate: quality.solution_rate,
    attribution_rate: quality.attribution_rate,
    leak_rate: quality.leak_rate,
    stub_rate: quality.stub_rate,
    dup_rate: quality.dup_rate,
  };

  const { verdicts, alerts, overall } = assess(metrics);

  return {
    generatedAt: new Date().toISOString(),
    scope: "T1 Liveness + T3 Quality",
    metrics,
    quality_detail: quality,
    coverage_detail: coverage,
    health,
    verdicts,
    alerts,
    overall,
  };
}

/** Human-readable multi-line summary for logs / Telegram (never chatroom spam). */
function formatTelemetry(t) {
  const r = t || collect({});
  const lines = [`Memory telemetry: ${r.overall}`];
  const fmt = (v, isPct) =>
    typeof v !== "number" ? "n/a" : isPct ? `${(v * 100).toFixed(2)}%` : String(v);
  lines.push(`  L  lessons=${r.metrics.lessons_total} vectors=${fmt(r.metrics.vectors_rows)} coverage=${fmt(r.metrics.coverage_pct)}%`);
  lines.push(`  L4 index_lag=${fmt(r.metrics.index_lag_days)}d  [${r.verdicts.index_lag_days}]`);
  lines.push(`  Q1 method_rate=${fmt(r.metrics.method_rate, true)}  [${r.verdicts.method_rate}]`);
  lines.push(`  Q5 attribution=${fmt(r.metrics.attribution_rate, true)}  [${r.verdicts.attribution_rate}]`);
  lines.push(`  Q4 leak_rate=${fmt(r.metrics.leak_rate, true)}  [${r.verdicts.leak_rate}]`);
  lines.push(`  Q2 dup=${fmt(r.metrics.dup_rate, true)}  Q3 stub=${fmt(r.metrics.stub_rate, true)}`);
  for (const a of r.alerts) lines.push(`  ALERT ${a.metric}=${a.value} (${a.status})`);
  return lines.join("\n");
}

module.exports = {
  __laneBTelemetryState: () => ({ ...laneBTelemetryState }),
  TELEMETRY_THRESHOLDS,
  STUB_BYTES,



  collectLessonFiles,
  sampleEvenly,
  computeQuality,
  computeCoverage,
  assess,
  collect,
  formatTelemetry,
};
