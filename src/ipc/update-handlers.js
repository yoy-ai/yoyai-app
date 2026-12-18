/**
 * Update IPC Handlers
 * Handles: check-for-updates, download-update, install-update, opl-get-mcp-configs
 * Uses dual-source updater (GitHub primary, China mirror fallback)
 */
function register(ipcMain, deps) {
  const { autoUpdater, dualUpdater } = deps;

  ipcMain.handle("opl-get-mcp-configs", async () => {
    return global.openPluginLayer ? global.openPluginLayer.getMcpServerConfigs() : {};
  });

  ipcMain.handle("check-for-updates", async () => {
    if (!autoUpdater) {
      return { available: false, message: "Updates not available in dev mode" };
    }
    try {
      // Use dual-source check (GitHub → China fallback)
      const { source, result, fellBack } = await dualUpdater.checkForUpdates();
      // [2026-11-22 19:50] ROOT CAUSE of a launch-facing lie: `available` was hard-coded true whenever the call did not
      // throw. Measured on a live dev instance: checkForUpdates() returned { available: true, version: undefined,
      // source: "dev-skipped" } — i.e. "an update is available" with no version, on a run that deliberately did not
      // check. Any UI that trusts `available` shows a bogus update banner, and a packaged run that skips for any other
      // reason (no feed configured, offline first run) would do the same. `available` must be derived from whether an
      // update actually exists, never from the absence of an exception.
      const _version = result && result.updateInfo ? result.updateInfo.version : null;
      const _hasUpdate = !!_version;
      return {
        available: _hasUpdate,
        version: _version || undefined,
        source,
        fellBack,
        skipped: source === "dev-skipped",
        reason: _hasUpdate ? "update-found" : source === "dev-skipped" ? "dev-skipped" : "up-to-date",
      };
    } catch (e) {
      return { available: false, error: e.message };
    }
  });

  ipcMain.handle("download-update", async () => {
    if (!autoUpdater) return { success: false };
    try {
      await autoUpdater.downloadUpdate();
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("install-update", () => {
    // R21 busy guard: never quit mid-task (same probes as auto-restart).
    // A task in flight + quitAndInstall() = killed session + lost work.
    if (_isTaskBusy()) {
      return {
        success: false,
        reason: "busy",
        message:
          "A task is running — finish or stop it before installing the update. " +
          "(Update file is already downloaded; it will also auto-install on quit.)",
      };
    }
    if (autoUpdater) {
      autoUpdater.quitAndInstall();
      return { success: true };
    }
    return { success: false, reason: "no-updater" };
  });

  // Busy probes — mirrors auto-restart _defaultBusyProbes (R21).
  // Kept inline (no instance dependency) using the same global markers.
  function _isTaskBusy() {
    try {
      // 1) Recent tool activity (30-min window, same as auto-restart)
      const lastTool = global.__YOY_NOTE_ACTIVITY_AT || 0;
      if (Date.now() - lastTool < 30 * 60 * 1000) return true;
      // 2) Desktop agent actively running a session.
      // D43-F001: DesktopAgent exposes getStatus()/abort() — NOT isRunning().
      // Check both so the probe works whichever handle is registered.
      const de = global.__YOY_DESKTOP_AGENT;
      if (de) {
        if (typeof de.getStatus === "function" && de.getStatus().active) return true;
        if (typeof de.isRunning === "function" && de.isRunning()) return true;
      }
      // 3) Autonomous task tracker has an active task.
      // D43-F001: the canonical in-process tracker is the LIVE source
      // (src/task-state.js -> tracker.getActive(), same one tool-executor uses).
      // Previously this guard only read global.__YOY_TASK_TRACKER, which is never
      // assigned anywhere in the repo, so the probe was dead and install-update
      // could quitAndInstall() mid-task once the tool-activity window lapsed.
      try {
        const mod = require("../task-state");
        const live = (mod && mod.tracker) || mod;
        if (live && typeof live.getActive === "function" && live.getActive()) return true;
      } catch (_e) {
        /* optional */
      }
      const tt = global.__YOY_TASK_TRACKER; // legacy/external handle (compat)
      if (tt && typeof tt.getActive === "function" && tt.getActive()) return true;
      return false;
    } catch (_e) {
      return true; // unknown state → treat as busy (safe — never kill mid-task on doubt)
    }
  }
}

module.exports = { register };
