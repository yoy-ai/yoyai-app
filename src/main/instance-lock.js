/**
 * Instance lock — extracted from src/main.js (AME C168, HugoDay).
 * Multi-instance HQ (Brian+David+Eric): Electron requestSingleInstanceLock() is
 * GLOBAL, not per-userDataDir — this per-userDataDir file lock decides the true
 * owner. Function bodies moved VERBATIM from main.js L241-467 (2026-10-21);
 * instance-lock-war.test.js extracts them from this file's source text.
 *
 * HQ_CONFIG: main.js loads it at startup and NEVER reassigns after the lock
 * block (verified C168: zero `HQ_CONFIG =` occurrences past L241) — the
 * factory snapshot `config` is semantically identical to the live closure.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");

function createInstanceLock({ app, config }) {
  const HQ_CONFIG = config;

  // ── SINGLE INSTANCE LOCK — requestSingleInstanceLock() is GLOBAL, not per-userDataDir:
  // multi-instance HQ (Brian+David+Eric) → 2nd+ instance gets gotTheLock=false and exits.
  // Fix: file lock scoped per userDataDir; global Electron lock = first instance only.
  //
  // [p50] This lock used to live at {userData}/SingletonLock/lock — a DIRECTORY sitting on the
  // exact path Chromium needs for ITS singleton symlink, so every boot logged 5
  // process_singleton ERROR lines and Electron's focus/restore channel was permanently dead.
  // Single owner: our lock now lives under {userData}/locks/, and the legacy SingletonLock
  // layout is retired once, here at factory init (fail-open, retried next boot on failure).
  const _instanceLockDir = path.join(app.getPath("userData"), "locks");
  const _instanceLockFile = path.join(_instanceLockDir, "instance.lock");
  let _instanceLockFd = null;
  const _instanceLockPid = process.pid;

  // Ensure lock directory exists
  try {
    fs.mkdirSync(_instanceLockDir, { recursive: true });
  } catch (_) {
    // Fail-open: losing a recursive-mkdir race with a sibling instance is fine — trail it.
    console.warn(`[InstanceLock] Could not create lock dir ${_instanceLockDir}:`, _.message);
  }

  // Single owner: retire the legacy {userData}/SingletonLock layout (launch-backlog #50) so
  // Chromium can place its singleton symlink there again. Defers (warns once, retries next
  // boot) while a live OLD-layout instance still holds the legacy lock — the duplicate guard
  // must not break mid-upgrade. Non-recursive rmdir: anything unexpected in the dir aborts
  // retirement, which then retries next boot.
  function _retireLegacySingletonLockDir() {
    try {
      const legacyDir = path.join(app.getPath("userData"), "SingletonLock");
      if (!fs.existsSync(legacyDir)) return;
      const legacyFile = path.join(legacyDir, "lock");
      if (fs.existsSync(legacyFile)) {
        let holderAlive = false;
        try {
          const data = JSON.parse(fs.readFileSync(legacyFile, "utf8").trim());
          if (data && Number.isFinite(data.pid)) {
            try {
              process.kill(data.pid, 0); // throws ESRCH when the holder is dead
              holderAlive = true;
            } catch (e) {
              // Dead holder — stale legacy lock, safe to remove; trail it (no silent sinks).
              logger.debug(`[InstanceLock] Legacy lock holder PID ${data.pid} not alive (${e.message}) — retiring`);
            }
          }
        } catch (e) {
          // Invalid/unreadable JSON — stale legacy lock, safe to remove; trail it.
          logger.debug(`[InstanceLock] Legacy lock metadata unreadable (${e.message}) — retiring`);
        }
        if (holderAlive) {
          console.warn(
            "[InstanceLock] Legacy SingletonLock still held by a live instance — deferring retirement to next boot",
          );
          return;
        }
        fs.unlinkSync(legacyFile);
      }
      fs.rmdirSync(legacyDir);
      logger.debug("[InstanceLock] Retired legacy SingletonLock dir (p50) — Chromium singleton path is free");
    } catch (_) {
      console.warn("[InstanceLock] Legacy SingletonLock retirement deferred:", _.message);
    }
  }
  _retireLegacySingletonLockDir();

  // Try to acquire per-instance file lock
  function acquireInstanceLock() {
    // Single owner: stale-lock removal (recycled-PID / dead-PID / invalid-PID paths).
    function _removeStaleLockFile(trail) {
      try {
        fs.unlinkSync(_instanceLockFile);
      } catch (_) {
        // Fail-open: failed removal surfaces as EEXIST at the wx write below — trail it.
        console.warn(`[InstanceLock] Failed to remove ${trail} lock:`, _.message);
      }
    }

    /**
     * Is the live PID actually a YOY process?
     *
     * [2026-11-22 16:15 row #339] ROOT CAUSE of the second-instance lock steal: the old probe was a 100ms
     * SYNCHRONOUS spin around an ASYNCHRONOUS net.connect callback. The callback cannot run while the thread spins, so
     * `connected` was always false, the function always returned false, and the caller fell through to the lock-age
     * grace window (90s). A healthy instance that takes longer than 90s to finish booting (embedding model load, a busy
     * machine) was therefore "stolen" — measured live at lock-age 141s with both instances up.
     *
     * A synchronous question needs a synchronous answer: `ps` tells us whether the PID is an Electron/YOY process in a
     * few milliseconds and cannot be raced by the event loop. Same intent as before (never steal from a real sibling),
     * honest mechanism.
     */
    function _holderIsYoyProcess(pid) {
      try {
        const { execFileSync } = require("child_process");
        const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
          encoding: "utf8",
          timeout: 2000,
        }).trim();
        if (!cmd) return false;
        // YOY runs inside Electron (dev and packaged) — anything else at that PID is a recycled PID.
        return /Electron|yoyai|YOY/i.test(cmd);
      } catch (_) {
        // ps failed: the PID is gone (ESRCH) or ps is unavailable. Not a YOY holder either way.
        return false;
      }
    }

    // Single owner: stale-holder decision (lock-war fixes). true = stand down (verified YOY
    // holder or boot-grace window); false = steal (lock file removed here before returning).
    function _holderBlocksAcquisition(stalePid, parsedLock) {
      try {
        process.kill(stalePid, 0);
      } catch (_) {
        // Stale lock — owner process dead, safe to remove
        logger.debug(`[InstanceLock] Lock owner PID ${stalePid} dead (${_.message}) — removing stale lock`);
        _removeStaleLockFile("stale (dead-PID)");
        return false;
      }
      // PID alive — but YOY or recycled PID? macOS PID recycling means any process could own it.
      // [2026-11-22 16:18 row #339] Identity comes from the PROCESS, not from a port probe: see _holderIsYoyProcess.
      // [2026-11-24] Both branches called the same probe: the JSON payload is only a hint,
      // the process identity is the answer (legacy raw-PID locks included). Collapsed so the
      // reader sees one decision instead of a duplicated conditional (sonarjs/no-all-duplicated-branches).
      const isActuallyYoy = _holderIsYoyProcess(stalePid);

      if (isActuallyYoy) {
        logger.debug(`[InstanceLock] Lock held by PID ${stalePid} — verified YOY instance on port`);
        return true;
      }
      // Boot-grace: PID alive, port silent — could be a YOY instance still booting (port binds late).
      let _lockAgeMs = -1;
      if (parsedLock && parsedLock.ts) _lockAgeMs = Date.now() - parsedLock.ts;
      if (_lockAgeMs < 0) {
        console.log("[InstanceLock] Lock payload has no JSON ts — boot-grace age check skipped");
      }
      // A verified YOY holder blocks acquisition NO MATTER how old the lock is: age is only a proxy for "maybe still
      // booting", and a real sibling is the stronger fact. Measured failure mode without this: steal at 141s.
      if (_holderIsYoyProcess(stalePid)) {
        logger.debug(
          `[InstanceLock] PID ${stalePid} is a live YOY instance (lock ${Math.round(Math.max(_lockAgeMs, 0) / 1000)}s old) — standing down`,
        );
        return true;
      }
      if (_lockAgeMs >= 0 && _lockAgeMs < 90000) {
        logger.debug(
          `[InstanceLock] PID ${stalePid} alive, lock ${Math.round(_lockAgeMs / 1000)}s old (booting?) — standing down, not stealing`,
        );
        return true;
      }
      // PID alive but NOT YOY — recycled PID, safe to steal lock
      logger.debug(`[InstanceLock] PID ${stalePid} alive but not YOY — recycled PID, removing stale lock`);
      _removeStaleLockFile("recycled-PID");
      return false;
    }

    try {
      // Check for stale lock (process no longer running)
      if (fs.existsSync(_instanceLockFile)) {
        const raw = fs.readFileSync(_instanceLockFile, "utf8").trim();
        // Parse ONCE — legacy raw PID ("42532") or JSON ('{"pid":42532,...}')
        let parsedLock = null;
        let stalePid;
        try {
          parsedLock = JSON.parse(raw);
          stalePid = parsedLock.pid;
        } catch (_) {
          // Expected: legacy raw-PID format — trail keeps field diagnosis possible.
          logger.debug("[InstanceLock] Lock uses legacy raw-PID format");
          stalePid = parseInt(raw, 10);
        }
        if (stalePid && !Number.isNaN(stalePid)) {
          if (_holderBlocksAcquisition(stalePid, parsedLock)) {
            return false; // stand down — verified YOY holder or boot-grace window
          }
        } else {
          // Invalid PID in lock — remove it
          _removeStaleLockFile("invalid-PID");
        }
      }
      // Write our PID + timestamp + port (wx: fails if a sibling won the race)
      const _lockPort = HQ_CONFIG?.port || null;
      const lockPayload = JSON.stringify({
        pid: _instanceLockPid,
        ts: Date.now(),
        started: new Date().toISOString(),
        port: _lockPort,
      });
      fs.writeFileSync(_instanceLockFile, lockPayload, { flag: "wx" });
      _instanceLockFd = true;
      logger.debug(`[InstanceLock] Acquired lock (PID ${_instanceLockPid}) → ${_instanceLockFile}`);
      return true;
    } catch (e) {
      if (e.code === "EEXIST") {
        logger.debug(`[InstanceLock] Another instance already running (lock: ${_instanceLockFile})`);
        return false;
      }
      // Unexpected error — fail open
      console.warn("[InstanceLock] Lock check failed — starting anyway:", e.message);
      return true;
    }
  }

  // Single owner (backlog #51): recovery/reclaim write — payload + dir re-ensure.
  // Both heartbeat paths wrote this same recovered payload by hand; when the whole
  // {dataDir}/SingletonLock was gone the write threw ENOENT and the outer catch
  // warn-looped every 60s for the whole session. mkdir of an existing dir is a no-op.
  function _writeRecoveredLock() {
    fs.mkdirSync(_instanceLockDir, { recursive: true });
    fs.writeFileSync(
      _instanceLockFile,
      JSON.stringify({ pid: _instanceLockPid, ts: Date.now(), recovered: true, port: HQ_CONFIG?.port || null }),
    );
  }

  // Heartbeat: re-verify lock every 60s. If lock file disappeared (crash cleanup,
  // disk cleanup, or external deletion), re-create it. This prevents the "lock vanishes
  // while running" bug that caused David to spawn duplicates.
  function _heartbeatInstanceLock() {
    if (!_instanceLockFd) return; // We never acquired the lock — skip
    try {
      if (!fs.existsSync(_instanceLockFile)) {
        // Lock vanished while we're running — re-create it
        _writeRecoveredLock();
        logger.debug(`[InstanceLock] Lock file vanished — recovered (PID ${_instanceLockPid})`);
      } else {
        // Verify it's still OUR lock (not overwritten by another process)
        const raw = fs.readFileSync(_instanceLockFile, "utf8").trim();
        const data = JSON.parse(raw);
        if (data.pid !== _instanceLockPid) {
          // Lock-war fix: NEVER fight over the lock. If the new owner is alive,
          // this instance is the duplicate — exit gracefully (winner keeps running).
          // Only reclaim the lock when the recorded owner is actually dead.
          let _otherAlive = false;
          try {
            process.kill(data.pid, 0);
            _otherAlive = true;
          } catch (_) {
            // Expected: recorded owner is dead — heartbeat will reclaim. Trail it.
            logger.debug(`[InstanceLock] Lock owner PID ${data.pid} not alive (${_.message}) — reclaim eligible`);
          }
          if (_otherAlive) {
            console.warn(
              `[InstanceLock] Lock now owned by live PID ${data.pid} — duplicate instance exiting gracefully`,
            );
            try {
              app.quit();
            } catch (_) {
              // Expected: quit() can throw during shutdown races — exit(0) below is the backstop.
              console.warn("[InstanceLock] app.quit() threw during duplicate exit:", _.message);
            }
            setTimeout(() => {
              // Failure here surfaces as an exception with a stack trail (uncaught in
              // timer context) — the silent force-kill backstop is gone.
              app.exit(0);
            }, 5000).unref();
            return;
          }
          _writeRecoveredLock();
          logger.debug(`[InstanceLock] Lock owner PID ${data.pid} is dead — reclaimed (PID ${_instanceLockPid})`);
        }
      }
    } catch (e) {
      // Non-fatal — don't crash the app over lock maintenance
      console.warn("[InstanceLock] Heartbeat error:", e.message);
    }
  }

  // Release lock on clean exit — only delete if it's OUR lock
  function releaseInstanceLock() {
    try {
      if (_instanceLockFd && fs.existsSync(_instanceLockFile)) {
        const raw = fs.readFileSync(_instanceLockFile, "utf8").trim();
        const data = JSON.parse(raw);
        // Only delete if the PID matches — don't delete another instance's lock
        if (data.pid === _instanceLockPid) {
          fs.unlinkSync(_instanceLockFile);
        }
      }
    } catch (_) {
      // Fail-open: never block shutdown over lock cleanup — but trail why the lock survived.
      console.warn("[InstanceLock] Lock release skipped (lock will go stale, next boot reclaims):", _.message);
    }
  }

  return { acquireInstanceLock, _heartbeatInstanceLock, releaseInstanceLock };
}

module.exports = { createInstanceLock };
