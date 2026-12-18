/**
 * TaskScheduler — Wave 11: Persistent Task Scheduler (Phase 2 Robustness)
 *
 * Handles three types of scheduled work:
 *   1. ONE-SHOT reminders  — "remind me in 30 minutes to call John"
 *   2. RECURRING tasks     — "check my email every morning at 9am"
 *   3. MONITOR loops       — "watch AUD/USD every hour, alert if above 0.65"
 *   4. MULTI-STEP queue    — "continue my research report from step 3"
 *
 * Phase 2 improvements:
 *   - Deduplication: prevents duplicate tasks by message fingerprint
 *   - Power-aware: handles OS suspend/resume (Electron powerMonitor or polling)
 *   - Health checks: detects stalled tasks, auto-recovers missed fires
 *   - Robust timers: setInterval-based with drift correction for recurring tasks
 *   - Startup validation: verifies all tasks are healthy on boot
 */

const { EventEmitter } = require("events");
const path = require("path");
const logger = require("../logger.js");
const { TaskStore } = require("./task-store");
const { TaskQueue } = require("./task-queue");
const { MonitorLoop } = require("./monitor-loop");

class TaskScheduler extends EventEmitter {
  constructor(options = {}) {
    super();

    // [AME C565] runtime-state init lifted verbatim -> scheduler/ctor-init-family.js
    this._initRuntimeState(options);
  }

  // ── LIFECYCLE ──────────────────────────────────────────────────

  // [AME C563] start() / runSelfOptimize() / stop() lifted verbatim ->
  // scheduler/lifecycle-family.js (applied to TaskScheduler.prototype at module load;
  // require wired at EOF)

  // ── PUBLIC API: scheduleOnce / scheduleRecurring ──────────────
  // [AME C562] Lifted verbatim -> scheduler/schedule-api-family.js
  // (applied to TaskScheduler.prototype at module load; require wired at EOF)

  // ── PRIVATE ───────────────────────────────────────────────────


  /** Set or update the execution function after construction */
  setExecutionFn(fn) {
    this._executionFn = fn;
  }

  _restoreScheduledTasks() {
    // C49 FIX: zombie sweep — tasks whose fireAt passed >30min ago but still PENDING
    // were never seen by any running scheduler (externally-written, app restarted,
    // or watcher gap). They poison the watchdog's "pending = chain alive" check.
    // Archive them (don't delete) so the chain state stays truthful.
    try {
      const now = Date.now();
      const all = this.store.getTasks();
      const zombies = all.filter((t) => t.status === "PENDING" && t.fireAt && now - t.fireAt > 1800000);
      for (const z of zombies) {
        console.log(
          `[Scheduler] zombie sweep: archiving expired-pending task ${z.id} (fireAt ${new Date(z.fireAt).toISOString()})`,
        );
        this.store.removeTask(z.id);
      }
      if (zombies.length > 0) this.store.save();
    } catch (e) {
      console.debug("[Scheduler] zombie sweep skipped:", e?.message || e);
    } // C49: logged per W50 ratchet
    const tasks = this.store.getTasks();
    const now = Date.now();
    let restored = 0;
    tasks.forEach((task) => {
      if (task.status === "DONE") return;
      if (task.type === "one-shot") {
        if (task.status === "FIRING") {
          // DOUBLE-FIRE GUARD: was mid-execution at shutdown. Its session may have
          // survived (timeout + respawn) — re-firing duplicates the whole task.
          // Mark DONE and trust whatever the first execution already delivered.
          logger.debug(
            '[Scheduler] Restore: one-shot was FIRING at shutdown — marking DONE (no re-fire): "' +
              (task.message || "").slice(0, 40) +
              '"',
          );
          this.store.updateTask(task.id, { status: "DONE", firedAt: Date.now() });
        } else if (task.fireAt > now) {
          this._armOneShot(task);
          restored++;
        } else if (task.status === "PENDING" && task.active !== false) {
          // CRASH-WINDOW RE-FIRE (2026-10-28 C409): PENDING + expired here means the
          // process died inside the fire window (the zombie sweep above already
          // archived everything >30min stale — so what is left is fresh). Observed
          // live: AME fuse one-shots silently eaten at boot → chain broke, zero
          // rescue. Re-arm through the normal pipeline so the C407 dedupe + zombie
          // + double-fire guards all apply; fire promptly (2s) but off the boot
          // critical path so setExecutionFn has time to land.
          logger.debug(
            "[Scheduler] Restore: one-shot expired " +
              Math.round((now - task.fireAt) / 60000) +
              'min ago while PENDING (crash window) — re-firing: "' +
              (task.message || "").slice(0, 40) +
              '"',
          );
          const reFireAt = now + 2000;
          this.store.updateTask(task.id, { fireAt: reFireAt });
          this._armOneShot({ ...task, fireAt: reFireAt });
          restored++;
        } else {
          this._notify('⏰ Missed reminder: "' + task.message + '"');
          this.store.updateTask(task.id, { status: "DONE" });
        }
      } else if (task.type === "recurring" && task.active) {
        // BUG-J repair path (2026-10-27): rows persisted BEFORE the parser understood
        // "every N days" still carry intervalMs = 86400000 while their own text says
        // "every 30 days" (live: mvntggky-te7i7one). The parser fix alone cannot heal
        // what is already on disk — reconcile it here, before arming.
        const repaired = this._repairStoredCadence(task);
        if (repaired) this.store.updateTask(task.id, repaired);
        // Calculate next fire time — if overdue, fire soon (1 min) rather than skip
        let nextFire = task.nextFireAt;
        if (!nextFire || nextFire < now) {
          const overdue = now - (nextFire || now);
          if (overdue > task.intervalMs * 2) {
            // Severely overdue — missed multiple fires. Fire in 1 minute
            logger.debug(
              '[Scheduler] Restoring overdue task "' +
                (task.message || "").slice(0, 40) +
                '" — scheduling for 1min from now',
            );
            nextFire = now + 60000;
          } else {
            // Slightly overdue — just advance to next interval
            nextFire = now + task.intervalMs;
          }
          this.store.updateTask(task.id, { nextFireAt: nextFire });
        }
        this._armRecurring({ ...task, nextFireAt: Math.max(now + 1000, nextFire) });
        restored++;
      }
    });
    if (restored) logger.debug("[Scheduler] Restored " + restored + " scheduled tasks");
  }
}

// [AME C555] time-cadence family — verbatim lift to scheduler/time-cadence-family.js
const { applyTimeCadenceFamily } = require("./time-cadence-family");
applyTimeCadenceFamily(TaskScheduler);

// [AME C556] arm/fire family — verbatim lift to scheduler/arm-fire-family.js
const { applyArmFireFamily } = require("./arm-fire-family");
applyArmFireFamily(TaskScheduler);

// [AME C557] health-check family — verbatim lift to scheduler/health-family.js
const { applyHealthFamily } = require("./health-family");
applyHealthFamily(TaskScheduler);

// [AME C559] dedup family — verbatim lift to scheduler/dedup-family.js
const { applyDedupFamily } = require("./dedup-family");
applyDedupFamily(TaskScheduler);

// [AME C560] list/cancel family — verbatim lift to scheduler/list-cancel-family.js
const { applyListCancelFamily } = require("./list-cancel-family");
applyListCancelFamily(TaskScheduler);

// [AME C561] parse/schedule dispatch family — verbatim lift to scheduler/parse-schedule-family.js
const { applyParseScheduleFamily } = require("./parse-schedule-family");
applyParseScheduleFamily(TaskScheduler);

// [AME C562] public scheduling API family — verbatim lift to scheduler/schedule-api-family.js
const { applyScheduleApiFamily } = require("./schedule-api-family");
applyScheduleApiFamily(TaskScheduler);

// [AME C563] lifecycle family — verbatim lift to scheduler/lifecycle-family.js
const { applyLifecycleFamily } = require("./lifecycle-family");
applyLifecycleFamily(TaskScheduler);


// [AME C564] store-watch tick — verbatim lift to scheduler/store-watch-family.js
const { applyStoreWatchFamily } = require("./store-watch-family");
applyStoreWatchFamily(TaskScheduler);

// [AME C565] ctor runtime-state init - verbatim lift to scheduler/ctor-init-family.js
const { applyCtorInitFamily } = require("./ctor-init-family");
applyCtorInitFamily(TaskScheduler);
module.exports = { TaskScheduler };
