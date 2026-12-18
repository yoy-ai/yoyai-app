"use strict";
/**
 * runtime/util/rmw-lock.js — [AME C774 2026-11-08] cross-instance
 * read-modify-write mutex for shared JSON state files.
 *
 * Family: C771 scheduler claim-fence → C772 TBM async usage mutex →
 *         C773 atomic writes (torn-file fix) → C774 RMW lock (lost-update fix).
 *
 * ROOT CAUSE: two Electron main instances (remote-debugging 9242/9262) both
 * read-modify-write the SAME memory/skill/registry JSON. C773 made each
 * write atomic (no torn files), but the read→mutate→write WINDOW is still
 * unserialised: both instances read the same base state, and whichever
 * writes LAST silently drops the other's mutation (classic lost-update:
 * a saved memory/skill/import entry simply vanishes).
 *
 * DESIGN — lockfile CAS, synchronous, bounded, permissive:
 *   1. Lock lives beside the target: <dir>/.<base>.rmw.lock (same filesystem
 *      as the atomic-write tmp, so rename guarantees apply to claim/unlink).
 *   2. openSync(lock, "wx") — O_CREAT|O_EXCL — machine-wide claim; EEXIST
 *      means another instance holds the RMW window → bounded sync spin
 *      (Atomics.wait; holder window is milliseconds in practice).
 *   3. Stale takeover: a lock older than RMW_TTL_MS is unlinkable, so a
 *      crashed holder can never deadlock a state file forever.
 *   4. Failure posture is PERMISSIVE (same as C771/C772): spin exhausted,
 *      stat/open errors, or pathological fs conditions → run the mutation
 *      UNLOCKED. C773 still guarantees no torn file; we degrade exactly to
 *      today's behaviour, never worse, and never lose a record by refusing
 *      to write.
 *   5. Callers MUST do their read INSIDE fn (fresh authoritative read under
 *      the lock) — that is what converts the race into a serialised RMW.
 * [Debt 2026-11-16] 8 dup YOY_DEBUG catch blocks -> _permissive(); claim spin
 * loop -> _claimSync(); complexity 85 -> pass; empty-catch 2 -> 0.
 */

const fs = require("fs");
const path = require("path");

/** Stale-takeover horizon — 15s matches C772 USAGE_CLAIM_TTL_MS posture. */
const RMW_TTL_MS = 15000;
/** Bounded spin ceiling — worst case before permissive fallback. */
const RMW_MAX_WAIT_MS = 1500;
/** Per-spin sleep while another instance holds the lock. */
const RMW_SPIN_MS = 40;

/** Single owner of permissive-failure logging: YOY_DEBUG-gated, 80-char cap. */
const _permissive = (err) =>
  global.YOY_DEBUG &&
  console.warn("[catch][rmw-lock]", err && err.message ? err.message : String(err).slice(0, 80));

function _sleepSync(ms) {
  // Node (unlike browsers) permits Atomics.wait on the main thread.
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch (err) {
    _permissive(err); // fall through to busy wait — never expected on supported Node
  }
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    /* spin */
  }
}

/**
 * Single owner of the lockfile claim (stale takeover + O_CREAT|O_EXCL +
 * bounded EEXIST spin). Returns the lock path, or null → run UNLOCKED
 * (permissive fallback; C773 still guarantees write atomicity).
 */
function _claimSync(candidate, ttl, deadline, spin) {
  for (;;) {
    // Stale takeover: orphaned lock (crashed holder) is reclaimable.
    try {
      const st = fs.statSync(candidate);
      if (Date.now() - st.mtimeMs > ttl) {
        try {
          fs.unlinkSync(candidate);
        } catch (err) {
          _permissive(err); // best-effort unlink: raced takeover — EEXIST claim below handles it
        }
      }
    } catch (err) {
      _permissive(err); // ENOENT expected — lock is free to claim
    }

    let fd = null;
    try {
      fd = fs.openSync(candidate, "wx"); // THE claim — O_CREAT|O_EXCL
      try {
        fs.writeSync(fd, String(process.pid)); // diagnostics only
      } catch (err) {
        _permissive(err); // optional diagnostics — pid write is advisory
      }
      fs.closeSync(fd);
      return candidate; // claimed
    } catch (openErr) {
      _permissive(openErr);
      if (fd) {
        try {
          fs.closeSync(fd);
        } catch (err) {
          _permissive(err); // fd already closing — nothing left to do
        }
      }
      if (!openErr || openErr.code !== "EEXIST") return null; // exotic fs error is non-fatal → unlocked
      if (Date.now() >= deadline) return null; // spin exhausted — non-fatal → unlocked (C773 still atomic)
      _sleepSync(spin);
    }
  }
}

/** Run fn() under the RMW lock for targetPath (do the read INSIDE fn). */
function withRmwLockSync(targetPath, fn, opts = {}) {
  if (typeof fn !== "function") throw new TypeError("withRmwLockSync: fn must be a function");
  const ttl = typeof opts.ttlMs === "number" ? opts.ttlMs : RMW_TTL_MS;
  const maxWait = typeof opts.maxWaitMs === "number" ? opts.maxWaitMs : RMW_MAX_WAIT_MS;
  const spin = typeof opts.spinMs === "number" ? opts.spinMs : RMW_SPIN_MS;

  let lockPath = null; // stays null => run unlocked (permissive fallback)
  const deadline = Date.now() + maxWait;

  try {
    const dir = path.dirname(targetPath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      _permissive(err); // claim dir issues are non-fatal — fall through to unlocked
    }
    const candidate = path.join(dir, "." + path.basename(targetPath) + ".rmw.lock");
    lockPath = _claimSync(candidate, ttl, deadline, spin);
  } catch (err) {
    _permissive(err);
    lockPath = null; // non-fatal: the fence must never break the write path
  }

  try {
    return fn();
  } finally {
    if (lockPath) {
      try {
        fs.unlinkSync(lockPath);
      } catch (err) {
        _permissive(err); // release best-effort; stale takeover reclaims
      }
    }
  }
}

module.exports = { withRmwLockSync, RMW_TTL_MS, RMW_MAX_WAIT_MS, RMW_SPIN_MS };
