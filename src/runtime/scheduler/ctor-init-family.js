/**
 * scheduler/ctor-init-family.js - [AME C565]
 *
 * Verbatim lift of the TaskScheduler constructor's runtime-state init band
 * (scheduler/index.js L29-L61, 33 lines) into _initRuntimeState(options).
 * The constructor now delegates: super(); this._initRuntimeState(options);
 *
 * WHY THE BODY IS OVER-INDENTED: it is preserved at its ORIGINAL constructor
 * indentation so byte-identity with the pre-lift source stays machine-provable
 * (reverse reconstruction reproduces the pre-lift index.js byte-for-byte).
 * Do NOT re-indent it - that would trade an exact proof for a cosmetic one.
 *
 * C49 watcher note, P0 overlap-guard incident note and the SmartMonitor comment
 * stay in the body itself, untouched.
 *
 * CONTRACT
 *   in : options - the same object the constructor received (default {}).
 *        Read keys: dataDir, toolExecutor, notifyFn, executionFn, smartMonitorAdd.
 *        Nothing else is captured; there is no ctor-local const that escapes.
 *   out: void. Effects, all pre-existing and order-preserved: creates the store
 *        watcher interval (unref'd), the overlap-guard Set, TaskStore/TaskQueue/
 *        MonitorLoop, the timer Map, option-derived fields, and wires the
 *        monitor-result forwarder. Ends with the boot log line.
 *
 * ORDER IS THE SPEC: these statements create state that later prototype methods
 *   assume exists (_storeWatchTimer before the first 10s tick; _execInFlight
 *   before any fire; this.monitor before lifecycle-family's stop()). Do not
 *   reorder, merge or hoist any line.
 *
 * DEPS: no module-scope captures and zero apply-time deps. But UNLIKE the C564
 *       store-watch band, this band is NOT capture-free at its original site: it
 *       referenced the module-scope consts TaskStore / TaskQueue / MonitorLoop /
 *       logger. Those are re-established as call-time lazy requires (C520 idiom,
 *       C555-C564 precedent) - same module instances via the require cache, so
 *       behaviour is unchanged; MEASURED: without them the constructor throws
 *       ReferenceError: TaskStore is not defined (caught by A/B parity pre-gate).
 *       require("../paths") also stays call-time inside the body.
 */
function applyCtorInitFamily(TaskScheduler) {
  TaskScheduler.prototype._initRuntimeState = function _initRuntimeState(options = {}) {
    // [AME C565 deps] call-time requires (C520 idiom, same as C555-C564):
    // TaskStore/TaskQueue/MonitorLoop/logger were module-scope consts of index.js
    // at their ORIGINAL call sites. Resolving them lazily here keeps the band's
    // lines and order untouched while preserving identical constructor behaviour
    // (same module instances: require cache is process-wide).
    const { TaskStore } = require("./task-store");
    const { TaskQueue } = require("./task-queue");
    const { MonitorLoop } = require("./monitor-loop");
    const logger = require("../logger.js");
    // C49 FIX: store file watcher — watchdog/scripts write tasks directly to the
    // store JSON on disk, but this scheduler only loaded once at boot. Those tasks
    // became zombies (PENDING forever, never fired). Watch the file mtime and
    // reload + re-arm any new pending tasks within 10s of an external write.
    this._storeWatchTimer = setInterval(() => this._storeWatchTick(), 10000).unref();

    // [A6 clock-change-schedules 2026-12-12] WALL CLOCK WATCHDOG (1s).
    // setTimeout/setInterval are MONOTONIC: a wall-clock jump (NTP correction,
    // manual change, timezone/DST edit) leaves an armed timer pointed at the OLD
    // delay, so a 24h-clamped or multi-day task can fire up to a day late, and a
    // backward jump can make a timer expire before its wall time. This ONE shared
    // watchdog re-checks every armed task against the wall clock and fires the
    // ones that are now due. One in-memory scan per second over a small task
    // list; no fs I/O, unref'd so it never holds the process open.
    this._wallWatchdog = setInterval(() => {
      if (!this._running) return;
      try {
        this._recheckArmedWallClock();
      } catch (e) {
        require("../logger.js").warn("[Scheduler] Wall watchdog re-check failed (non-fatal): " + (e && e.message));
      }
    }, 1000);
    if (this._wallWatchdog.unref) this._wallWatchdog.unref();
    // [P0-AME 2026-10-26] Overlap guard: task ids whose execution is still in
    // flight. Fleet incident (Grace/Mini1, 2026-10-25): every-10-min relay tasks
    // fire giant prompts whose turns can run 10-30+ min; _fireRecurring is
    // fire-and-forget, so turns STACKED (100% CPU main process, Telegram poll
    // aborts, room spam). A recurring fire whose predecessor is still running
    // is now skipped and counted (task.overlapSkips) instead of stacking.
    this._execInFlight = new Set();
    const dataDir = options.dataDir || require("../paths").getPath("tasks");
    this.store = new TaskStore(dataDir);
    this.queue = new TaskQueue(this.store);
    this.monitor = new MonitorLoop(this.store, options.toolExecutor);
    this._timers = new Map(); // id → timeout/interval handle
    this._notifyFn = options.notifyFn || null;
    this._executionFn = options.executionFn || null;
    this._smartMonitorAdd = options.smartMonitorAdd || null; // active monitor backend (SmartMonitor)
    this._running = false;
    this._healthInterval = null;
    this._powerResumeFn = null; // cleanup reference for power monitor
    this._lastHealthCheck = Date.now();

    // Forward monitor results as notifications
    this.monitor.on("monitor-result", (data) => {
      const msg = "🔔 **Monitor: " + data.name + "**\n" + data.result.slice(0, 300);
      this._notify(msg);
      this.emit("monitor-result", data);
    });

    logger.debug("[Scheduler] TaskScheduler initialized");
  };
}

module.exports = { applyCtorInitFamily };
