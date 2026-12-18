"use strict";

// [T2-AM 2026-11-15] SINGLE OWNER of LanceDB version retention + compaction.
//
// WHY THIS EXISTS (measured 2026-11-15, sandbox tmp-lance-opt-70552):
// The live writer creates ~1 version manifest per minute, and NOTHING ever
// pruned them — DavidParker's vectors/ grew to 2,893MB of which 2,773MB was
// dci_lessons.lance/_versions/ (96% garbage; data/ is only 79MB across 10,066
// ~8KB fragments). Brian's machine shows the same shape (963MB / 812MB
// versions). Unbounded on both axes: disk grows forever, and every open/query
// walks a huge manifest set on the one lane cat-1/cat-3 recall depends on.
//
// PROVEN SAFE in the sandbox before this hook existed:
//   rows 11100 -> 11100 (0 loss) · parity drift 0/60 · search median
//   180.6ms -> 3.4ms (53x) · du 10G -> 9.1G · versions 17800 -> 14268
//   · optimize() itself takes ~68s on the 11k-fragment copy.
//
// DISCIPLINE: `table.optimize(...)` is called from EXACTLY ONE place in the
// codebase — _optimizeOne() below. Never delete the vectors/ directory by
// hand; LanceDB drives compaction and version pruning itself.
//
// Env gates (all optional):
//   YOY_SEMANTIC_OPTIMIZE_DAYS    retention window in days (default 7;
//                                 set 0 to disable the hook entirely)
//   YOY_SEMANTIC_OPTIMIZE_HOURS   schedule interval (default 24, min 1)
//   YOY_SEMANTIC_OPTIMIZE_FIRST_MS  delay before the first run after init
//                                 (default 10min — lets boot-critical work
//                                 finish before a ~1min compaction starts)
//
// Structure follows the seam family pattern (semantic-backfill-methods.js /
// semantic-core-methods.js): a dummy class holds the prototype method,
// attachSemanticOptimize(proto) grafts it onto DCISemantic.

const { TABLE_NAME, LESSON_TABLE_NAME } = require("./semantic-consts.js");

// ─── env config ────────────────────────────────────────────────────────────
// Number("") is 0 and Number(undefined) is NaN — both must fall back to the
// default, never silently disable (0 days) or NaN-cripple the schedule.
function _envNum(name, def) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

const RETENTION_DAYS = _envNum("YOY_SEMANTIC_OPTIMIZE_DAYS", 7);
const INTERVAL_HOURS = Math.max(1, _envNum("YOY_SEMANTIC_OPTIMIZE_HOURS", 24));
const FIRST_RUN_MS = Math.max(0, _envNum("YOY_SEMANTIC_OPTIMIZE_FIRST_MS", 10 * 60 * 1000));
const INTERVAL_MS = INTERVAL_HOURS * 3600000;
const DAY_MS = 86400000;

// ─── module state (W1110-A19: rebindable, never closed over) ───────────────
// Same lesson as the RAM governor: a module-level timer that captures `owner`
// in its closure retains the FIRST DCISemantic instance forever. Owner/log are
// rebound on every startOptimizeSchedule() and dropped on teardown.
let _timer = null;
let _owner = null;
let _log = null;
let _running = false; // single-flight: a scheduled tick never stacks on a live run
let _lastRunAt = 0;
let _runs = 0;

/**
 * Compact + prune ONE table. THE only `table.optimize` call site in the repo.
 * Row-count parity is asserted every run: optimize() is metadata-only, so a
 * changed count means something ELSE wrote concurrently — alarm, never silent.
 */
async function _optimizeOne(log, name, table, cutoff) {
  const before = await table.countRows();
  const t0 = Date.now();
  await table.optimize({ cleanupOlderThan: cutoff, deleteUnverified: false });
  const after = await table.countRows();
  const ms = Date.now() - t0;
  if (after !== before) {
    log.error(
      "optimize " + name + ": ROW COUNT CHANGED " + before + " -> " + after +
        " (concurrent writer? investigate) — retention window kept, no rows deleted by optimize",
    );
  } else {
    log.info("optimize " + name + ": rows " + before + " unchanged, " + ms + "ms, retention " + RETENTION_DAYS + "d");
  }
  return { name, before, after, ms };
}

class SemanticOptimizeMethods {
  /**
   * Run compaction + version pruning on both tables NOW.
   * Single-flight: returns null immediately if a run is already in progress.
   * @returns {Promise<Array<{name,before,after,ms}>|null>}
   */
  async optimizeNow(reason) {
    const log = (this && this._log) || _log;
    if (_running) {
      if (log) log.info("optimize skipped (" + (reason || "?") + ") — a run is already in flight");
      return null;
    }
    if (!(RETENTION_DAYS > 0)) {
      if (log) log.debug("optimize disabled — YOY_SEMANTIC_OPTIMIZE_DAYS<=0");
      return null;
    }
    _running = true;
    try {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS);
      const targets = [
        { name: TABLE_NAME, table: this && this._table },
        { name: LESSON_TABLE_NAME, table: this && this._lessonTable },
      ].filter((t) => t.table);
      if (targets.length === 0) {
        if (log) log.debug("optimize skipped (" + (reason || "?") + ") — no open tables yet");
        return [];
      }
      const results = [];
      for (const t of targets) {
        try {
          results.push(await _optimizeOne(log || console, t.name, t.table, cutoff));
        } catch (err) {
          // Bounded trail: one warn per table per run. The schedule retries on
          // the next tick — no retry loop here, no death spiral.
          if (log) {
            log.warn("optimize " + t.name + " failed (next run in " + INTERVAL_HOURS + "h): " + ((err && err.message) || err));
          }
        }
      }
      _lastRunAt = Date.now();
      _runs++;
      return results;
    } finally {
      _running = false;
    }
  }
}

function _fire() {
  const log = _log;
  const owner = _owner;
  if (!log || !owner) return; // teardown raced a queued tick — exit quietly
  // Fire-and-forget: a slow run (68s on a fragmented DB) must not delay the
  // rearm; the single-flight flag in optimizeNow() prevents overlap anyway.
  Promise.resolve(owner.optimizeNow("scheduled")).catch((e) =>
    log.warn("scheduled optimize crashed: " + ((e && e.message) || e)),
  );
  _timer = setTimeout(_fire, INTERVAL_MS);
  if (_timer.unref) _timer.unref();
}

/**
 * Arm the daily optimize schedule. Settle-once semantics: rebinds owner/log
 * unconditionally (hot-restart safety), returns true only when a NEW timer
 * was actually armed. Disabled (RETENTION_DAYS<=0) is a clean no-op.
 */
function startOptimizeSchedule(log, owner) {
  _owner = owner || null;
  _log = log || null;
  if (!(RETENTION_DAYS > 0)) {
    // [T2-AX 2026-11-15] Eric's vectors/ hit 10G with retention landed-but-never-
    // armed — silence at arming time hid the fact that no pruning would run.
    // Say WHY the guard is off, or the next audit greps a log for nothing.
    if (log) log.warn("[T2-AM] version-retention DISABLED (YOY_SEMANTIC_OPTIMIZE_DAYS<=0) — vector versions will grow unbounded");
    return false;
  }
  if (_timer) {
    if (log) log.info("[T2-AM] optimize schedule already armed (interval " + INTERVAL_HOURS + "h, retention " + RETENTION_DAYS + "d)");
    return false;
  }
  _timer = setTimeout(_fire, Math.max(1000, FIRST_RUN_MS));
  if (_timer.unref) _timer.unref();
  // [T2-AX] Arming evidence: first run fires at a timestamp, not a guess.
  if (log) log.info("[T2-AM] optimize schedule ARMED — first run in " + Math.round(Math.max(1000, FIRST_RUN_MS) / 60000) + "min, then every " + INTERVAL_HOURS + "h, retention " + RETENTION_DAYS + "d");
  return true;
}

/**
 * Settle-once teardown — safe to call unconditionally from dispose(); the 2nd
 * call is a clean no-op. Releases the timer and drops the owner reference so
 * a dead DCISemantic can never be pinned by this module.
 */
function stopOptimizeSchedule() {
  let released = false;
  if (_timer) {
    clearTimeout(_timer);
    _timer = null;
    released = true;
  }
  _owner = null;
  _log = null;
  _running = false;
  return released;
}

/** Observable state for pins/tests — never mutates anything. */
function optimizeState() {
  return {
    enabled: RETENTION_DAYS > 0,
    retentionDays: RETENTION_DAYS,
    intervalHours: INTERVAL_HOURS,
    firstRunMs: FIRST_RUN_MS,
    timerArmed: !!_timer,
    running: _running,
    runs: _runs,
    lastRunAt: _lastRunAt,
  };
}

function attachSemanticOptimize(proto) {
  if (!proto) return;
  proto.optimizeNow = SemanticOptimizeMethods.prototype.optimizeNow;
}

module.exports = {
  attachSemanticOptimize,
  startOptimizeSchedule,
  stopOptimizeSchedule,
  optimizeState,
};
