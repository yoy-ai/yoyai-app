const logger = require("../runtime/logger.js");
// [AME C213] Second-instance handler + instance-lock boot wiring, extracted verbatim
// from src/main.js by C212 (crash-proof handoff). Factory DI per C209/C210 idiom:
// getMainWindow/getToolExecutor are LIVE accessors because main.js declares both AFTER
// this boot step (late binding — closure capture at require-time would freeze null).
("use strict");

function createInstanceBoot({ app, config, getMainWindow, getToolExecutor }) {
  const { acquireInstanceLock, _heartbeatInstanceLock, releaseInstanceLock } =
    require("./instance-lock").createInstanceLock({ app, config });

  // [W1110-A17] The 60s lock heartbeat used to be armed as
  // `setInterval(_heartbeatInstanceLock, 60 * 1000).unref();` — the handle was
  // dropped on the floor, so nothing could ever clear it and the factory exposed
  // no teardown. Two real consequences:
  //   1. every extra createInstanceBoot() call (re-init, tests) stacked another
  //      60s heartbeat for the life of the process, un-clearable;
  //   2. _heartbeatInstanceLock RE-CREATES the lock file whenever it finds it gone
  //      ("recovered"), and releaseInstanceLock() does not reset the acquired flag
  //      — so a release followed by a still-armed heartbeat resurrected the lock
  //      with a dying PID (the next launch of this userDataDir then stands down).
  // Bind the handle, expose an idempotent stop, and always stop before releasing.
  let _lockHeartbeatTimer = null;

  function stopInstanceLockHeartbeat() {
    if (!_lockHeartbeatTimer) return false;
    clearInterval(_lockHeartbeatTimer);
    _lockHeartbeatTimer = null;
    return true;
  }

  function releaseLockAndHeartbeat() {
    // Order matters: stop the heartbeat first, otherwise the release is undone
    // on the next 60s tick.
    stopInstanceLockHeartbeat();
    try {
      return releaseInstanceLock();
    } catch (_) {
      // instance-lock already fails open; never block shutdown from here.
      return undefined;
    }
  }

  const gotTheLock = acquireInstanceLock();
  if (!gotTheLock) {
    // Try to focus the existing instance via Electron's second-instance mechanism
    try {
      app.requestSingleInstanceLock();
    } catch (e) {
      logger.debug(`[MAIN] second-instance lock probe skipped: ${e.message}`);
    }
    app.quit();
  } else {
    // [T2-BH 2026-11-16] ARM Electron's single-instance channel on the PRIMARY.
    //
    // Boss reported: "double-clicking the desktop shortcut does nothing" on Windows. Cause: the
    // handler below can only fire if the PRIMARY instance holds app.requestSingleInstanceLock(), and
    // the primary never called it — only the *second* instance did, from the branch above, right
    // before quitting. So the second launch quit and told nobody, and the running window stayed
    // wherever it was (often minimised or behind other windows). It looked like the shortcut was
    // broken when the app had in fact been running the whole time.
    //
    // The lock is scoped by userDataDir, so Brian/David/Eric/Ivan/Jason do not interfere with each
    // other — each instance has its own.
    let _electronLockHeld = false;
    try {
      _electronLockHeld = app.requestSingleInstanceLock();
    } catch (e) {
      logger.debug(`[MAIN] requestSingleInstanceLock unavailable: ${e.message}`);
    }
    if (!_electronLockHeld) {
      // [T2-BT 2026-11-16] DO NOT QUIT HERE. [p50 2026-11-21] The historical reason is FIXED.
      //
      // The quit I added in #3295 took two headless workers down: this app used to keep its own
      // per-instance lock at `{dataDir}/SingletonLock/lock` — a DIRECTORY on the exact path Chromium
      // needs for its singleton SYMLINK — so requestSingleInstanceLock() was ALWAYS false
      // ("Failed to create .../SingletonLock: File exists (17)" / "Is a directory (21)" on every boot)
      // and quitting on it made every worker exit 0 immediately. As of p50 our lock lives at
      // `{dataDir}/locks/instance.lock`, so Electron's lock normally succeeds and the second launch
      // focuses this window.
      //
      // The no-quit branch stays as a safety net: acquireInstanceLock() above (file lock + health
      // probe) is the authoritative duplicate guard and has already decided we are the owner.
      // Electron's lock is a best-effort channel for the focus/restore path only; when it is
      // unavailable, log and carry on.
      logger.warn(
        "[MAIN] Electron single-instance lock unavailable — continuing; duplicate protection stays with acquireInstanceLock()",
      );
    }
    // Registering the handler unconditionally: without the Electron lock the event simply never fires, and
    // an unconditional registration avoids wrapping the rest of boot in another conditional.
    app.on("second-instance", (event, commandLine, workingDirectory) => {
      const mainWindow = getMainWindow();
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
      // W94 — a second launch is how Windows/Linux deliver a share link.
      try {
        const { getSharedIntake } = require("../account/referral-intake.js");
        const captured = getSharedIntake().captureFromArgv(commandLine, {
          gate: () => {
            try {
              const ex = getToolExecutor();
              return ex && typeof ex._getEntitlementGate === "function" ? ex._getEntitlementGate() : null;
            } catch (_) {
              return null;
            }
          },
        });
        if (captured.code) {
          logger.debug(
            `[MAIN] Referral link ${captured.code} ${captured.applied ? "applied" : "staged"} (${captured.reason})`,
          );
        }
      } catch (e) {
        console.log("[MAIN] Referral intake skipped:", e.message);
      }
    });
    // Start lock heartbeat — runs every 60s to prevent vanishing lock
    // [W1110-A17] Bind + replace-not-stack: a re-entrant boot must not leave a
    // second un-clearable 60s heartbeat behind.
    stopInstanceLockHeartbeat();
    _lockHeartbeatTimer = setInterval(_heartbeatInstanceLock, 60 * 1000);
    if (_lockHeartbeatTimer && typeof _lockHeartbeatTimer.unref === "function") {
      _lockHeartbeatTimer.unref();
    }
  }
  return {
    gotTheLock,
    // Keep the historical name: main.js does process.on("exit", releaseInstanceLock).
    // It is now heartbeat-safe (stop-then-release), so a released lock stays released.
    releaseInstanceLock: releaseLockAndHeartbeat,
    stopInstanceLockHeartbeat,
  };
}

module.exports = { createInstanceBoot };
