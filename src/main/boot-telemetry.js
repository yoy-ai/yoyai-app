const logger = require("../runtime/logger.js");
// [AME C210] initTelemetry + auto-updater wiring — extracted from main.js (L309-356 zone).
// Factory DI (C209 boot-workspace idiom). Host main.js owns the live bindings:
//   telemetry — synced via setTelemetry on BOTH success and error paths;
//   autoUpdater/dualUpdater — returned via autoUpdaterRef()/dualUpdater at load.
// initTelemetry keeps its function-ref contract with whenready-boot-config
// (returned ref passed straight through — call signature unchanged).
// NOTE: internal requires rebased to ../ (this module lives in src/main/).

let telemetry = null;

module.exports = function bootTelemetryFactory({ DATA_DIR, YOY_RELEASE_VERSION, QA_MODE, app, setTelemetry }) {
  function initTelemetry() {
    try {
      const { createTelemetryLogger } = require("../qa/telemetry");
      telemetry = createTelemetryLogger({
        dataDir: DATA_DIR,
        releaseVersion: (() => {
          try {
            return require("../runtime/build-info").releaseTag();
          } catch (_e) {
            return YOY_RELEASE_VERSION;
          }
        })(),
        qaMode: QA_MODE,
      });
      telemetry.logEvent(
        "app_started",
        {
          appPath: app.getAppPath(),
          userDataPath: DATA_DIR,
          qaMode: QA_MODE,
        },
        { process: "main" },
      );
      logger.debug("[MAIN] QA telemetry initialized:", telemetry.telemetryPath);
      if (setTelemetry) setTelemetry(telemetry);
    } catch (e) {
      console.log("[MAIN] QA telemetry init error:", e.message);
      telemetry = null;
      if (setTelemetry) setTelemetry(null);
    }
  }

  // Auto-updater setup (GitHub primary, China mirror fallback wiring)
  let autoUpdater = null;
  try {
    autoUpdater = require("electron-updater").autoUpdater;
  } catch (e) {
    console.log("Auto-updater not available in dev mode");
  }
  const dualUpdater = require("../runtime/dual-updater");
  if (autoUpdater) {
    dualUpdater.init(autoUpdater);
  }
  // [2026-12-12] WIRING ONLY — this module initialises the updater, it must not
  // also SCHEDULE it. Until today a second, fixed-timing schedule started here
  // (boot + exactly 60 s, then every 24 h, no jitter) on top of the staggered
  // one in whenready-autoupdate.js (30–90 s jitter / per-device random minute /
  // 6 h ± 30 min). Two schedules doubled the checks on every device and the
  // fixed 60 s tick was the synchronised start the staggered design exists to
  // prevent. The one and only scheduler is registerAutoUpdate().
  // startPeriodicCheck and stopPeriodicCheck stay exported from dual-updater
  // (API untouched); nothing in the app calls them any more.

  return { initTelemetry, dualUpdater, autoUpdaterRef: () => autoUpdater };
};
