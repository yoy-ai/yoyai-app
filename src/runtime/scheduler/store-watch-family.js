/**
 * scheduler/store-watch-family.js — [AME C564]
 *
 * Verbatim lift of the store-watch tick body out of the TaskScheduler constructor
 * (scheduler/index.js L34-L79, 46 lines). The constructor keeps a one-line arrow
 * that delegates here: setInterval(() => this._storeWatchTick(), 10000).unref().
 *
 * WHY THE BODY IS OVER-INDENTED: it is preserved at its ORIGINAL constructor
 * indentation so byte-identity with the pre-lift source stays machine-provable
 * (reverse reconstruction reproduces the original index.js byte-for-byte).
 * Do NOT re-indent it — that would trade an exact proof for a cosmetic one.
 *
 * C49 / I1 / P0 origin notes for this band stay in the body itself, untouched.
 *
 * CONTRACT
 *   in : none. `this` is the TaskScheduler instance (typed by call site only).
 *   out: void. Effects, all pre-existing: may arm timers via _armOneShot /
 *        _armRecurring, reap orphan timers via _reapOrphanTimers, and advance
 *        this._lastStoreMtime (I1: ONLY after a fully successful reload).
 *        All internal throws are swallowed by this band's own try/catch.
 *
 * DEPS: zero module-scope requires (require("fs") stays call-time, inside the
 *       try) and zero apply-time deps — same contract as the C555-C563 lift.
 *       Zero closure captures: the body reads only `this.*`.
 */
function applyStoreWatchFamily(TaskScheduler) {
  // [A6 clock-change-schedules 2026-12-12] CLOCK RE-CHECK. setTimeout is monotonic:
  // after the wall clock jumps FORWARD (NTP correction, manual change, DST) a
  // task can be overdue on the wall clock while its handle still counts the old,
  // longer delay. For a task past the 24.8d setTimeout limit that delay is the
  // 24h clamp, so it would fire up to a day late. Compare every armed timer's
  // recorded wall due with the wall clock and re-arm the ones that are now due.
  // The task's CURRENT wall due decides (the record can lag a fire that already
  // advanced its own due). A fire that is in flight has a future due, so it is
  // never touched. Returns the number of timers re-armed.
  TaskScheduler.prototype._recheckArmedWallClock = function _recheckArmedWallClock(now) {
    if (!this._armWallDue || this._armWallDue.size === 0) return 0;
    const at = typeof now === "number" ? now : Date.now();
    let rearmed = 0;
    for (const task of this.store.getTasks()) {
      if (!task || !this._timers.has(task.id)) continue;
      if (task.status === "DONE" || task.active === false) continue;
      if (typeof this._armWallDue.get(task.id) !== "number") continue;
      if (task.type === "one-shot") {
        if (task.status === "PENDING" && Number.isFinite(task.fireAt) && task.fireAt <= at) {
          this._armOneShot(task);
          rearmed++;
        }
      } else if (task.type === "recurring") {
        if (
          task.active === true &&
          Number.isFinite(task.nextFireAt) &&
          task.nextFireAt <= at &&
          !this._execInFlight.has(task.id)
        ) {
          this._armRecurring(task);
          rearmed++;
        }
      }
    }
    return rearmed;
  };

  TaskScheduler.prototype._storeWatchTick = function _storeWatchTick() {
    // [AME v3 2026-10-28] Never re-arm tasks on a stopped scheduler.
    if (!this._running) return;
    // [A6 clock-change-schedules 2026-12-12] Zero extra timers: this 10s tick is
    // already live, so it runs the clock re-check before the mtime watch.
    try {
      this._recheckArmedWallClock();
    } catch (e) {
      require("../logger.js").warn("[Scheduler] Clock re-check failed (non-fatal): " + (e && e.message));
    }
    try {
      const st = require("fs").statSync(this.store.filePath);
      if (this._lastStoreMtime && st.mtimeMs > this._lastStoreMtime) {
        // [AME v3 2026-10-28] I1 FIX: the mtime watermark must advance ONLY after the
        // reload fully succeeds. It used to be assigned before store.load(); one transient
        // read/parse error threw, was swallowed by the catch below, and the watermark had
        // already moved - so every later tick saw st.mtimeMs === _lastStoreMtime, never
        // reloaded, and the externally written task stayed PENDING forever (C49 zombie).
        const reloadStMtime = st.mtimeMs;
        const reloaded = this.store.load();
        const tasks = Array.isArray(reloaded) ? reloaded : reloaded.tasks || [];
        let armed = 0;
        for (const t of tasks) {
          if (this._timers.has(t.id)) continue;
          // [AME v3 2026-10-28] C49 arming was a PHANTOM call: TaskScheduler defines
          // _armOneShot()/_armRecurring() but no _armTask(), so every external write
          // threw TypeError, was swallowed by the catch below, and the watchdog-written
          // task stayed PENDING forever - the exact zombie bug C49 meant to fix.
          // Dispatch by type exactly like _restoreScheduledTasks().
          // NOTE: no "fireAt > now" test - a watchdog may write a reminder due sooner
          // than the 10s tick; _armOneShot() clamps a negative remainder to 0 so an
          // already-due task fires immediately instead of staying PENDING (zombie).
          if (t.type === "one-shot" && t.status === "PENDING" && t.fireAt) {
            this._armOneShot(t);
            armed++;
          } else if (t.type === "recurring" && t.active && t.status !== "DONE" && t.nextFireAt) {
            this._armRecurring(t);
            armed++;
          }
        }
        if (armed > 0) console.log(`[Scheduler] store-watch: re-armed ${armed} externally-added task(s)`);
        // [P0 2026-10-29] Orphan reaper: every path above only ADDS timers.
        // An external cancel/delete removes the task from the store JSON,
        // but its in-memory timer survived and kept firing forever
        // (fleet incident 2026-10-29: 241 beats / 167 silent after the
        // task was gone from scheduled.json — the "heartbeat with no job").
        this._reapOrphanTimers(tasks);
        this._lastStoreMtime = reloadStMtime; // I1: only now is this file version consumed
      } else if (!this._lastStoreMtime) {
        this._lastStoreMtime = st.mtimeMs;
      }
    } catch (e) {
      console.debug("[Scheduler] store-watch tick skipped:", e?.message || e);
    } // C49: logged per W50 ratchet
  };
}

module.exports = { applyStoreWatchFamily };
