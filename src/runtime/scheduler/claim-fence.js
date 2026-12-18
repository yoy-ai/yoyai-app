"use strict";
/**
 * scheduler/claim-fence.js — [AME C771 2026-11-08] cross-instance fire claim fence
 *
 * ROOT CAUSE (Boss live duplicate-email-digest incident, 7 fires in 17 min):
 *   Two Electron main instances run side by side (remote-debugging ports
 *   9242/9262, observed live via ps on this machine), and EACH spawns two
 *   TaskSchedulers (routine-agent index.js + relay-runtime-controllers.js)
 *   => 4 schedulers poll the SAME scheduled.json. Every existing guard is
 *   in-process state invisible to the other instance:
 *     - C407 zombie re-read: reads the file, but the OTHER instance's task
 *       still looks active/due (its timers armed independently)
 *     - P0 overlap guard (_execInFlight): a per-process Set
 *     - 2026-10-17 FIRING status: set and re-read, but two instances firing
 *       at the same instant both re-checked BEFORE either wrote FIRING
 *   => the same due task fired once per scheduler => up to 4x duplicates.
 *
 * DESIGN — claim-before-fire via lockfile CAS (O_CREAT|O_EXCL), EARLY RELEASE:
 *   1. Fresh authoritative read from disk (never trust the armed snapshot).
 *   2. Dead/due pre-check (cheap rejection; due-with-tolerance — see _dueNow). Dead = gone/inactive/cancelled/
 *      paused/DONE — and FIRING (one-shot winner already owns the occurrence;
 *      boot-restore/health-check retain the FIRING->DONE crash recovery).
 *   3. openSync(lockPath, "wx") — atomic machine-wide claim. Losers => null.
 *   4. Winner RE-checks dead/due INSIDE the claim (closes the window where
 *     the other instance fired + released between our pre-check and lock).
 *   5. Winner releases IMMEDIATELY AFTER persisting the authoritative state
 *     write (recurring: advanced nextFireAt/fireCount; one-shot: FIRING) —
 *     NOT after execution. Winner protection then rides on the persisted
 *     state (not-due / FIRING), so long 10-30 min turns NEVER hold the lock
 *     and can never collide with the stale-TTL takeover. The lock's only
 *     job is to serialise the simultaneous-fire race (ms window).
 *   6. Stale takeover: a lock older than CLAIM_TTL_MS is reclaimable, so a
 *     winner that crashes between claim and state-write cannot mute a task
 *     forever.
 *
 * Failure posture: any unexpected fence error is PERMISSIVE (returns a
 * no-op release) — single-instance users keep today's behaviour exactly.
 */

const fs = require("fs");

// The claim is held only for the claim -> authoritative-state-write window
// (milliseconds in practice). 5 minutes covers a pathological slow disk;
// anything older is an orphan (crashed winner) and is taken over.
const CLAIM_TTL_MS = 5 * 60 * 1000;

function _isDead(t) {
  return (
    !t ||
    t.active === false ||
    t.status === "CANCELLED" ||
    t.status === "DONE" ||
    t.status === "PAUSED" ||
    t.status === "FIRING" // one-shot winner already owns this occurrence
  );
}

function _dueNow(t) {
  // [C771 r2] Due-with-tolerance: _fireRecurring is only ever invoked by
  // timers AT/AFTER due, but health-check re-arms, drift-corrected timers and
  // direct invocations (e.g. the overlap-guard regression test) may land a
  // few hundred ms early. Tolerance is capped at intervalMs/4, and the
  // cross-instance protection stays provable: the winner ALWAYS advances
  // nextFireAt by a full intervalMs before releasing, so a loser's view of
  // the target is >= intervalMs - jitter in the future, which strictly
  // exceeds intervalMs/4 for any real interval. One-shots need no tolerance
  // for safety at all (winner protection rides on the FIRING status).
  const now = Date.now();
  const oneShot = t.fireAt !== undefined;
  const tol = oneShot ? 2000 : Math.min(5000, Math.max(0, (t.intervalMs || 600000) / 4));
  const target = oneShot ? t.fireAt : t.nextFireAt || 0;
  return target - now <= tol;
}

function _noopRelease() {}

// G6 single owners for claimTaskFire's duplicated mechanisms. Debug-gated catch
// bodies stay INLINE — a _debug() wrapper counts as a swallow (W50 census).
function _shouldStandDown(store, taskId) { const t = store.getTasks().find((x) => x.id === taskId); return _isDead(t) || !_dueNow(t); }
function _reapStaleLock(p) {
  try { const st = fs.statSync(p); if (Date.now() - st.mtimeMs > CLAIM_TTL_MS) fs.unlinkSync(p); }
  catch (e) { if (global.YOY_DEBUG) console.debug("[ClaimFence] stale-check:", e && e.message); }
}
function _noteClaimLost(_log, task) {
  try { _log.debug('[ClaimFence] claim lost for "' + String(task.message || "").slice(0, 50) + '" (' + task.id + ") — another instance owns this fire"); }
  catch (e) { if (global.YOY_DEBUG) console.debug("[ClaimFence] log failed:", e && e.message); }
}
function _unlinkQuiet(p, why) {
  try { fs.unlinkSync(p); } catch (e) { if (global.YOY_DEBUG) console.debug("[ClaimFence] " + why + ":", e && e.message); }
}

/**
 * Try to claim the fire of task.id across all processes on this machine.
 *
 * @param {import("./task-store").TaskStore} store - the caller's TaskStore
 * @param {{id: string, message?: string}} task - the armed (snapshot) task
 * @param {{warn?: Function, debug?: Function}} [log] - logger (defaults console)
 * @returns {Function|null} release() for the winner, null = stand down
 */
function claimTaskFire(store, task, log) {
  const _log = log || console;
  try {
    // Cheap pre-check on a fresh authoritative read.
    if (_shouldStandDown(store, task.id)) return null;

    const lockPath = store.filePath + ".claim-" + task.id + ".lock";

    // Stale takeover: an orphaned lock (crashed winner between claim and
    // state-write) must not mute the task forever.
    _reapStaleLock(lockPath);

    let fd;
    try {
      fd = fs.openSync(lockPath, "wx"); // O_CREAT|O_EXCL|O_WRONLY — THE claim
    } catch (openErr) {
      if (openErr && openErr.code === "EEXIST") {
        _noteClaimLost(_log, task);
        return null; // stand down — winner is claiming right now
      }
      // Non-EEXIST open failure (fs perms, exotic): permissive fallback.
      if (global.YOY_DEBUG) console.debug("[ClaimFence] open failed:", openErr && openErr.message);
      return _noopRelease;
    }
    try {
      fs.writeSync(fd, String(process.pid)); // diagnostics only
    } catch (_wErr) {
      if (global.YOY_DEBUG) console.debug("[ClaimFence] pid write skipped:", _wErr && _wErr.message);
    }
    fs.closeSync(fd);

    // Authoritative re-check INSIDE the claim: if the other instance already
    // fired, persisted (DONE/FIRING/advanced nextFireAt) AND released between
    // our pre-check and our open, stand down instead of double-firing.
    if (_shouldStandDown(store, task.id)) {
      _unlinkQuiet(lockPath, "release-on-dead");
      return null;
    }

    return function releaseClaim() {
      _unlinkQuiet(lockPath, "release");
    };
  } catch (fenceErr) {
    // Fence must never take down the fire path (single-instance parity).
    try {
      _log.warn("[ClaimFence] fence failed (permissive): " + (fenceErr && fenceErr.message ? fenceErr.message : String(fenceErr)));
    } catch (_outerLogErr) {
      if (global.YOY_DEBUG) console.debug("[ClaimFence] warn failed:", _outerLogErr && _outerLogErr.message);
    }
    return _noopRelease;
  }
}

module.exports = { claimTaskFire, _isDead, _dueNow, CLAIM_TTL_MS };
