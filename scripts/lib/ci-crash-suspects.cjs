/* scripts/lib/ci-crash-suspects.cjs
 *
 * WHY THIS EXISTS (Fay, 2026-12-13)
 * ---------------------------------
 * scripts/ci-shard-runner.cjs phase 1b handles the nasty red: every row in the
 * vitest artifact says "passed", yet the shard exited non-zero — a worker died
 * and took its file's name with it. Phase 1b replays candidate files in
 * isolation to name the culprit.
 *
 * The candidate list had a silent bug. It selected the right set (42 files on
 * the artifact from run 48186633336) and then did:
 *
 *     .slice(-K)          // K = CI_CRASH_SUSPECTS, default 8
 *
 * `.slice(-K)` keeps the LAST K entries in the artifact's order — which is
 * alphabetical by file path, NOT by any measure of suspicion. The strongest
 * suspects of all, files that never started a single test (a worker died
 * *before* them: endTime - startTime <= 0), usually sit early in that
 * alphabetical order and were therefore the first thing sliced away. The 8
 * files that survived were replayed, all came back clean, and phase 1b printed
 * `crashed workers: (none named)` — the report actively pointed away from the
 * culprit and suggested a next step (maxForks=1) that cannot help a file which
 * never started.
 *
 * WHAT IT DOES NOW
 * ----------------
 * Suspicion order, not file order:
 *   1. files that never started (duration <= 0) — always replayed FIRST, and
 *      never crowded out by files that merely ended late;
 *   2. files that ended within LATE_WINDOW_MS of the last file — the crash
 *      could be their teardown — newest-ending first.
 * The replay budget K still bounds total work, but a never-started file is
 * never dropped in favour of a late-ending one. Files beyond the budget are
 * still NAMED (see `named`), because a name we cannot replay is still a lead.
 *
 * This module is deliberately pure and dependency-free so it can be tested
 * without spawning vitest (the runner auto-runs phase 1 on require).
 */

"use strict";

const LATE_WINDOW_MS = 8000;

function _name(row) {
  return String((row && (row.name || row.file)) || "");
}

/** true when the row carries no usable timing pair */
function _untimed(row) {
  return !row || !Number.isFinite(row.endTime) || !Number.isFinite(row.startTime);
}

/**
 * A file that never started reports zero (or inverted) duration. This is the
 * signature of a worker that died before dispatching its first test file.
 */
function _neverStarted(row) {
  if (_untimed(row)) return false;
  return row.endTime - row.startTime <= 0;
}

/**
 * @param {Array<{name?:string,file?:string,startTime?:number,endTime?:number,status?:string}>} rows
 * @param {number} K  replay budget (CI_CRASH_SUSPECTS)
 * @returns {{suspects:string[], neverStarted:string[], late:string[], named:string[], lastEnd:number, budget:number, truncated:number}}
 */
function selectCrashSuspects(rows, K) {
  const budget = Math.max(1, Math.floor(Number(K)) || 8);
  const timed = (Array.isArray(rows) ? rows : []).filter((r) => !_untimed(r));

  if (timed.length === 0) {
    return { suspects: [], neverStarted: [], late: [], named: [], lastEnd: 0, budget, truncated: 0 };
  }

  const lastEnd = timed.reduce((m, r) => Math.max(m, r.endTime), 0);

  // 1. never started — the prime suspects, in artifact order
  const neverStarted = [];
  for (const r of timed) {
    if (!_neverStarted(r)) continue;
    const n = _name(r);
    if (n && !neverStarted.includes(n)) neverStarted.push(n);
  }

  // 2. ended in the last 8s — teardown could be the crash; newest first
  const late = timed
    .filter((r) => r.endTime - r.startTime > 0 && lastEnd - r.endTime < LATE_WINDOW_MS)
    .sort((a, b) => b.endTime - a.endTime)
    .map(_name)
    .filter((n, i, a) => n && a.indexOf(n) === i);

  // Budget: never-started files take their slots first, then late enders fill up.
  const suspects = neverStarted.slice(0, budget);
  for (const f of late) {
    if (suspects.length >= budget) break;
    if (!suspects.includes(f)) suspects.push(f);
  }

  // Everything we consider a lead — including any that did not fit the budget,
  // so the report can name them instead of silently forgetting them.
  const named = [];
  for (const f of [...neverStarted, ...late]) if (!named.includes(f)) named.push(f);

  return {
    suspects,
    neverStarted,
    late,
    named,
    lastEnd,
    budget,
    truncated: Math.max(0, named.length - suspects.length),
  };
}

module.exports = { selectCrashSuspects, LATE_WINDOW_MS };
