// scheduler/schedule-api-family.js — [AME C562] public scheduling API family
//
// Verbatim lift of the PUBLIC SCHEDULING API band of scheduler/index.js (L187-262, 2
// methods, 67 interior lines byte-identical): scheduleOnce + scheduleRecurring.
//
// Why these two together: they are the only two PUBLIC entry points that CREATE a task,
// and they share one contract — clamp → dedup → build → store.addTask → arm → log.
// Splitting them would duplicate that contract across files; they belong in one band.
//
// Behaviour carried verbatim, including bug history:
//   - scheduleOnce: delay clamped to a 60s minimum. A zero/negative/NaN delay used to arm
//     an immediately-looping timer (infinite rapid-fire); the clamp is the fix, and the
//     clamp is applied by REASSIGNING delayMs so fireAt and the log line agree.
//   - Both: a DONE/expired fingerprint falls through to an honest reschedule; only a LIVE
//     duplicate is short-circuited (returns the EXISTING task, does not throw).
//   - Both: addTask returning false is a CRITICAL log, and the freshly built (un-stored)
//     task object is still returned — callers get a truthful object either way.
//
// Deps contract (r121/C554/C555/C556/C557/C559/C560/C561 idiom): ZERO module-scope
// captures, ZERO apply-time deps. Everything resolves at CALL time:
//   - this._fingerprint / this._findByFingerprint   -> scheduler/dedup-family.js (C559)
//   - this._armOneShot / this._armRecurring         -> scheduler/arm-fire-family.js (C556)
//   - this._humanDelay / this._humanInterval        -> scheduler/time-cadence-family.js (C555)
//   - store                                         -> constructor-initialised TaskStore
//   - logger   (lazy call-time require("../logger.js"), C520 idiom — the single documented
//              insertion per logger-using method; both methods consume it)
//   - uuidv4   (aliased from src/runtime/util/uid.newRunId — the run-id shape now has
//              ONE definition. The previous note here claimed this helper was
//              "byte-identical to index.js L20"; that pointer was stale — index.js holds
//              no such line — so it was documenting a copy that no longer existed while
//              this copy and monitor-loop.js's were free to drift apart.)
//
// ctx in:  TaskScheduler (class reference)
// ctx out: TaskScheduler.prototype.scheduleOnce      — message + delayMs -> PENDING one-shot
//          TaskScheduler.prototype.scheduleRecurring — message + cadence -> ACTIVE recurring
function applyScheduleApiFamily(TaskScheduler) {
  // Single owner: src/runtime/util/uid.newRunId — same shape that was
  // byte-identical hand-copied into monitor-loop.js. Alias keeps call sites.
  const { newRunId: uuidv4 } = require("../util/uid");

  // ── ONE-SHOT REMINDER ─────────────────────────────────────────

  TaskScheduler.prototype.scheduleOnce = function (message, delayMs) {
    const logger = require("../logger.js"); // [AME C562] lazy call-time require (C520 idiom)
    // FIX: Validate delay — reject zero/negative (prevents infinite rapid-fire)
    if (typeof delayMs !== "number" || delayMs < 60000) {
      delayMs = Math.max(delayMs || 60000, 60000);
      logger.warn('[Scheduler] One-shot delay clamped to 60s min: "' + message.slice(0, 40) + '"');
    }
    const fingerprint = this._fingerprint(message, "one-shot");
    const existing = this._findByFingerprint(fingerprint);
    if (existing && existing.status === "PENDING" && (existing.fireAt || 0) > Date.now()) {
      logger.debug('[Scheduler] Dedup: skipping duplicate one-shot "' + message.slice(0, 40) + '"');
      return existing;
    }
    // DONE/expired fingerprint matches fall through - allow honest rescheduling

    const task = {
      id: uuidv4(),
      type: "one-shot",
      message,
      delayMs,
      fireAt: Date.now() + delayMs,
      status: "PENDING",
      fingerprint,
      createdAt: Date.now(),
    };
    const _added1 = this.store.addTask(task);
    if (_added1) {
      this._armOneShot(task);
      logger.debug('[Scheduler] One-shot: "' + message + '" in ' + this._humanDelay(delayMs));
    } else {
      logger.error('[Scheduler] CRITICAL: addTask FAILED for one-shot: "' + message.slice(0, 40) + '"');
    }
    return task;
  };

  // ── RECURRING TASK ────────────────────────────────────────────

  TaskScheduler.prototype.scheduleRecurring = function (
    message,
    intervalMs,
    timeOfDay = null,
    weekdaysOnly = false,
    dayOfWeek = null,
  ) {
    const logger = require("../logger.js"); // [AME C562] lazy call-time require (C520 idiom)
    // FIX: Validate interval — reject zero/negative (prevents infinite rapid-fire)
    if (typeof intervalMs !== "number" || intervalMs < 60000) {
      intervalMs = Math.max(intervalMs || 60000, 60000);
      logger.warn('[Scheduler] Recurring interval clamped to 60s min: "' + message.slice(0, 40) + '"');
    }
    const fingerprint = this._fingerprint(message, "recurring");
    const existing = this._findByFingerprint(fingerprint);
    if (existing?.active) {
      logger.debug('[Scheduler] Dedup: skipping duplicate recurring "' + message.slice(0, 40) + '"');
      return existing;
    }

    const task = {
      id: uuidv4(),
      type: "recurring",
      message,
      intervalMs,
      timeOfDay,
      weekdaysOnly,
      dayOfWeek,
      active: true,
      status: "ACTIVE",
      nextFireAt: this._nextFireTime(intervalMs, timeOfDay, dayOfWeek),
      fingerprint,
      createdAt: Date.now(),
      fireCount: 0,
      lastFiredAt: null,
    };
    const _added2 = this.store.addTask(task);
    if (_added2) {
      this._armRecurring(task);
      logger.debug('[Scheduler] Recurring: "' + message + '" ' + this._humanInterval(intervalMs));
    } else {
      logger.error('[Scheduler] CRITICAL: addTask FAILED for recurring: "' + message.slice(0, 40) + '"');
    }
    return task;
  };
}

module.exports = { applyScheduleApiFamily };
