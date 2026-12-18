// scheduler/arm-fire-family.js — [AME C556] arm/fire family
//
// Verbatim lift of the L683-977 band of scheduler/index.js (295L, 4 methods):
//   _armOneShot / _armRecurring / _fireRecurring / _tryExecute
// Bug-history preserved verbatim: C407 one-shot dedupe + zombie-timer guard,
//   2026-10-17 double-fire FIRING guard, day-of-week day-guard (P0 2026-09-17),
//   P0-AME overlap guard (2026-10-26).
// [AME C771 2026-11-08] Cross-instance claim fence (claim-fence.js) wired into
// both fire paths: one-shot claims before FIRING, recurring claims before the
// overlap guard. The lock is released right after the authoritative state
// write (NOT after execution), so it never spans long turns. Full duplicate-
// fire root cause (2 instances x 2 schedulers = 4 pollers) in claim-fence.js.
// [DEBT longfn 2026-11-20] applyArmFireFamily() 344-line band (row
//   src::longfn::arm-fire-family::24) split into a thin sequencer + 4
//   single-owner prototype installers (the public family surface is
//   UNCHANGED: still exactly _armOneShot / _armRecurring / _fireRecurring /
//   _tryExecute) + 9 module-scope helper functions taking the scheduler
//   instance as first arg (sched._timers, sched.store, ...), so bare-stub
//   prototype tests (sched-doublefire A1) keep working with zero test edits.
//   Pure lift-and-shift: every guard, log string, and ordering preserved
//   verbatim. Three duplicated mechanisms collapsed to single owners: zombie
//   dead-predicate (2 copies -> liveTaskState), the setTimeout+_timers.set
//   install pair (5 copies -> armRecurringTimerFor), and the skip-and-rearm
//   guard shape (weekend / day-guard / overlap -> 3 bool skip-guards).
//
// Deps contract (r121/C554/C555 idiom): ZERO module-scope captures, ZERO apply-time deps.
// Everything resolves at call time:
//   - sched._timers / sched.store / sched._execInFlight / sched._executionFn  (instance fields)
//   - sched.emit(...)             (EventEmitter base class)
//   - sched._nextFireTime / sched._noticeNextFire  (C555 time-cadence family, prototype-resolved)
//   - logger                      (lazy call-time require("../logger.js"), C520 idiom —
//                                the single documented insertion per logger-using method)
//   Module-scope helper FUNCTIONS below are definitions, not captures: each
//   touches only its scheduler argument at call time, matching this family's
//   no-module-state contract.
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — timer arming, recurring fire loop, execution dispatch.
// Single owner [A6 clock-change-schedules 2026-12-12]: the WALL time the timer
// currently armed for a task was armed for. setTimeout is monotonic, so the
// delay computed at arm time is the only thing the handle knows. After the wall
// clock jumps (NTP correction, manual change, timezone/DST edit) that delay no
// longer points at the task's wall time. Every arm path records the wall due
// here; the fire path and the store-watch tick compare it to Date.now() and
// re-arm for the real remaining wall delay.
//   one-shot -> fireAt | recurring -> nextFireAt (whichever the handle targets).
// Clamped arms (>24.8d) record the TASK's real wall due, not the clamp, so a
// forward jump past the real due is still detected inside the clamp window.
function noteArmWallDue(sched, task, wallDue) {
  if (!sched._armWallDue) sched._armWallDue = new Map();
  sched._armWallDue.set(task.id, wallDue);
}

function applyArmFireFamily(TaskScheduler) {
  _installArmOneShot(TaskScheduler);
  _installArmRecurring(TaskScheduler);
  _installFireRecurring(TaskScheduler);
  _installTryExecute(TaskScheduler);
}

// Single owner: arm a one-shot timer (dedupe previous handle + >24.8d overflow re-arm).
function _installArmOneShot(TaskScheduler) {
  TaskScheduler.prototype._armOneShot = function (task) {
    const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
    // DEDUPE (2026-10-28 C407): boot-restore / createTask / health-check can all
    // call _armOneShot for the same task.id. Without clearing the previous handle
    // a re-arm leaves TWO live timers -> double-fire (mirror of _armRecurring fix).
    const prevOS = this._timers.get(task.id);
    if (prevOS) {
      clearTimeout(prevOS);
      this._timers.delete(task.id);
    }
    const remaining = Math.max(0, task.fireAt - Date.now());
    if (remaining > 2147483646) {
      // setTimeout overflow guard (>24.8 days) - re-arm daily until due, no execution
      const handle = setTimeout(() => this._armOneShot(task), 86400000);
      this._timers.set(task.id, handle);
      return;
    }
    // Fire-and-forget exactly as before: the callback was an async IIFE whose
    // promise nobody awaited; fireOneShotTask is that callback, verbatim.
    const handle = setTimeout(() => fireOneShotTask(this, task), remaining);
    this._timers.set(task.id, handle);
    noteArmWallDue(this, task, task.fireAt);
  };
}

// Single owner: the one-shot fire sequence (zombie guard -> C771 claim fence
// -> FIRING mark -> execute -> DONE). Verbatim lift of the _armOneShot
// setTimeout callback body.
async function fireOneShotTask(sched, task) {
  const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
  // ZOMBIE-TIMER GUARD (2026-10-28 C407): an out-of-band cancel (another
  // instance patching scheduled.json, external JSON edit, user cancel while
  // this timer was already counting) never clears THIS process's setTimeout
  // — cancel blocks re-arm but NOT fire (observed live: AME C406 fuse
  // `c406-fuse-arm-1793107545478` fired at 00:50:45 despite being cancelled
  // during C406 close-out). Re-read authoritative state before firing,
  // mirror of _fireRecurring guard.
  {
    const { live, dead } = liveTaskState(sched, task.id);
    if (dead) {
      sched._timers.delete(task.id);
      if (sched._armWallDue) sched._armWallDue.delete(task.id);
      logger.debug(
        "[Scheduler] Zombie-timer guard (one-shot): task " +
          task.id +
          " not active (status=" +
          (live ? live.status : "MISSING") +
          ") - skipping fire",
      );
      return;
    }
  }
  // NOT-EARLY GUARD [A6 clock-change-schedules 2026-12-12]: this timer was armed
  // as a monotonic delay. If the wall clock moved BACK after arming, the handle
  // expires BEFORE the task's wall time. Firing here would run a reminder, a
  // reminder chain or an AME fuse ahead of the time the user asked for; and the
  // claim fence would refuse the fire as not-due, after which the timer entry was
  // dropped, so the task never fired at all. Re-arm for the wall delay that is
  // genuinely left instead.
  {
    const wallLeft = task.fireAt - Date.now();
    if (wallLeft > 0) {
      sched._timers.delete(task.id);
      sched._armOneShot(task);
      logger.debug(
        "[Scheduler] Early-fire guard (one-shot): wall clock is " +
          Math.round(wallLeft / 1000) +
          "s behind the armed time for task " +
          task.id +
          " — re-arming",
      );
      return;
    }
  }
  // [C771 2026-11-08] CROSS-INSTANCE CLAIM FENCE: 2 Electron instances x 2
  // schedulers each poll the same scheduled.json; every prior guard was
  // per-process, so the same due task fired once per scheduler (live:
  // email digest duplicated ~7x in 17 min). Machine-wide lockfile CAS —
  // exactly one scheduler claims this occurrence; losers stand down.
  const { claimTaskFire } = require("./claim-fence.js"); // C520 idiom
  const _release = claimTaskFire(sched.store, task);
  if (!_release) {
    sched._timers.delete(task.id);
    if (sched._armWallDue) sched._armWallDue.delete(task.id);
    return;
  }
  // DOUBLE-FIRE GUARD (2026-10-17): mark FIRING *before* execution. If the app
  // restarts/crashes mid-execution, _restoreScheduledTasks sees FIRING (not
  // PENDING) and marks it DONE instead of re-firing a task whose first
  // execution may still be running (observed: 2026-10-17 auto-test task
  // double-fired after first session timed out but survived).
  sched.store.updateTask(task.id, { status: "FIRING" });
  _release(); // [C771] FIRING persisted = occurrence owned; release the ms-window lock
  try {
    await sched._tryExecute(task);
  } catch (e) {
    console.error(`[Scheduler] _tryExecute error for task "${(task?.message || "").slice(0, 40)}":`, e.message);
  }
  // NOTE: No _notify() — executionFn handles all user-facing output to prevent dual-stream interleaving
  sched.store.updateTask(task.id, { status: "DONE", firedAt: Date.now() });
  sched._timers.delete(task.id);
  if (sched._armWallDue) sched._armWallDue.delete(task.id);
  sched.emit("task-fired", task);
}

// Single owner: authoritative liveness probe shared by both zombie-timer
// guards (one-shot + recurring). Identical dead predicate, one copy.
function liveTaskState(sched, taskId) {
  const live = sched.store.getTasks().find((t) => t.id === taskId);
  const dead =
    !live || live.active === false || live.status === "CANCELLED" || live.status === "DONE" || live.status === "PAUSED";
  return { live, dead };
}

// Single owner: arm the initial recurring timer (dedupe previous handle + 24h clamp).
function _installArmRecurring(TaskScheduler) {
  TaskScheduler.prototype._armRecurring = function (task) {
    const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
    // DEDUPE FIX (2026-10-04 audit): health-check re-arms during long executions
    // created MULTIPLE live timers for one task.id -> double-fire (9am task fired
    // again at 12:04 while first execution was still running). Always clear the
    // existing handle before re-arming so exactly one timer per task is live.
    const prev = this._timers.get(task.id);
    if (prev) {
      clearTimeout(prev);
      this._timers.delete(task.id);
    }
    const now = Date.now();
    const firstFire = Math.max(0, task.nextFireAt - now);
    if (firstFire > 2147483647) {
      // setTimeout max safe value (~24.8 days)
      logger.debug("[Scheduler] Warning: firstFire exceeds max setTimeout — clamping to 24h");
    }
    const safeFire = Math.min(firstFire, 86400000); // Cap at 24h, will re-calc
    armRecurringTimerFor(this, task, safeFire);
  };
}

// Single owner: install THE recurring timer for a task. Every re-arm path
// (initial arm, weekend skip, day-guard skip, overlap skip, post-fire)
// funnels through here — one place pairing setTimeout with _timers.set.
function armRecurringTimerFor(sched, task, delayMs) {
  const handle = setTimeout(() => {
    sched._fireRecurring(task);
  }, delayMs);
  sched._timers.set(task.id, handle);
  noteArmWallDue(sched, task, task.nextFireAt);
}

// Single owner: the recurring fire decision sequence (zombie guard ->
// weekend skip -> day-guard skip -> overlap skip -> C771 claim fence ->
// execute + advance nextFireAt -> re-arm).
function _installFireRecurring(TaskScheduler) {
  TaskScheduler.prototype._fireRecurring = function (task) {
    const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
    // ZOMBIE-TIMER GUARD (2026-10-15 root-cause fix):
    // An out-of-band cancel (another instance editing scheduled.json, a direct
    // JSON patch, or a user cancel while _tryExecute is still in flight) never
    // clears THIS process's setTimeout. The re-arm at the bottom of this method
    // would then keep the zombie alive forever (desktop + telegram spam).
    // Re-read the authoritative task state; bail + clear the timer if the task
    // is gone or no longer active.
    {
      const { live, dead } = liveTaskState(this, task.id);
      if (dead) {
        const h = this._timers.get(task.id);
        if (h) {
          clearTimeout(h);
          this._timers.delete(task.id);
        }
        if (this._armWallDue) this._armWallDue.delete(task.id);
        logger.debug(
          "[Scheduler] Zombie-timer guard: task " +
            task.id +
            " not active (status=" +
            (live ? live.status : "MISSING") +
            ") - timer cleared, skipping fire",
        );
        return;
      }
      task = { ...task, ...live };
    }
    // NOT-EARLY GUARD [A6 clock-change-schedules 2026-12-12]: see fireOneShotTask.
    // The live state was just re-read into the task object, so nextFireAt here
    // is authoritative.
    {
      const wallLeft = task.nextFireAt - Date.now();
      if (Number.isFinite(wallLeft) && wallLeft > 0) {
        this._timers.delete(task.id);
        armRecurringTimerFor(this, task, wallLeft);
        logger.debug(
        "[Scheduler] Early-fire guard (recurring): wall clock is " +
          Math.round(wallLeft / 1000) +
          "s behind the armed time for task " +
          task.id +
          " — re-arming",
      );
        return;
      }
    }
    // Weekdays-only: skip firing on Saturday (6) and Sunday (0)
    if (task.weekdaysOnly && skipWeekendFire(this, task)) return;

    // P0 FIX (2026-09-17 audit): _armRecurring caps timers at 24h, so on non-target
    // days this fires WITHOUT executing and re-arms toward the real target day.
    // Without this guard, "every Monday at 9am" actually executed DAILY.
    if (task.dayOfWeek !== null && task.dayOfWeek !== undefined && skipWrongDayFire(this, task)) return;

    // Execute the task (not just notify). This is fire-and-forget, so attach a
    // rejection handler: an escaping throw (e.g. a throwing "task-executed"
    // listener) would otherwise surface as an unhandled promise rejection.
    // [P0-AME 2026-10-26] Overlap guard — skip the fire when the previous
    // execution of the SAME task is still running. Time-driven relays must not
    // stack turns; the interval continues, so the mission resumes next tick.
    if (this._execInFlight.has(task.id) && skipOverlappingFire(this, task)) return;
    // [C771 2026-11-08] CROSS-INSTANCE CLAIM FENCE — see _armOneShot. For
    // recurring fires the winner's protection is the advanced nextFireAt
    // written below (a loser re-checking after release sees not-due), with
    // the lock serialising the simultaneous-fire race itself.
    const { claimTaskFire } = require("./claim-fence.js"); // C520 idiom
    const _release = claimTaskFire(this.store, task);
    if (!_release) {
      this._timers.delete(task.id);
      if (this._armWallDue) this._armWallDue.delete(task.id);
      return;
    }
    this._execInFlight.add(task.id);

    // K FIX (2026-10-27): hand the executor a task whose nextFireAt is the NEXT
    // fire, not the instant that just fired. Order matters: _tryExecute() builds
    // the "[SCHEDULED TASK FIRED]" notice from task.nextFireAt, so calling it
    // before recomputing printed "Fired at 07:20:26 / Next fire: 07:20:26".
    const nextFireAt = computeNextFireAt(this, task);
    const newFireCount = (task.fireCount || 0) + 1;
    const executeTask = { ...task, nextFireAt, fireCount: newFireCount };
    // [P0-AME 2026-10-26] in-flight cleanup travels with the call: without this
    // .finally the task id would stay in _execInFlight forever and the overlap
    // guard would silently skip every later fire of the same task.
    Promise.resolve(this._tryExecute(executeTask))
      .catch((e) => logger.debug("[Scheduler] Task execution rejected: " + ((e && e.message) || e)))
      .finally(() => this._execInFlight.delete(task.id));

    this.store.updateTask(task.id, {
      nextFireAt,
      fireCount: newFireCount,
      lastFiredAt: Date.now(),
    });
    _release(); // [C771] nextFireAt advanced + persisted; lock never spans the turn
    // NOTE: No _notify() — executionFn handles all user-facing output to prevent dual-stream interleaving

    // Re-arm with updated task state — use delay from nextFireAt, not raw intervalMs
    armRecurringTimerFor(
      this,
      { ...task, fireCount: newFireCount, nextFireAt },
      Math.max(1000, nextFireAt - Date.now()),
    );
    this.emit("task-fired", task);
  };
}

// Single owner: weekend skip-guard (weekdaysOnly on Sat/Sun) — push nextFireAt
// to tomorrow and re-arm; returns true when the fire is handled (skipped).
function skipWeekendFire(sched, task) {
  const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
  const day = new Date().getDay();
  if (day !== 0 && day !== 6) return false;
  logger.debug('[Scheduler] Skipping weekday-only task (weekend): "' + (task.message || "").slice(0, 40) + '"');
  // Re-arm for tomorrow (same timeOfDay will be recalculated below)
  const nextFireAt = sched._nextFireTime(task.intervalMs, task.timeOfDay, task.dayOfWeek);
  sched.store.updateTask(task.id, { nextFireAt });
  armRecurringTimerFor(sched, { ...task, nextFireAt }, Math.max(1000, nextFireAt - Date.now()));
  return true;
}

// Single owner: day-guard skip (fires on a non-target weekday re-arms toward
// the real target day instead of executing); returns true when handled.
function skipWrongDayFire(sched, task) {
  const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
  const today = new Date().getDay();
  if (today === task.dayOfWeek) return false;
  const skipNext = sched._nextFireTime(task.intervalMs, task.timeOfDay, task.dayOfWeek);
  sched.store.updateTask(task.id, { nextFireAt: skipNext });
  armRecurringTimerFor(
    sched,
    { ...task, nextFireAt: skipNext },
    Math.max(1000, Math.min(86400000, skipNext - Date.now())),
  );
  logger.debug(
    '[Scheduler] Day-guard: "' +
      (task.message || "").slice(0, 40) +
      '" skips today (' +
      today +
      "), target " +
      task.dayOfWeek,
  );
  return true;
}

// Single owner: overlap-guard skip path — bump overlapSkips, push nextFireAt
// out one interval, re-arm, and report "handled" so the caller returns.
function skipOverlappingFire(sched, task) {
  const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
  const skipped = (task.overlapSkips || 0) + 1;
  logger.warn(
    '[Scheduler] Overlap guard: previous fire of "' +
      (task.message || "").slice(0, 50) +
      '" (' +
      task.id +
      ") still running — skipping fire #" +
      skipped,
  );
  sched.store.updateTask(task.id, { overlapSkips: skipped });
  const skipNext = Date.now() + (task.intervalMs || 600000);
  sched.store.updateTask(task.id, { nextFireAt: skipNext });
  armRecurringTimerFor(
    sched,
    { ...task, overlapSkips: skipped, nextFireAt: skipNext },
    Math.max(1000, skipNext - Date.now()),
  );
  return true;
}

// Single owner: next-fire computation (BUG FIX #10 drift guard) — fixed
// timeOfDay for daily/weekly, raw interval otherwise.
function computeNextFireAt(sched, task) {
  // BUG FIX #10: Respect timeOfDay for daily/weekly tasks to prevent drift
  // If task has timeOfDay (e.g. "09:00"), calculate next fire at that exact time tomorrow.
  // Without this, a 9am task that fires at 9:02 would drift to 9:02 forever.
  if (task.timeOfDay && task.intervalMs >= 86400000) {
    // Daily/weekly with fixed time: always recalculate from timeOfDay
    return sched._nextFireTime(task.intervalMs, task.timeOfDay, task.dayOfWeek);
  }
  // Pure interval-based: just add intervalMs
  return Date.now() + task.intervalMs;
}

// Single owner: size-capped fire diagnostics appender (2MB cap on the
// home-dir .yoy-scheduler-exec.log). Verbatim lift of the _diag closure.
function execDiag(msg) {
  const _diagPath = require("path").join(require("os").homedir(), ".yoy-scheduler-exec.log");
  // Size-capped: this appends on EVERY fire (recurring tasks can fire every
  // 90s) into the user's home dir with no rotation, so cap it at 2MB.
  try {
    const _fs = require("fs");
    let _big = false;
    try {
      _big = _fs.statSync(_diagPath).size > 2 * 1024 * 1024;
    } catch (_) {
      _big = false;
      console.debug("[Scheduler] diag size check skipped:", _ && _.message);
    }
    if (!_big) _fs.appendFileSync(_diagPath, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

// Single owner: 24h recent-deliverables prompt block (2026-11-11 LEVEL B
// report-storm fix). Best-effort by contract.
function recentDeliverablesBlock() {
  let _recentDlv = "";
  try {
    const { _listRecentDeliverables } = require("../deliverables-recent.js");
    const _items = _listRecentDeliverables(24);
    if (_items.length) {
      _recentDlv =
        `\n\nRECENT DELIVERABLES (last 24h — do NOT create new files duplicating these; ` +
        `update the existing file in place or reply in chat instead):\n` +
        _items.map((d) => `- [${d.ageH}h ago] ${d.title} → ${d.path}`).join("\n");
    }
  } catch (_) {
    /* best-effort: dedup context is advisory only */
  }
  return _recentDlv;
}

/** Actually execute a scheduled task via the executionFn */
function _installTryExecute(TaskScheduler) {
  TaskScheduler.prototype._tryExecute = async function (task) {
    const logger = require("../logger.js"); // [AME C556] lazy call-time require (C520 idiom)
    execDiag(
      `TRY_EXECUTE id=${task?.id} execFn=${typeof this._executionFn} msg="${(task?.message || "").slice(0, 50)}"`,
    );

    if (typeof this._executionFn !== "function") {
      execDiag(`NO_EXECUTION_FN — falling back to notifyFn`);
      console.warn(
        `[Scheduler] ⚠️ executionFn is NOT set — task "${(task?.message || "").slice(0, 40)}" fired but cannot execute. Falling back to notifyFn.`,
      );
      // Fallback: at least deliver the reminder text to the user
      const msg = `⏰ **Reminder:** ${(task?.message || task?.prompt || "Scheduled task").slice(0, 200)}`;
      this._notify(msg);
      this.emit("task-execution-failed", { task, error: "executionFn not set" });
      return;
    }
    try {
      // Build a rich prompt if the task has no explicit prompt
      let prompt = task.prompt || task.message || "Scheduled task fired.";
      if (!task.prompt && task.message) {
        prompt =
          `Scheduled task: "${task.message}". Execute this task now. ` +
          `Greet the user, explain what you're doing, use available tools as needed, and deliver results.`;
      }

      // Wrap with fire-time metadata so the LLM knows context
      const firedAtMs = Date.now();
      const fireTime = new Date(firedAtMs).toLocaleString();
      const taskType = task.type || "one-shot";
      const nextFire = this._noticeNextFire(task, firedAtMs);

      // [2026-11-11 LEVEL B — report-storm fix] Restart/firing sessions previously
      // had NO memory of deliverables already shipped, so each new session reflexively
      // produced a fresh "completion report" (4 near-identical reports in 30 min on
      // 2026-11-10). Inject the 24h recent-deliverables list at fire time so the LLM
      // sees what already exists BEFORE deciding to create anything. Best-effort:
      // a manifest read failure must never block the fire.
      const _recentDlv = recentDeliverablesBlock();

      const wrappedTask = {
        ...task,
        prompt:
          `[SCHEDULED TASK FIRED]\n` +
          `Task: "${task.message || "Unnamed task"}"\n` +
          `Type: ${taskType}\n` +
          `Fired at: ${fireTime}` +
          (nextFire ? `\nNext fire: ${nextFire}` : "") +
          _recentDlv +
          `\n\n---\n${prompt}`,
      };

      const result = await this._executionFn(wrappedTask);
      logger.debug(
        '[Scheduler] Executed task "' + (task.message || "").slice(0, 60) + '":',
        result?.success ? "OK" : result?.error || "no result",
      );
      this.emit("task-executed", { task, result });
    } catch (e) {
      logger.debug("[Scheduler] Task execution failed: " + e.message);
      this.emit("task-execution-failed", { task, error: e.message });
    }
  };
}

module.exports = { applyArmFireFamily };
