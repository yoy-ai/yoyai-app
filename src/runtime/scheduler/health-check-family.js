/**
 * HealthCheckFamily — TaskScheduler periodic health/recovery surface
 * (_startHealthCheck / _reapOrphanTimers / _runHealthCheck)
 * Extracted verbatim from src/runtime/scheduler/index.js by AME C585.
 * Method bodies byte-for-byte identical; signatures gain only the `function ` keyword (C583/C584 pattern).
 * Wired in host via Object.assign(TaskScheduler.prototype, healthCheckFamily).
 */
const logger = require('../logger.js');

  // ── HEALTH CHECK ──────────────────────────────────────────────

  /** Periodic health check — detect and recover stalled tasks */
function _startHealthCheck() {
    // Check every 5 minutes
    this._healthInterval = setInterval(() => {
      // [2026-10-28] A throw inside a timer callback is an UNCAUGHT exception in
      // Node — it kills the whole app. A malformed task store once produced
      // "tasks is not iterable" here every 5 min and restarted the agent in a
      // loop. Health checks are best-effort recovery: never fatal.
      try {
        this._runHealthCheck();
      } catch (e) {
        logger.warn("[Scheduler] Health check failed (non-fatal): " + (e && e.message));
      }
    }, 300000);
    if (this._healthInterval.unref) this._healthInterval.unref();
  }

  // [P0 2026-10-29] Orphan timer reaper. Every arming path (store-watch,
  // health check, power resume) only ADDS entries to _timers; nothing ever
  // removed entries for tasks deleted from the store. An externally
  // cancelled task therefore kept firing forever (fleet incident
  // 2026-10-29: a cancelled 10-min heartbeat fired 167 silent beats).
  // Monitor-type tasks never register in _timers (they run via SmartMonitor),
  // so reaping by id-set difference is always safe for them.
function _reapOrphanTimers(tasks) {
    if (!this._timers || this._timers.size === 0) return;
    const liveIds = new Set(tasks.map((t) => t.id));
    let reaped = 0;
    for (const [id, handle] of this._timers) {
      if (liveIds.has(id)) continue;
      clearTimeout(handle);
      this._timers.delete(id);
      reaped++;
    }
    if (reaped > 0) {
      logger.warn(`[Scheduler] Reaped ${reaped} orphan timer(s) — task(s) no longer in store`);
      this.emit("orphan-timers-reaped", { count: reaped, timestamp: Date.now() });
    }
  }

function _runHealthCheck() {
    const now = Date.now();
    this._lastHealthCheck = now;
    const tasks = this.store.getTasks();
    // Defensive: an external writer can persist a bare array or a corrupt file;
    // getTasks() is normalised now, but never let a shape surprise kill the app.
    if (!Array.isArray(tasks)) {
      logger.warn("[Scheduler] Health check skipped — task store is not an array");
      return;
    }
    let issues = 0;

    // [P0 2026-10-29] Reap first: timers whose task no longer exists on disk
    // (externally cancelled/deleted) must die here, or they fire forever.
    this._reapOrphanTimers(tasks);

    for (const task of tasks) {
      if (task.status === "DONE" || !task.active) continue;

      // Recurring: check if it should have fired but didn't
      if (task.type === "recurring" && task.nextFireAt) {
        const overdue = now - task.nextFireAt;
        // MID-EXECUTION GUARD (2026-10-04): an armed timer + overdue nextFireAt
        // means the task FIRED and its execution is still running (executionFn
        // can take minutes). Re-arming here double-fires the task. Only re-arm
        // when there is genuinely no live timer for this task.
        if (overdue > task.intervalMs && !this._timers.has(task.id)) {
          // Task missed at least one fire — re-arm it
          logger.debug(
            '[Scheduler] Health: re-arming stalled task "' +
              (task.message || "").slice(0, 40) +
              '" (overdue by ' +
              Math.round(overdue / 60000) +
              "min)",
          );
          this.store.updateTask(task.id, { nextFireAt: now + 60000 }); // fire in 1min
          this._armRecurring({ ...task, nextFireAt: now + 60000 });
          issues++;
        }
      }

      // Check if timer is armed
      if (task.type === "recurring" && task.active && !this._timers.has(task.id)) {
        logger.debug('[Scheduler] Health: re-arming unarmed task "' + (task.message || "").slice(0, 40) + '"');
        this._armRecurring(task);
        issues++;
      }
    }

    if (issues) {
      this.emit("health-issues", { count: issues, timestamp: now });
    }
  }


const healthCheckFamily = { _startHealthCheck, _reapOrphanTimers, _runHealthCheck };

module.exports = { healthCheckFamily };
