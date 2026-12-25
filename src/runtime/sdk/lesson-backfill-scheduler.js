/**
 * [AME C312] Lesson backfill scheduler — extracted verbatim from agent.js
 * constructor _p2 wiring (P1-b semantic zone). Behaviour preserved:
 *   - versioned flag re-arms on version mismatch (stale/partial runs retry),
 *   - flag written ONLY when a run completes (missing === 0),
 *   - every failure path non-fatal,
 *   - 45s boot delay (embedder boots after first message),
 *   - 1,000 files per launch (resumable — RAM-friendly vs live chat).
 */
const fs = require("fs");
const path = require("path");
const { getPath, getDciLearningDir } = require("../paths"); // CI-RED 2026-10-25: yoy/no-hardcoded-data-paths
// [P0-R1 2026-11-02] Reuse the SAME resolver the prompt uses, so the index
// and the injected title list can never drift apart again.
const { resolveDnaDir } = require("../loop-engine/dna-loader");

// [lesson-hit 2026-12-22] v4 — dir set gained the fleet hub (internal-docs/learning).
// MEASURED: hub = 13,383 md on David, only 2,596 in dci_lessons (19.4%) while
// shared-knowledge/learning and the DNA pack were 100%. Bump re-arms every
// profile ONCE so the newly-covered dir actually gets embedded.
const BACKFILL_VERSION = 4;

// [P0-R2 2026-11-02] Weekly re-arm. Before this, a COMPLETED run wrote the flag
// and nothing ever re-armed it again: lessons captured later (user lesson store,
// HQ sync, OTA pack swap) never entered the vector index. A completed flag older
// than this re-arms; dedup-by-lessonKey keeps the re-run cheap (0 embeds).
const RETRY_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// [LaneB 2026-11-09 b24] §5 — flag read/write failures were silent: a lost
// completion flag silently re-arms a 1,000-file embed pass on every boot.
// Counters + warn-once via the injected logger; fail-open unchanged.
let backfillFlagReadFailures = 0;
let backfillFlagWriteFailures = 0;
let _backfillFlagWarned = false;
function _backfillWarnOnce(loggerRef, msg) {
  if (_backfillFlagWarned) return;
  _backfillFlagWarned = true;
  const fn = (loggerRef && loggerRef.warn) || (loggerRef && loggerRef.debug) || console.warn;
  fn.call(loggerRef || console, "[SDK:Agent] " + msg);
}
function __getLaneBBackfillCountersForTest() {
  return { backfillFlagReadFailures, backfillFlagWriteFailures };
}

function scheduleLessonBackfill({ semantic, dataDir, logger }) {
  // Standalone hardening (C312): production call-site guards p2Semantic itself,
  // but a null/dead semantic here must never arm a 45s timer that throws later.
  if (!semantic || typeof semantic.backfillLessons !== "function") return;
  // [P2] One-time backfill — embed existing lesson/failure .md files
  // (memories root holds 1,196 real memory records with ZERO vector
  // coverage until now). [W3a 2026-10-22] The one-shot flag was the
  // trap: the 2026-08-23 run pointed at profile/memories only (the
  // failure-lesson root), embedded 1,187 files, wrote the flag — and
  // dci/learning (3,476 durable lessons) was never opened. The flag
  // then guaranteed it would never be retried. Now:
  //   - BOTH dirs are passed (root failures + dci/learning),
  //   - the flag carries a version, so a stale/partial run re-arms,
  //   - the flag is only written when nothing is left missing, and
  //   - never when the index refused everything (total failure).
  try {
    const memRoot = path.join(getPath("profileDir", dataDir), "memories"); // CI-RED 2026-10-25: yoy/no-hardcoded-data-paths
    // [flag-home 2026-12-22] Was memRoot/dci/vectors — the LEGACY stub dir (index-health-probe:
    // "legacy stub (1 file, 61 bytes, 59.5d old)") while the LIVE index is <dataDir>/vectors
    // (paths.js dciVectors). The completion flag now sits beside the table it describes.
    const flagPath = path.join(getPath("dciVectors", dataDir), ".lessons-backfilled");
    let flagState = null;
    try {
      flagState = JSON.parse(fs.readFileSync(flagPath, "utf8"));
    } catch (_e) {
      // [LaneB 2026-11-09 b24] §5 — a MISSING flag is the normal first-run
      // case (no signal needed); an EXISTING but unreadable/corrupt flag is
      // a genuine integrity failure and must be visible. Re-arm either way.
      flagState = null;
      if (fs.existsSync(flagPath)) {
        backfillFlagReadFailures += 1;
        _backfillWarnOnce(
          logger,
          "lesson backfill flag unreadable — treating as stale, backfill will re-run (" +
            (_e?.message || "unknown") +
            ")",
        );
      }
    }
    // [P0-R2] stale = never run, version bump, OR last completion older than a week
    const flagAt = flagState && flagState.at ? Date.parse(flagState.at) : NaN;
    const flagAge = Number.isFinite(flagAt) ? Date.now() - flagAt : Infinity;
    const flagStale = !(flagAge <= RETRY_AFTER_MS); // NaN/Infinity → stale
    // [2026-12-05 incident] A "complete" flag with indexed:0 + skipped>0 is
    // UNVERIFIED: it is byte-identical to BOTH a healthy dedup re-run's result
    // AND a fake flag written over an empty/wiped table (live 2026-12-03
    // 20:58/20:59: two profiles claimed 4,532/4,707 skipped while dci_lessons
    // held 6 rows). The flag alone cannot prove the table holds the keys, so
    // distrust it and re-arm. Genuine flag: the re-run is one dedup scan
    // (readdir + key query, zero embeds). Fake flag: 4,526 lessons un-stranded.
    // Asymmetric cost — always re-verify.
    const zeroIndexedUnverified = !!flagState && (flagState.indexed | 0) === 0 && (flagState.skipped | 0) > 0;
    if (zeroIndexedUnverified) {
      _backfillWarnOnce(
        logger,
        "lesson backfill flag is zero-indexed (indexed:0, skipped:" +
          (flagState.skipped | 0) +
          ") — unverified, re-running to confirm table coverage",
      );
    }
    if (!flagState || flagState.v !== BACKFILL_VERSION || flagStale || zeroIndexedUnverified) {
      const learnDir = path.join(memRoot, "dci", "learning");
      // [P0-R1 2026-11-02] THE ROOT CAUSE: the prompt injects lesson titles from the
      // DNA PACK (resources/yoy-dna/lessons — 572 files) but this backfill only ever
      // indexed profile/memories + dci/learning (0 files on a standard install).
      // Disjoint sets → searchLessons() could never return a lesson the model had
      // actually seen. Index the exact directory the prompt reads from.
      const dirs = [memRoot, learnDir];
      // [lesson-hit 2026-12-22] MEASURED GAP (David, dci_lessons=11,766 rows):
      // the fleet hub internal-docs/learning was NEVER in this list — 13,383 md
      // files of which only 2,596 (19.4%) had a vector row, while dci/learning
      // (7,001) and the DNA pack (145) were 100%. getDciLearningDir() is the SAME
      // resolver the prompt uses (internal-docs → shared-knowledge → local), so
      // the index set and the prompt set can never drift apart again.
      try {
        const hubDir = getDciLearningDir(dataDir);
        if (hubDir && !dirs.includes(hubDir)) dirs.push(hubDir);
      } catch (e) {
        // Not an empty catch (w1116 ratchet): hub resolve is optional, log why.
        logger.debug("[SDK:Agent] hub lesson dir resolve failed: " + (e?.message || e));
      }
      try {
        const dnaDir = resolveDnaDir();
        if (dnaDir) dirs.push(path.join(dnaDir, "lessons"));
      } catch (_) {
        /* non-fatal — memRoot+learnDir still run */
      }
      setTimeout(() => {
        // [lesson-coverage 2026-12-22] Was ONE 1,000-file batch per boot.
        // MEASURED gap: fleet hub alone is 14,801 md → 23,154 lessons on disk,
        // only 12,988 rows in the index (56%) after a full day of uptime —
        // finishing needed ~10 restarts. Now the run keeps taking batches in
        // the background until missing === 0, pausing between batches so the
        // embedder never fights the live chat for RAM/CPU. Still resumable:
        // a restart mid-run re-arms the flag and continues from what is
        // already indexed (dedup by lesson key → 0 re-embeds).
        const BATCH = 1000;
        const MAX_BATCHES = 60; // hard ceiling per boot (60k files)
        const PAUSE_MS = 3000;
        const acc = { indexed: 0, skipped: 0, total: 0, missing: 0 };
        let batches = 0;
        let stalls = 0; // consecutive batches that indexed nothing

        const runBatch = () => {
          batches += 1;
          semantic
            .backfillLessons(dirs, BATCH)
            .then((r) => {
              const batchIndexed = r.indexed | 0;
              acc.indexed += batchIndexed;
              acc.skipped = r.skipped | 0; // already-indexed count (cumulative from scan)
              acc.total = r.total | 0;
              acc.missing = r.missing | 0;
              const complete = acc.missing === 0 && acc.indexed + acc.skipped > 0;
              // Stall guard: two batches in a row that index nothing (embedder
              // down / everything quarantined) → stop instead of spinning.
              stalls = batchIndexed === 0 ? stalls + 1 : 0;
              const more = !complete && stalls < 2 && batches < MAX_BATCHES;
              if (complete) {
                try {
                  fs.writeFileSync(
                    flagPath,
                    JSON.stringify(
                      {
                        at: new Date().toISOString(),
                        v: BACKFILL_VERSION,
                        indexed: acc.indexed,
                        skipped: acc.skipped,
                        total: acc.total,
                        missing: 0,
                      },
                      "utf8",
                    ),
                  );
                } catch (_e) {
                  // [LaneB 2026-11-09 b24] §5 — a lost completion flag re-runs
                  // a 1,000-file embed pass on every boot. Count + warn.
                  backfillFlagWriteFailures += 1;
                  _backfillWarnOnce(
                    logger,
                    "lesson backfill completion flag write failed — backfill will re-run next launch (" +
                      (_e?.message || "unknown") +
                      ")",
                  );
                }
              }
              logger.debug(
                "[SDK:Agent] Lesson backfill batch " +
                  batches +
                  ": " +
                  batchIndexed +
                  " indexed / " +
                  acc.skipped +
                  " skipped / " +
                  acc.missing +
                  " missing of " +
                  acc.total +
                  (complete
                    ? " — COMPLETE"
                    : more
                      ? " — next batch in " + PAUSE_MS + "ms"
                      : " — stopping, resumes next launch"),
              );
              if (more) setTimeout(runBatch, PAUSE_MS);
            })
            .catch((e) => logger.debug("[SDK:Agent] Lesson backfill non-fatal: " + e.message));
        };
        runBatch();
      }, 45 * 1000); // 45s — embedder boots after first message, not at t=0
    }
  } catch (_) {
    /* non-fatal */
  }
}

module.exports = { scheduleLessonBackfill, __getLaneBBackfillCountersForTest, BACKFILL_VERSION };
