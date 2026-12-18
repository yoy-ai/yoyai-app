/**
 * Behaviour & Startup IPC Handlers
 * Handles: app:set-behaviour, save-startup-setting
 * Dependencies: app, loadConfig, saveConfig
 */
const logger = require("../runtime/logger.js");
// Silent-catch policy (W1109): every non-fatal catch must leave ONE diagnostic
// trail. Deduped per call-site so a persistently failing OS call cannot flood
// the log on every settings toggle.
const { makeWarnOnce, emsg } = require("../tools/warn-once-owner.js"); // owner: local trio deleted
const warnOnce = makeWarnOnce("AppBehaviour");

function register(ipcMain, deps) {
  const { app, loadConfig, saveConfig } = deps;

  ipcMain.handle("app:set-behaviour", async (event, prefs) => {
    try {
      const config = loadConfig();
      config.startup = config.startup || {};
      let _osErr = null;
      if (prefs.startWithWindows !== undefined) {
        config.startup.autoLaunch = !!prefs.startWithWindows;
        try {
          app.setLoginItemSettings({
            openAtLogin: !!prefs.startWithWindows,
            openAsHidden: !!(prefs.startMinimised || config.startup.startMinimised),
          });
        } catch (e) {
          // The preference is still persisted, but the OS login item was not
          // applied. Returning success:true here falsely told the renderer that
          // startup behaviour was active, so preserve the saved setting while
          // returning an explicit failure envelope for the failed side effect.
          _osErr = emsg(e);
          warnOnce("setLoginItemSettings", "⚠️ OS login item NOT registered (config still saved):", _osErr);
        }
      }
      if (prefs.minimiseToTray !== undefined) config.startup.minimiseToTray = !!prefs.minimiseToTray;
      if (prefs.startMinimised !== undefined) config.startup.startMinimised = !!prefs.startMinimised;
      if (prefs.notifications !== undefined) config.startup.notifications = !!prefs.notifications;
      saveConfig(config);
      logger.debug("[AppBehaviour] Saved:", JSON.stringify(config.startup));
      if (_osErr) {
        return {
          success: false,
          code: "OS_LOGIN_ITEM_FAILED",
          error: _osErr,
          saved: true,
        };
      }
      return { success: true };
    } catch (e) {
      console.error("[AppBehaviour] Error:", e.message);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("save-startup-setting", async (event, { setting, enabled }) => {
    try {
      const config = loadConfig();
      config.startup = config.startup || {};
      config.startup[setting] = !!enabled;
      let _osErr = null;
      if (setting === "autoLaunch") {
        try {
          const AutoLaunch = require("auto-launch");
          const al = new AutoLaunch({ name: "YOY AI" });
          enabled ? await al.enable() : await al.disable();
        } catch (e) {
          // [2026-11-23 10:58 code review] This used to warn and then fall through to {success:true}, so the renderer
          // showed "YOY will start with Windows!" while the OS had refused. The user learns the truth at the next boot,
          // when YOY is not there. Keep the save, but report the two facts separately.
          _osErr = emsg(e);
          warnOnce(
            "auto-launch-" + (enabled ? "enable" : "disable"),
            `⚠️ OS auto-launch ${enabled ? "enable" : "disable"} failed (setting still saved):`,
            _osErr,
          );
        }
      }
      const _saved = saveConfig(config);
      const { describeAutoLaunchOutcome } = require("../runtime/autolaunch-outcome");
      const _outcome = describeAutoLaunchOutcome({ osError: _osErr, enabled: !!enabled });
      if (_osErr) {
        return {
          success: false,
          code: "OS_LOGIN_ITEM_FAILED",
          error: _osErr,
          saved: !!(_saved && _saved.success),
          osApplied: false,
          level: _outcome.level,
          message: _outcome.message,
        };
      }
      return {
        success: true,
        saved: !!(_saved && _saved.success),
        osApplied: _outcome.osApplied,
        level: _outcome.level,
        message: _outcome.message,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register };
