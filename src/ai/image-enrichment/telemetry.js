/**
 * U2 (2026-11-06 AME Image-UX): zero-image telemetry — Boss directive:
 * the "寧願冇圖，零圖合法" policy must be MEASURABLE. Every suppressed image
 * records WHY it was suppressed (in-process counter + one append-only daily
 * log) so a week of numbers can prove irrelevant images actually dropped.
 *
 * Canonical reasons (superset of MISSION U2 list):
 *   work-content          — chat intent gate: structural work reply (git/report/infra)
 *   topic-no              — chat intent gate: privacy/code/medical/billing/error reply
 *   topic-miss            — chat intent gate: no image-adding topic, no user hint
 *   frequency             — chat: 1-image-per-5-replies guard
 *   cooldown              — chat: cooldown after 2 consecutive images
 *   opted-out             — chat: session feature state opted out
 *   user-opt-out          — chat: user said 唔使配圖 / no more images
 *   no-key                — no Pixabay key resolvable
 *   no-query              — chat: no concrete searchable subject in reply
 *   no-hits               — search returned zero usable hits (Pixabay+Unsplash)
 *   hard-filter           — doc: hits existed but all failed size/tag/used filters
 *   no-vision-proof       — chat: vision LLM unavailable AND no explicit user request
 *   score-below-threshold — chat: vision scored but best composite < SCORE_MIN
 *   cjk-unverifiable      — doc: CJK-only query has no verifiable tag evidence
 *   abstract-subject      — doc: abstract report concept is not a stock-photo subject
 *   no-tag-evidence       — doc: zero Pixabay tag overlap with query tokens
 *   download-fail         — doc: image download failed → placeholder stripped
 *   dedup-requery         — rapid same-query re-fire guard (failover double-fire)
 *   error                 — unexpected error while resolving (fail-closed = no image)
 * Delivered images are counted separately (reason "DELIVERED") so the report
 * can show delivered vs suppressed per day.
 *
 * Under vitest (process.env.VITEST) file appends are SKIPPED and getStats()
 * reads the in-process counters, so tests stay deterministic and never
 * pollute production telemetry. Override the log directory in tests with
 * process.env.YOY_IMAGE_UX_LOG_DIR.
 */

const fs = require("fs");
const path = require("path");

const REASONS = [
  "work-content",
  "topic-no",
  "topic-miss",
  "frequency",
  "cooldown",
  "opted-out",
  "user-opt-out",
  "no-key",
  "no-query",
  "no-hits",
  "hard-filter",
  "no-vision-proof",
  "score-below-threshold",
  "cjk-unverifiable",
  "abstract-subject",
  "no-tag-evidence",
  "download-fail",
  "dedup-requery",
  "error",
];

function _isTest() {
  return !!process.env.VITEST;
}

function _today(d) {
  const dt = d || new Date();
  const p = (n) => String(n).padStart(2, "0");
  return dt.getFullYear() + "-" + p(dt.getMonth() + 1) + "-" + p(dt.getDate());
}

function _logDir() {
  return (function () {
    if (process.env.YOY_IMAGE_UX_LOG_DIR) return process.env.YOY_IMAGE_UX_LOG_DIR;
    // Per-user location, never a hard-coded workstation path. Priority:
    // $YOY_DATA_ROOT (set by main.js on HQ builds) → the OS temp dir.
    const root = process.env.YOY_DATA_ROOT || require("os").tmpdir();
    return require("path").join(root, "logs", "image-ux");
  })();
}

function _logPath(date) {
  return path.join(_logDir(), "zero-image-" + (date || _today()) + ".log");
}

// In-process counters (one per relay process; also the source of truth under vitest)
function _counters() {
  const g = globalThis;
  if (!g.__yoyImageUxTelemetry) {
    g.__yoyImageUxTelemetry = { day: _today(), byReason: {}, bySurface: {}, delivered: {} };
  }
  const c = g.__yoyImageUxTelemetry;
  if (c.day !== _today()) {
    // day rolled over mid-process → start a fresh page
    c.day = _today();
    c.byReason = {};
    c.bySurface = {};
    c.delivered = {};
  }
  return c;
}

function _appendLine(reason, surface, detail) {
  try {
    const line =
      new Date().toISOString() +
      "|" +
      reason +
      "|" +
      (surface || "?") +
      "|" +
      String(detail || "")
        .replace(/[\r\n|]+/g, " ")
        .slice(0, 120) +
      "\n";
    fs.mkdirSync(_logDir(), { recursive: true });
    fs.appendFileSync(_logPath(), line);
  } catch (e) {
    // [LaneB 2026-11-09] disk-full/unwritable log dir previously silenced →
    // the U2 zero-image audit trail went blind. Counters stay in-process
    // (fail-open, delivery unaffected); surface it once so ops can fix the dir.
    if (!globalThis.__yoyImageUxAppendWarned) {
      globalThis.__yoyImageUxAppendWarned = true;
      console.warn(
        "[ImageUX] ⚠️ zero-image telemetry log write failed (in-memory counters still live):",
        e && e.message,
      );
    }
  }
}

function recordZeroImage(reason, surface, detail) {
  const c = _counters();
  c.byReason[reason] = (c.byReason[reason] || 0) + 1;
  c.bySurface[surface || "?"] = (c.bySurface[surface || "?"] || 0) + 1;
  if (_isTest()) return;
  _appendLine(reason, surface, detail);
}

function recordImageDelivered(surface) {
  const c = _counters();
  c.delivered[surface || "?"] = (c.delivered[surface || "?"] || 0) + 1;
  if (_isTest()) return;
  _appendLine("DELIVERED", surface, "");
}

/**
 * Stats for one day. Production reads the daily log file (durable across
 * restarts); vitest reads the in-process counters (deterministic).
 */
function getStats(date) {
  const day = date || _today();
  const out = {
    date: day,
    byReason: {},
    bySurface: {},
    delivered: {},
    totalZero: 0,
    totalDelivered: 0,
  };
  const bump = (obj, k) => {
    obj[k] = (obj[k] || 0) + 1;
  };
  if (_isTest()) {
    const c = _counters();
    for (const [r, n] of Object.entries(c.byReason)) out.byReason[r] = n;
    for (const [s, n] of Object.entries(c.bySurface)) out.bySurface[s] = n;
    for (const [s, n] of Object.entries(c.delivered)) out.delivered[s] = n;
  } else {
    let raw = "";
    try {
      raw = fs.readFileSync(_logPath(day), "utf8");
    } catch (readErr) {
      // [AME 2026-11-09] silent-catch sweep: ENOENT = no log yet that day
      // (normal, empty stats). Anything else (EACCES/EISDIR/corruption) means
      // the U2 zero-image report is silently blind — say so instead of
      // undercounting without a trace.
      if (!readErr || readErr.code !== "ENOENT") {
        console.warn(
          "[ImageUX] ⚠️ zero-image log unreadable (stats for " + day + " may undercount):",
          readErr && readErr.message,
        );
      }
      raw = "";
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const parts = line.split("|");
      if (parts.length < 3) continue;
      const reason = parts[1];
      const surface = parts[2];
      if (reason === "DELIVERED") bump(out.delivered, surface);
      else {
        bump(out.byReason, reason);
        bump(out.bySurface, surface);
      }
    }
  }
  out.totalDelivered = Object.values(out.delivered).reduce((a, b) => a + b, 0);
  out.totalZero = Object.values(out.byReason).reduce((a, b) => a + b, 0);
  return out;
}

/** Test-only: wipe in-process counters between tests. */
function _resetForTest() {
  globalThis.__yoyImageUxTelemetry = null;
}

module.exports = {
  REASONS,
  recordZeroImage,
  recordImageDelivered,
  getStats,
  _logPath,
  _resetForTest,
};
