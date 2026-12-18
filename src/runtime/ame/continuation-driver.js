"use strict";
/**
 * AME — Continuation Driver (Wave G2)
 * ─────────────────────────────────────────────────────────────────────────────
 * The engine that makes a multi-day mission run WITHOUT the user pressing
 * "continue" repeatedly. It is the physical answer to:
 *   "Each LLM session is finite. How do N sessions finish one big mission?"
 *
 * Model:
 *   - The mission lives on disk (mission-store ledger + cursor).
 *   - The LLM session is a STATELESS worker that is spun up, does ONE unit,
 *     and is discarded.
 *   - This driver is the loop: acquire lock → pick next runnable unit →
 *     build re-entry brief → hand to an injected executor → record outcome →
 *     advance cursor → (auto-fire next) … until there is nothing runnable.
 *
 * Boundaries (the user's explicit requirement):
 *   - A unit that hits a blocker is PARKED, not fatal — the driver keeps
 *     going with other units.
 *   - When nothing is runnable (all parked / waiting on deps), the driver
 *     STOPS and hands a consolidated report back to the human — it never
 *     spins forever.
 *   - Budget (maxUnits / maxWallClockMs) is a hard stop.
 *
 * Design contracts (from AME Deep Spec v4 — Interlock):
 *   - Clock vs Trigger: this driver is the clock; replan is never scheduled
 *     by itself — it is invoked only at defined points (here: onUnitOutcome).
 *   - Phase, not thread: only ONE unit runs at a time (single-runner lock).
 *   - Cursor survives replan: mission-store.applyReplan() keeps the cursor
 *     semantically stable; the driver re-reads nextRunnable() every step.
 */

const { MissionStore } = require("./mission-store");

const DRIVE_RESULT = Object.freeze({
  COMPLETED: "completed", // all units done
  AWAITING_REVIEW: "awaiting-review", // done except units needing human review
  BLOCKED: "blocked", // nothing runnable; blockers parked for human
  BUDGET_EXHAUSTED: "budget-exhausted", // hit maxUnits / wall clock
  LOCKED: "locked", // another runner holds the lock
  ABORTED: "aborted", // executor signalled hard abort
});

class ContinuationDriver {
  /**
   * @param {object} opts
   * @param {MissionStore} opts.store        - the mission ledger (required)
   * @param {Function} opts.executeUnit      - async (unit, brief, ctx) => outcome
   *   outcome shape: { status: 'done'|'blocked'|'review', result?, reason? }
   * @param {Function} [opts.onUnitStart]
   * @param {Function} [opts.onUnitOutcome]
   * @param {Function} [opts.replanHook]     - async (unit, outcome, ctx) => mutation|null
   *   Called after each unit. Return null for no replan. A returned plan
   *   mutation is applied via store.applyReplan() (Phase, not thread).
   * @param {object}  [opts.budget]          - { maxUnits, maxWallClockMs }
   * @param {object}  [opts.logger]
   */
  constructor(opts = {}) {
    if (!opts.store || typeof opts.store.nextRunnable !== "function") {
      throw new Error("ContinuationDriver requires a MissionStore");
    }
    if (typeof opts.executeUnit !== "function") {
      throw new Error("ContinuationDriver requires an executeUnit function");
    }
    this.store = opts.store;
    this.executeUnit = opts.executeUnit;
    this.onUnitStart = opts.onUnitStart || (() => {});
    this.onUnitOutcome = opts.onUnitOutcome || (() => {});
    this.replanHook = opts.replanHook || null;
    // retryParked: when true, a fresh drive() re-queues parked/blocked units
    // back to pending and retries them (across-session retry). Default false =
    // park and escalate to the human at the end of the run (AME default spec).
    this.retryParked = opts.retryParked === true;
    this.budget = {
      maxUnits: opts.budget?.maxUnits ?? 500,
      maxWallClockMs: opts.budget?.maxWallClockMs ?? 6 * 60 * 60 * 1000, // 6h
      // W1110-A27: per-unit hard stop. 0 = derive from the remaining wall clock
      // (so a hung executor can never outlive the mission budget).
      unitTimeoutMs: opts.budget?.unitTimeoutMs ?? 0,
    };
    this.logger = opts.logger || { debug() {}, warn() {} };
    this._aborted = false;
  }

  /** Request a graceful stop after the current unit finishes. */
  abort() {
    this._aborted = true;
  }

  /**
   * The loop. Runs until the mission reaches a terminal-ish state or a
   * boundary is hit. Always releases the lock on exit.
   * @param {object} [ctx] - passed straight through to executeUnit
   * @returns {Promise<{result, unitsRun, summary, brief, parked, review}>}
   */
  async drive(ctx = {}) {
    const started = Date.now();
    const lock = this.store.acquireLock();
    // G1 MissionStore.acquireLock returns { ok:true, lock } on success.
    if (!lock?.ok) {
      return {
        result: DRIVE_RESULT.LOCKED,
        unitsRun: 0,
        summary: "Another runner holds the mission lock.",
      };
    }

    let unitsRun = 0;
    let stoppedForReview = false;
    // W1212: the driver itself stopped a unit because the mission wall clock
    // ran out. The drive verdict follows this flag, not a second Date.now()
    // read: the event loop's timer clock and Date.now() need not agree to the
    // millisecond, and a hair-early read reported a budget stop as `blocked`.
    this._wallClockSpent = false;
    try {
      // Across-session retry: re-open parked/blocked units before the loop.
      this._prepareRun();
      // Guard against a hot loop that never consumes progress.
      const guardMax = this.budget.maxUnits * 4 + 50;
      const guardState = { guard: 0 };

      while (true) {
        const stop = this._shouldStop(guardState, guardMax, unitsRun, started);
        if (stop) return this._finish(stop, unitsRun, stoppedForReview);

        const unit = this.store.nextRunnable();
        if (!unit) break; // nothing runnable → hand back to human

        // Phase, not thread: one unit at a time. Re-entry brief gives the
        // stateless worker the big picture (where it is, what's next).
        const brief = this.store.buildReentryBrief();
        this.store.startUnit(unit.id);
        this._notifyStart(unit, brief);
        const outcome = await this._executeGuarded(unit, brief, ctx, started);
        unitsRun += 1;
        if (this._recordOutcome(unit, outcome)) stoppedForReview = true;
        this._notifyOutcome(unit, outcome);
        await this._runReplanPhase(unit, outcome, brief);
        // The mission clock stopped this unit. Classify through _shouldStop so
        // the boundary order is unchanged (abort -> unit budget -> wall clock):
        // a user's stop that landed during this unit still wins.
        if (this._wallClockSpent) {
          const stop = this._shouldStop(guardState, guardMax, unitsRun, started);
          return this._finish(stop, unitsRun, stoppedForReview);
        }
      }
    } finally {
      this._releaseLockQuietly();
    }

    return this._classify(unitsRun, stoppedForReview);
  }

  /** Across-session retry (retryParked): re-open parked/blocked units before the loop. */
  _prepareRun() {
    if (this.retryParked && typeof this.store.requeueParked === "function") {
      this.store.requeueParked();
    }
  }

  /**
   * One entry per loop turn: which boundary fired (or null to continue).
   * Order: abort → unit budget → wall clock → runaway guard.
   */
  _shouldStop(guardState, guardMax, unitsRun, started) {
    if (this._aborted) {
      return DRIVE_RESULT.ABORTED;
    }
    if (unitsRun >= this.budget.maxUnits) {
      return DRIVE_RESULT.BUDGET_EXHAUSTED;
    }
    if (this._wallClockSpent || Date.now() - started >= this.budget.maxWallClockMs) {
      return DRIVE_RESULT.BUDGET_EXHAUSTED;
    }
    if (++guardState.guard > guardMax) {
      this.logger.warn("[AME:driver] runaway guard tripped");
      return DRIVE_RESULT.BLOCKED;
    }
    return null;
  }

  /** Observer notify: hooks must never break the loop (bounded warn on throw). */
  _notifyStart(unit, brief) {
    try {
      this.onUnitStart(unit, brief);
    } catch (e) {
      // Deliberate re-anchor: main already carries the bounded observer warning.
      this.logger.warn(
        `[AME:driver] onUnitStart observer threw; onUnitStart hook error (unit ${unit?.id}): ${e?.message || e}`,
      );
    }
  }

  /** Observer notify: hooks must never break the loop (bounded warn on throw). */
  _notifyOutcome(unit, outcome) {
    try {
      this.onUnitOutcome(unit, outcome);
    } catch (e) {
      // Deliberate re-anchor: main already carries the bounded observer warning.
      this.logger.warn(
        `[AME:driver] onUnitOutcome observer threw; onUnitOutcome hook error (unit ${unit?.id}): ${e?.message || e}`,
      );
    }
  }

  /**
   * Execute one unit under the wall-clock contract; any throw or empty
   * outcome degrades to a parked unit, never rejects.
   */
  async _executeGuarded(unit, brief, ctx, started) {
    let outcome;
    try {
      // W1110-A27: the docblock promises maxWallClockMs is a HARD stop, but
      // it was only checked BETWEEN units — a hung executor held the mission
      // lock forever. Race each unit against the remaining wall clock.
      const remaining = this.budget.maxWallClockMs - (Date.now() - started);
      outcome = await this._runUnitBounded(unit, brief, ctx, remaining);
    } catch (err) {
      outcome = { status: "blocked", reason: `executor threw: ${err?.message || err}` };
    }
    return outcome || { status: "blocked", reason: "no outcome" };
  }

  /**
   * Record outcome onto the ledger (single source of truth).
   * @returns {boolean} true when the outcome was a review hand-off.
   */
  _recordOutcome(unit, outcome) {
    if (outcome.status === "done") {
      this.store.completeUnit(unit.id, outcome.result ?? null);
      return false;
    }
    if (outcome.status === "review") {
      this.store.reviewUnit(unit.id, outcome.result ?? null);
      return true;
    }
    // blocked (default) → park, keep going with other units
    this.store.parkUnit(unit.id, outcome.reason || "blocked");
    return false;
  }

  /** Replan is a PHASE, invoked here (never self-scheduled). */
  async _runReplanPhase(unit, outcome, brief) {
    if (!this.replanHook) return;
    try {
      const mutation = await this.replanHook(unit, outcome, { store: this.store, brief });
      if (mutation && typeof mutation === "function") {
        this.store.applyReplan(mutation, mutation.rationale || "auto-replan");
      } else if (mutation && typeof mutation === "object") {
        this.store.applyReplan(() => mutation, mutation.rationale || "auto-replan");
      }
    } catch (e) {
      this.logger.warn("[AME:driver] replan hook error: " + (e?.message || e));
    }
  }

  /** Lock release must never mask the drive result (bounded warn on throw). */
  _releaseLockQuietly() {
    try {
      this.store.releaseLock();
    } catch (e) {
      this.logger.warn("[AME:driver] releaseLock threw: " + (e?.message || e));
    }
  }

  /**
   * W1110-A27 — run ONE unit under the wall-clock contract.
   *
   * Before this, `await this.executeUnit(...)` had no time bound: the budget was
   * only consulted between units, so an executor that never settled (hung LLM
   * stream, dead network, awaited socket) held the mission lock for the life of
   * the process and no mission could ever re-drive.
   *
   * settle-once discipline:
   *   - the timer is cleared the moment the executor settles (no stray handle);
   *   - the timer is unref'd so a pending unit deadline never pins the event
   *     loop in node-only paths (scripts / tests / routine boot);
   *   - whichever side lands first wins, and the abandoned executor still gets
   *     a rejection handler — an abandoned promise must never surface later as
   *     a process-level unhandledRejection.
   *
   * @returns {Promise<object>} an outcome shape; never rejects.
   */
  _runUnitBounded(unit, brief, ctx, remainingMs) {
    const configured = Number(this.budget.unitTimeoutMs) || 0;
    const limit = configured > 0 ? Math.min(configured, remainingMs) : remainingMs;
    // No bound at all (no mission wall clock, no unit timeout) → plain call;
    // the caller's try/catch still turns a throw into a parked unit.
    if (!Number.isFinite(limit)) return this.executeUnit(unit, brief, ctx);
    // The mission wall clock is already spent (the loop's own check missed it
    // by a hair). Never start this executor unbounded: that is a hung executor
    // holding the mission lock for the life of the process again (W1110-A27).
    if (remainingMs <= 0) {
      this._wallClockSpent = true;
      return Promise.resolve({
        status: "blocked",
        reason: "unit timeout: mission wall-clock budget was already spent before this unit started",
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Only a deadline equal to the mission's remaining clock means the
        // mission budget is spent; a smaller explicit unitTimeoutMs does not.
        if (!(configured > 0 && configured < remainingMs)) this._wallClockSpent = true;
        resolve({
          status: "blocked",
          reason: `unit timeout: executor exceeded wall-clock budget (${limit}ms)`,
        });
      }, limit);
      // unref is guarded: fake timers in tests return a number, not a handle.
      if (timer && typeof timer.unref === "function") timer.unref();

      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };

      let pending;
      try {
        pending = this.executeUnit(unit, brief, ctx);
      } catch (err) {
        settle({ status: "blocked", reason: `executor threw: ${err?.message || err}` });
        return;
      }
      Promise.resolve(pending).then(settle, (err) =>
        settle({ status: "blocked", reason: `executor threw: ${err?.message || err}` }),
      );
    });
  }

  _classify(unitsRun, stoppedForReview) {
    const units = this.store.load()?.units || [];
    // store._counts() keys by UNIT_STATUS (no `.total`) — derive total here.
    const all = this.store._counts ? this.store._counts(units) : this._counts(units);
    const total = units.length;
    const done = all.done || 0;
    const review = all.review || 0;
    if (total > 0 && done === total) {
      return this._finish(DRIVE_RESULT.COMPLETED, unitsRun, stoppedForReview);
    }
    // Nothing left that the driver can advance; only review units remain.
    const remainingAdvanceable = (all.pending || 0) + (all.running || 0) + (all.blocked || 0) + (all.parked || 0);
    if (review > 0 && remainingAdvanceable === 0) {
      return this._finish(DRIVE_RESULT.AWAITING_REVIEW, unitsRun, stoppedForReview);
    }
    return this._finish(DRIVE_RESULT.BLOCKED, unitsRun, stoppedForReview);
  }

  _counts(units) {
    const c = { total: units.length, pending: 0, running: 0, done: 0, blocked: 0, parked: 0, review: 0 };
    for (const u of units) {
      const s = u.status || "pending";
      if (c[s] !== undefined) c[s] += 1;
    }
    return c;
  }

  _finish(result, unitsRun, stoppedForReview) {
    // Finalise: when the whole mission is done, flip the ledger to COMPLETE so
    // boot-resume (resumeActiveMissions) never re-drives a finished mission.
    if (result === DRIVE_RESULT.COMPLETED && typeof this.store.markComplete === "function") {
      try {
        this.store.markComplete("all units done");
      } catch (e) {
        // [LaneB §5] a failed completion flip leaves the ledger ACTIVE, so
        // boot-resume (resumeActiveMissions) would re-drive a finished mission
        // — count it, warn once, never break the drive result itself.
        this._markCompleteFailures = (this._markCompleteFailures || 0) + 1;
        if (!this._warnedMarkComplete) {
          this._warnedMarkComplete = true;
          console.warn(
            "[AME] markComplete failed for " +
              (this.store && this.store.id ? this.store.id : "mission") +
              " (" +
              this._markCompleteFailures +
              " failure(s)) — ledger stays ACTIVE, boot-resume may re-drive it. last: " +
              String((e && e.message) || e).slice(0, 120),
          );
        }
      }
    }
    const summary = this.store.buildReentryBrief();
    return {
      result,
      unitsRun,
      summary,
      brief: summary,
      stoppedForReview,
      counts: (() => {
        const units = this.store.load()?.units || [];
        return this.store._counts ? this.store._counts(units) : this._counts(units);
      })(),
    };
  }
}

module.exports = { ContinuationDriver, DRIVE_RESULT };
