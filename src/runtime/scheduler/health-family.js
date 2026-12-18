// scheduler/health-family.js — [AME C557] health-check / power-monitor family
//
// Verbatim lift of the L562-679 band of scheduler/index.js (118L, 4 methods):
//   _startHealthCheck / _reapOrphanTimers / _runHealthCheck / _registerPowerMonitor
// Bug-history preserved verbatim: 2026-10-28 non-fatal health-check guard,
//   P0 2026-10-29 orphan-timer reaper (fleet incident: cancelled 10-min
//   heartbeat fired 167 silent beats), 2026-10-04 mid-execution re-arm guard.
//
// Deps contract (r121/C554/C555/C556 idiom): ZERO module-scope captures, ZERO apply-time deps.
// Everything resolves at call time:
//   - this._timers / this.store / this._healthInterval / this._lastHealthCheck /
//     this._powerResumeFn                                  (instance fields, ctor-initialised)
//   - this.emit(...)                (EventEmitter base class)
//   - this._armRecurring            (C556 arm-fire family, prototype-resolved)
//   - this._restoreScheduledTasks   (host index.js — stays in place, c419 static pin)
//   - logger                        (lazy call-time require("../logger.js"), C520 idiom —
//                                  the single documented insertion per logger-using method)
//   - require("electron")           (call-time, inside try — non-Electron falls back)
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — periodic stall detection, orphan-timer reaping, OS resume re-arm.
function applyHealthFamily(TaskScheduler) {
  // ── HEALTH CHECK ──────────────────────────────────────────────

  /** Periodic health check — detect and recover stalled tasks */
  TaskScheduler.prototype._startHealthCheck = function () {
    const logger = require("../logger.js"); // [AME C557] lazy call-time require (C520 idiom)
    // [AME W1110-A20] replace-not-stack: `this._healthInterval` is the ONLY
    // reference lifecycle stop() can clear, so a second arm path (re-start,
    // hot re-init, dual boot wiring) used to orphan the live 5-minute interval
    // FOREVER — it kept calling _runHealthCheck() and re-arming recurring tasks
    // against a scheduler the process believed was stopped (same shape as the
    // P0 2026-10-29 fleet incident: cancelled heartbeat fired 167 silent beats).
    // The store-watch timer got exactly this guard in [AME v3 2026-10-28];
    // the health interval was left out of that fix.
    if (this._healthInterval) {
      clearInterval(this._healthInterval);
      this._healthInterval = null;
    }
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
  };

  // [P0 2026-10-29] Orphan timer reaper. Every arming path (store-watch,
  // health check, power resume) only ADDS entries to _timers; nothing ever
  // removed entries for tasks deleted from the store. An externally
  // cancelled task therefore kept firing forever (fleet incident
  // 2026-10-29: a cancelled 10-min heartbeat fired 167 silent beats).
  // Monitor-type tasks never register in _timers (they run via SmartMonitor),
  // so reaping by id-set difference is always safe for them.
  TaskScheduler.prototype._reapOrphanTimers = function (tasks) {
    const logger = require("../logger.js"); // [AME C557] lazy call-time require (C520 idiom)
    if (!this._timers || this._timers.size === 0) return;
    const liveIds = new Set(tasks.map((t) => t.id));
    let reaped = 0;
    for (const [id, handle] of this._timers) {
      if (liveIds.has(id)) continue;
      clearTimeout(handle);
      this._timers.delete(id);
      if (this._armWallDue) this._armWallDue.delete(id);
      reaped++;
    }
    if (reaped > 0) {
      logger.warn(`[Scheduler] Reaped ${reaped} orphan timer(s) — task(s) no longer in store`);
      this.emit("orphan-timers-reaped", { count: reaped, timestamp: Date.now() });
    }
  };

  // [W-P80 win 682a0642 port 2026-11-30] A zombie recurring task is one that
  // can never legitimately fire again but is still ACTIVE, so the health check
  // keeps re-arming it (the 2026-11-15/16 Jason incident engine). Classes:
  //   a) never fired (fireCount=0) and older than 24h - dead on arrival
  //   b) never fired and nextFireAt >10min past with no live timer - stale
  //      never-armed (agent-created then abandoned / resurrected shell)
  //   c) nextFireAt >24h past - timer has been dead a full day
  // Cancelled via the store so every scheduler instance sees it die; any
  // in-memory timer for it is cleared too. Runs BEFORE the re-arm pass.
  TaskScheduler.prototype._sweepZombieTasks = function (tasks, now) {
    const logger = require("../logger.js"); // [AME C557] lazy call-time require (C520 idiom)
    let swept = 0;
    for (const task of tasks) {
      if (
        !task ||
        task.type !== "recurring" ||
        task.status === "DONE" ||
        task.status === "CANCELLED" ||
        task.active === false
      )
        continue;
      const fc = Number(task.fireCount || 0);
      const created = Number(task.createdAt || 0);
      const nf = Number(task.nextFireAt || 0);
      const armed = this._timers.has(task.id);
      let zombie = false;
      if (fc === 0 && created && now - created > 24 * 3600 * 1000)
        zombie = true; // (a)
      else if (fc === 0 && nf && now - nf > 10 * 60000 && !armed)
        zombie = true; // (b)
      else if (nf && now - nf > 24 * 3600 * 1000 && !armed) zombie = true; // (c)
      if (!zombie) continue;
      try {
        this.store.updateTask(task.id, {
          active: false,
          status: "CANCELLED",
          cancelledBy: "zombie-sweep-2026-11-16",
        });
        const h = this._timers.get(task.id);
        if (h) {
          clearTimeout(h);
          this._timers.delete(task.id);
        }
        if (this._armWallDue) this._armWallDue.delete(task.id);
        swept++;
        logger.warn(
          '[Scheduler] Zombie sweep cancelled "' +
            String(task.message || task.id).slice(0, 50) +
            '" (fireCount=' +
            fc +
            ", age=" +
            Math.round((now - (created || now)) / 3600000) +
            "h)",
        );
      } catch (e) {
        logger.warn("[Scheduler] Zombie sweep cancel failed id=" + task.id + ": " + (e && e.message));
      }
    }
    return swept;
  };

  TaskScheduler.prototype._runHealthCheck = function () {
    const logger = require("../logger.js"); // [AME C557] lazy call-time require (C520 idiom)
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

    // [A6 clock-change-schedules 2026-12-12] Same clock re-check the 10s store-watch
    // tick runs; the health check is the safety net behind it.
    issues += this._recheckArmedWallClock(now);

    // [P0 2026-10-29] Reap first: timers whose task no longer exists on disk
    // (externally cancelled/deleted) must die here, or they fire forever.
    this._reapOrphanTimers(tasks);

    // [W-P80 win 682a0642 port 2026-11-30] Cancel zombie recurring tasks
    // BEFORE the re-arm pass below: re-arm resurrects any active task without
    // a live timer, which is exactly how never-armed paper zombies (Jason
    // incident) kept re-firing after every external kill.
    try {
      this._sweepZombieTasks(tasks, now);
    } catch (e) {
      logger.warn("[Scheduler] Zombie sweep failed (non-fatal): " + (e && e.message));
    }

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
  };

  // ── POWER MONITOR (Electron) ──────────────────────────────────

  /** Register for OS suspend/resume events to re-arm timers after wake */
  TaskScheduler.prototype._registerPowerMonitor = function () {
    const logger = require("../logger.js"); // [AME C557] lazy call-time require (C520 idiom)
    // [AME W1110-A20] settle-once: re-registration overwrote this._powerResumeFn,
    // so the PREVIOUSLY attached "resume" listener became unreachable —
    // removeListener could never take it off and every extra handler re-armed the
    // entire store on OS wake (duplicate _restoreScheduledTasks storms). Detach the
    // prior handler before attaching a new one; the second call is a clean no-op.
    if (this._powerResumeFn) {
      try {
        const { powerMonitor } = require("electron");
        powerMonitor.removeListener("resume", this._powerResumeFn);
      } catch (_) {
        /* not in Electron — nothing was attached */
      }
      this._powerResumeFn = null;
    }
    try {
      const { powerMonitor } = require("electron");
      this._powerResumeFn = () => {
        logger.debug("[Scheduler] System resumed from sleep — re-arming all tasks");
        // Clear all existing timers
        for (const [, h] of this._timers) clearTimeout(h);
        this._timers.clear();
        // Re-restore all tasks
        this._restoreScheduledTasks();
        this.emit("system-resume");
      };
      powerMonitor.on("resume", this._powerResumeFn);
      logger.debug("[Scheduler] Electron powerMonitor registered");
    } catch (_) {
      // Not running in Electron — use polling fallback (health check covers this)
      logger.debug("[Scheduler] No Electron powerMonitor — using health check fallback");
    }
  };
}

module.exports = { applyHealthFamily };
