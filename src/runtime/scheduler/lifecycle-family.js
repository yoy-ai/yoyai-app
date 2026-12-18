// scheduler/lifecycle-family.js — [AME C563] lifecycle family
//
// Verbatim lift of the L113-184 band of scheduler/index.js (72L, 3 methods):
//   start / runSelfOptimize / stop
// Bug-history preserved verbatim: store-watch never cleared (2026-10-28, leaked a
//   duplicate timer + post-stop re-arming), MonitorLoop-disabled-for-launch note,
//   W6-WIRED self-optimize opt-in via YOY_SELF_OPTIMIZE=1.
//
// Deps contract (r121/C554-C562 idiom): ZERO module-scope captures, ZERO apply-time deps.
// Everything resolves at call time:
//   - this._running / this.store / this._timers / this._healthInterval /
//     this._storeWatchTimer / this._powerResumeFn / this.monitor   (ctor-initialised)
//   - this._dedupTasks                (C559 dedup family, prototype-resolved)
//   - this._startHealthCheck / this._registerPowerMonitor (C557 health family)
//   - this._restoreScheduledTasks     (host index.js — stays in place, c419 static pin)
//   - this.runSelfOptimize            (this file — same prototype)
//   - logger                          (lazy call-time require("../logger.js"), C520 idiom —
//                                      one documented insertion per logger-using method)
//   - require("electron")             (call-time, inside try — non-Electron falls back)
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — boot/shutdown lifecycle, opt-in self-optimize loop.
function applyLifecycleFamily(TaskScheduler) {

  TaskScheduler.prototype.start = function () {
    const logger = require("../logger.js"); // [AME C563] lazy call-time require (C520 idiom)
    this._running = true;
    this.store.cleanupStale(); // Remove expired + dedup before restoring
    this._dedupTasks();
    this._restoreScheduledTasks();
    this._startHealthCheck();
    this._registerPowerMonitor();
    // FIX: MonitorLoop disabled for launch — SmartMonitor is the replacement.
    // MonitorLoop used legacy toolExecutor.execute("brave_search") directly.
    // Will be re-enabled or removed when Proactive AI ships.
    // this.monitor.start();
    // [W6-WIRED 2026-10-17] Self-optimizing feedback loop (browser layer). Imported
    // here so the loop is part of the LIVE runtime, not orphaned. Opt-in via
    // YOY_SELF_OPTIMIZE=1 so normal boots are unaffected; when enabled it runs >=3
    // iterations, appends metrics.jsonl, and NEVER halts silently on failure.
    if (process.env.YOY_SELF_OPTIMIZE === "1") {
      this.runSelfOptimize().catch((e) => logger.warn("[Scheduler] self-optimize error: " + e.message));
    }
    logger.debug("[Scheduler] Started (Phase 2 — dedup + health + power-aware)");
  };

  /**
   * [W6-WIRED] Run the self-optimizing loop over the browser layer. Never throws;
   * on unrecoverable failure it returns an actionable next step (no silent stop).
   */
  TaskScheduler.prototype.runSelfOptimize = async function (cfg = {}) {
    const { runOptimizeLoop } = require("../../tools/optimize-loop");
    let metricsPath = cfg.metricsPath;
    if (!metricsPath) {
      try {
        metricsPath = require("../paths").getPath("data") + "/browser-metrics.jsonl";
      } catch (_) {
        // optional: data path unavailable here — self-optimize still runs without metrics
        metricsPath = null;
      }
    }
    const step =
      cfg.step ||
      (async (i) => {
        const lb = require("../../tools/live-browser");
        const installed = lb.listBrowsers().filter((b) => b.installed).length;
        return { ok: true, metric: installed, note: "iter " + i + ": " + installed + " browser(s) installed" };
      });
    return runOptimizeLoop({
      iterations: cfg.iterations || 3,
      metricsPath,
      step,
      onUnrecoverable: cfg.onUnrecoverable,
    });
  };

  TaskScheduler.prototype.stop = function () {
    const logger = require("../logger.js"); // [AME C563] lazy call-time require (C520 idiom)
    this._running = false;
    for (const [, h] of this._timers) clearTimeout(h);
    this._timers.clear();
    if (this._armWallDue) this._armWallDue.clear();
    if (this._healthInterval) {
      clearInterval(this._healthInterval);
      // [AME W1110-A20] settle-once: leaving the dead handle in the field made a
      // later re-arm look idempotent while the live interval leaked, and made
      // "is the health check running?" undecidable from instance state.
      this._healthInterval = null;
    }
    // [AME v3 2026-10-28] store-watch was never cleared: it kept stat-ing the store and
    // re-arming tasks after stop(), and a second start() leaked a duplicate timer.
    if (this._storeWatchTimer) {
      clearInterval(this._storeWatchTimer);
      this._storeWatchTimer = null;
    }
    if (this._powerResumeFn) {
      try {
        const { powerMonitor } = require("electron");
        powerMonitor.removeListener("resume", this._powerResumeFn);
      } catch (_) {
        /* intentional: not running inside Electron — no powerMonitor to detach */
      }
    }
    this.monitor.stop();
    logger.debug("[Scheduler] Stopped");
  };
}

module.exports = { applyLifecycleFamily };
