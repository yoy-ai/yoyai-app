/**
 * [AME v2 Wave 2.6] Metrics Recorder — ame-metrics.jsonl.
 *
 * "Boss 唔應該要問『你係咪真係做緊嘢』— 呢個問題應該由數據答" (Ivan C3).
 * Every tick appends one honest line; summarizeMetrics() gives the health
 * view (actions burned vs units shipped, empty-tick ratio, budget blocks).
 */

const fs = require("fs");
const path = require("path");

const FILE = "ame-metrics.jsonl";
const ROTATED_FILE = FILE + ".1";

/**
 * Hard cap on the live jsonl. One tick writes ~150 B, so this holds ~3,400
 * ticks (≈24 days at a 10-minute beat) — far more history than
 * summarizeMetrics()'s last-24 window — while keeping every read bounded.
 * Before this the file grew without limit and summarizeMetrics() readFileSync'd
 * the entire thing just to look at its final 24 lines.
 */
const MAX_BYTES = 512 * 1024;

/**
 * Rename-rotation: once the live file passes `maxBytes`, move it aside to
 * ame-metrics.jsonl.1 in one atomic rename (an append that lands mid-flight is
 * carried into the archive, never truncated) and let the next append start a
 * fresh live file. The archive is replaced on every rotation, so the pair is
 * bounded at ~2×maxBytes instead of growing forever.
 * @param {string} missionsDir
 * @param {number} maxBytes
 * @returns {boolean} true when a rotation actually happened
 */
function rotateIfNeeded(missionsDir, maxBytes) {
  const live = path.join(missionsDir, FILE);
  let size = 0;
  try {
    size = fs.statSync(live).size;
  } catch {
    return false; // no file yet — nothing to rotate
  }
  if (!(Number(maxBytes) > 0) || size <= maxBytes) return false;
  try {
    fs.renameSync(live, path.join(missionsDir, ROTATED_FILE));
    return true;
  } catch {
    return false; // rotation is best-effort: never block the append
  }
}

/** Read one jsonl file into non-empty lines, tolerating absence. */
function _readLines(missionsDir, file) {
  try {
    const raw = fs.readFileSync(path.join(missionsDir, file), "utf-8");
    return raw ? raw.split("\n").filter((l) => l.length > 0) : [];
  } catch {
    return [];
  }
}

/**
 * @param {string} missionsDir missions directory (file lives beside ledgers)
 * @param {object} m {tick, actionsUsed, unitsDone, staleCleaned, budgetBlocked, reason, tokensEstimate?}
 * @returns {boolean}
 */
function recordTick(missionsDir, m = {}, opts = {}) {
  if (!missionsDir) return false;
  const row = {
    at: new Date().toISOString(),
    tick: m.tick || null,
    actionsUsed: Number(m.actionsUsed) || 0,
    unitsDone: Number(m.unitsDone) || 0,
    staleCleaned: Number(m.staleCleaned) || 0,
    budgetBlocked: m.budgetBlocked === true,
    reason: String(m.reason || "").slice(0, 120),
    tokensEstimate: Number(m.tokensEstimate) || 0,
  };
  try {
    fs.mkdirSync(missionsDir, { recursive: true });
    const cap = opts && opts.maxBytes != null ? Number(opts.maxBytes) : MAX_BYTES;
    rotateIfNeeded(missionsDir, cap);
    fs.appendFileSync(path.join(missionsDir, FILE), JSON.stringify(row) + "\n", "utf-8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Aggregate the last N ticks.
 * @param {string} missionsDir
 * @param {number} [lastN=24]
 * @returns {{ticks:number, actionsUsed:number, unitsDone:number, emptyTicks:number, budgetBlockedTicks:number, actionsPerUnit:number, lastAt:string|null}}
 */

/**
 * Park-reason classification.
 *
 * WHY (2026-11-22 AME review F3): park reasons were free text. "provider 429", "no API key", "fixture missing" and
 * "waiting for Boss" all landed in the same string column, so the store could not answer the only question that
 * matters: which single blocker is burning the most units. Classification is deliberately keyword-based and boring —
 * a code that is sometimes "other" is more useful than no codes at all, and the raw text is always kept beside it.
 */
function classifyParkReason(reasonText) {
  const t = String(reasonText || "").toLowerCase();
  if (/429|rate.?limit|quota|too many requests/.test(t)) return "rate-limit";
  if (/401|403|unauthor|forbidden|invalid.*key|api key|no key/.test(t)) return "auth";
  if (/timeout|timed out|etimedout|econnreset|network|fetch failed/.test(t)) return "network";
  if (/keychain|locked|credential/.test(t)) return "credentials-locked";
  if (/fixture|keyed clone|no updater|not available in this build|missing (module|file)/.test(t)) return "missing-fixture";
  if (/human|boss|approval|decision|review/.test(t)) return "needs-human";
  if (/test|assert|expect/.test(t)) return "test-failure";
  if (!t) return "no-reason-given";
  return "other";
}

/**
 * Append one structured park record. Called by the unit executor at the moment a unit parks — the point where the
 * reason exists and the mission id is known. Never throws: metrics must not be able to fail a run.
 */
function recordParked(missionsDir, rec = {}, opts = {}) {
  try {
    const line = {
      ts: Date.now(),
      kind: "park",
      missionId: rec.missionId || null,
      unitId: rec.unitId || null,
      unitTitle: rec.unitTitle ? String(rec.unitTitle).slice(0, 120) : null,
      attempts: Number(rec.attempts) || 0,
      reasonCode: rec.reasonCode || classifyParkReason(rec.reasonText),
      reasonText: String(rec.reasonText || "").slice(0, 300),
    };
    rotateIfNeeded(missionsDir, opts.maxBytes || MAX_BYTES);
    fs.appendFileSync(path.join(missionsDir, FILE), JSON.stringify(line) + "\n", "utf-8");
    return line;
  } catch {
    return null;
  }
}

/** Count parked units by code over the tail of the metrics file. */
function summarizeParked(missionsDir, lastN = 500) {
  const lines = _readLines(missionsDir, FILE).slice(-Math.max(1, lastN));
  const byCode = {};
  const byMission = {};
  let parks = 0;
  for (const l of lines) {
    let e;
    try {
      e = JSON.parse(l);
    } catch {
      continue;
    }
    if (e.kind !== "park") continue;
    parks++;
    byCode[e.reasonCode || "unknown"] = (byCode[e.reasonCode || "unknown"] || 0) + 1;
    if (e.missionId) byMission[e.missionId] = (byMission[e.missionId] || 0) + 1;
  }
  const top = Object.entries(byCode).sort((a, b) => b[1] - a[1]);
  return { parks, byCode, topCode: top[0] ? top[0][0] : null, byMission };
}

function summarizeMetrics(missionsDir, lastN = 24) {
  const out = { ticks: 0, actionsUsed: 0, unitsDone: 0, emptyTicks: 0, budgetBlockedTicks: 0, actionsPerUnit: 0, lastAt: null };
  const want = Number(lastN) > 0 ? Math.floor(Number(lastN)) : 24;
  // Newest rows live in the live file; only reach into the archive when the
  // live file cannot satisfy the window by itself (i.e. just after rotation).
  let rows = _readLines(missionsDir, FILE);
  if (rows.length < want) rows = _readLines(missionsDir, ROTATED_FILE).concat(rows);
  rows = rows.slice(-want);
  for (const line of rows) {
    const r = (() => { try { return JSON.parse(line); } catch { return null; } })();
    if (!r) continue;
    out.ticks += 1;
    out.actionsUsed += Number(r.actionsUsed) || 0;
    out.unitsDone += Number(r.unitsDone) || 0;
    if ((Number(r.unitsDone) || 0) === 0) out.emptyTicks += 1;
    if (r.budgetBlocked === true) out.budgetBlockedTicks += 1;
    if (r.at && r.at > (out.lastAt || "")) out.lastAt = r.at;
  }
  out.actionsPerUnit = out.unitsDone > 0 ? Math.round(out.actionsUsed / out.unitsDone) : out.actionsUsed;
  return out;
}

module.exports = { recordTick, summarizeMetrics, recordParked, summarizeParked, classifyParkReason, rotateIfNeeded, METRICS_FILE: FILE, METRICS_ROTATED_FILE: ROTATED_FILE, METRICS_MAX_BYTES: MAX_BYTES };
