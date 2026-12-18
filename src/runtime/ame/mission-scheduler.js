/**
 * AME Wave G10 — Mission Scheduler (event-driven continuation chain)
 *
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE (verbatim intent):
 *   "唔好用 set 死時間。當一個 pass / section 完全做完，先至自動（隔約 5 秒）
 *    再 fire 另一個。每一次一定係完成後先至出街 — 唔係定時。"
 *
 *   → The next session fires ONLY AFTER the previous session has fully
 *     completed (awaited), plus a short idle delay. NEVER mid-work.
 *   → Stop cleanly on: COMPLETE / review-needed / dead-end blockage /
 *     lock-held / abort. Do NOT keep looping when continuing is pointless.
 *   → Dead-end rule: if the only remaining work is BLOCKED behind a
 *     parked/blocked dependency (human must resolve it), STOP — doing the
 *     rest is wasted.
 * ─────────────────────────────────────────────────────────────────────────
 *
 * This is the "last mile" that turns the AME engine from a
 * "call once → run one session" library into a self-driving chain.
 *
 * Design notes:
 *   - `runSession` is injectable (defaults to continuation-host.runMission)
 *     so the chain is unit-testable with zero timers / zero wall-clock.
 *   - Concurrency-safe: the MissionStore Single-Runner Lock means two
 *     schedulers can never drive the same mission at once; a LOCKED result
 *     stops this chain immediately (fixes the historic double-fire class).
 */

const { GATE } = require("./continuation-host");
const {
  MissionStore,
  MISSION_STATUS,
  UNIT_STATUS,
} = require("./mission-store");

const DEFAULT_IDLE_MS = 5000; // ~5s between sessions (Boss's spec)
const DEFAULT_MAX_SESSIONS = 50; // runaway guard
const DEFAULT_MAX_TOTAL_MS = 6 * 60 * 60 * 1000; // 6h hard cap per chain

const DECISION = Object.freeze({
  CONTINUE: "continue", // runnable work remains → fire next session after idle
  STOP_COMPLETE: "stop-complete", // mission fully done
  STOP_REVIEW: "stop-review", // results wait for human review
  STOP_DEADEND: "stop-deadend", // only blocked-behind-human work remains
  STOP_NOT_ACTIVE: "stop-not-active", // mission missing / not ACTIVE
  STOP_LOCKED: "stop-locked", // another runner holds the lock
  STOP_ABORTED: "stop-aborted", // user/system abort
  STOP_BUDGET: "stop-budget", // chain-level runaway cap hit
  // [2026-11-22 R&D] Mission-level decay stop. AME already stops a unit after bounded retries and already
  // detects a dead end (every remaining unit stuck). What it did NOT have is the middle case that actually
  // burns sessions: half the plan parks, the other half is still "runnable", so the chain keeps firing turns
  // against a plan that is not working. Measured basis: 5 real missions closed with 12 parked units, and the
  // store had no vocabulary for "this mission is decaying". STOP_DECAY names it and stops it.
  STOP_DECAY: "stop-decay", // too many units parked/blocked to be worth another session
  STOP_ERROR: "stop-error", // unexpected error
});

const TERMINAL_BLOCK = new Set([UNIT_STATUS.PARKED, UNIT_STATUS.BLOCKED]);

/**
 * Mission-decay verdict — the rule behind DECISION.STOP_DECAY, as a pure function.
 *
 * A mission is decaying when its DECIDED units (done + parked + blocked) show that parking is not the exception:
 * at least DECAY_MIN_DECIDED decisions have been made and at least half of them ended parked/blocked. Dead-end
 * detection cannot see this case because runnable units still exist, so the chain keeps firing sessions at a plan
 * that is not working.
 *
 * Thresholds are deliberately blunt and named, not tuned against a sample of five missions.
 */
const DECAY_MIN_DECIDED = 4;
function missionDecay(units) {
  const list = Array.isArray(units) ? units : [];
  const parked = list.filter((u) => TERMINAL_BLOCK.has(u.status)).length;
  const done = list.filter((u) => u.status === UNIT_STATUS.DONE).length;
  const decided = parked + done;
  const decays = decided >= DECAY_MIN_DECIDED && parked * 2 >= decided;
  return {
    decays,
    parked,
    done,
    decided,
    reason: decays
      ? `${parked} of ${decided} decided unit(s) are parked/blocked — the plan is decaying, not progressing`
      : "",
  };
}


/**
 * Pending units that can NEVER run without human input, because some
 * (transitive) dependency is PARKED or BLOCKED. If this equals all pending
 * units, continuing is wasted → dead-end.
 */
function stuckUnitIds(data, opts = {}) {
  const units = (data && data.units) || [];
  const byId = new Map(units.map((u) => [u.id, u]));
  // [W1110-A35] `retryParked` makes PARKED/BLOCKED non-terminal *by contract*:
  // ContinuationDriver.doDrive() calls MissionStore.requeueParked() at the top of
  // EVERY session, so a parked blocker is re-opened before the next pass. Counting
  // it as terminal here declared the dead-end BEFORE that session could ever run —
  // the retry option existed but was unreachable through the scheduler.
  const terminal = opts.retryParked
    ? new Set()
    : new Set(units.filter((u) => TERMINAL_BLOCK.has(u.status)).map((u) => u.id));
  const stuck = [];
  for (const u of units) {
    if (u.status !== UNIT_STATUS.PENDING) continue;
    const seen = new Set();
    const stack = [...(u.dependsOn || [])];
    let blocked = false;
    while (stack.length) {
      const d = stack.pop();
      if (seen.has(d)) continue;
      seen.add(d);
      if (terminal.has(d)) {
        blocked = true;
        break;
      }
      const du = byId.get(d);
      if (du && Array.isArray(du.dependsOn)) stack.push(...du.dependsOn);
    }
    if (blocked) stuck.push(u.id);
  }
  return stuck;
}

/** Is there any PENDING unit whose dependencies are all satisfied? */
function hasRunnableUnit(data, store) {
  const units = (data && data.units) || [];
  const done = new Set(
    units.filter((u) => u.status === UNIT_STATUS.DONE).map((u) => u.id),
  );
  return units.some(
    (u) =>
      u.status === UNIT_STATUS.PENDING &&
      (u.dependsOn || []).every((dep) => done.has(dep)),
  );
}

class MissionScheduler {
  /**
   * @param {object} opts
   * @param {string} opts.dir                 - mission directory (ledger)
   * @param {(unit, ctx) => any} opts.run     - per-unit worker
   * @param {Function} [opts.runSession]      - override for tests (defaults to runMission)
   * @param {number} [opts.idleMs=5000]       - idle delay between sessions
   * @param {number} [opts.maxSessions=50]    - runaway guard
   * @param {number} [opts.maxTotalMs]        - chain wall-clock guard
   * @param {number} [opts.maxUnits]          - per-session unit cap (passed through)
   * @param {number} [opts.maxWallClockMs]    - per-session wall-clock cap
   * @param {boolean} [opts.retryParked=false]
   * @param {Function} [opts.replanHook]
   * @param {(ms:number)=>Promise<void>} [opts.sleep] - injectable idle (tests: no-op)
   * @param {(ev:object)=>void} [opts.onEvent]        - observability
   */
  constructor(opts = {}) {
    if (!opts.dir) throw new Error("MissionScheduler: opts.dir is required");
    if (typeof opts.run !== "function")
      throw new Error("MissionScheduler: opts.run is required");
    this.dir = opts.dir;
    this._run = opts.run;
    this._runSession =
      opts.runSession || require("./continuation-host").runMission;
    this.idleMs = Number.isFinite(opts.idleMs) ? opts.idleMs : DEFAULT_IDLE_MS;
    this.maxSessions = Number.isFinite(opts.maxSessions)
      ? opts.maxSessions
      : DEFAULT_MAX_SESSIONS;
    this.maxTotalMs = Number.isFinite(opts.maxTotalMs)
      ? opts.maxTotalMs
      : DEFAULT_MAX_TOTAL_MS;
    this.maxUnits = opts.maxUnits;
    this.maxWallClockMs = opts.maxWallClockMs;
    this.retryParked = !!opts.retryParked;
    this.replanHook = opts.replanHook;
    this._sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this._onEvent = typeof opts.onEvent === "function" ? opts.onEvent : () => {};

    // chain-level state (reset per run())
    this._sessions = 0;
    this._running = false;
    this._stopped = null;
  }

  /**
   * Inspect one session's outcome + the on-disk mission state, and decide
   * whether to continue or stop.
   * @returns {{decision:string, reason:string}}
   */
  decide(outcome, data) {
    const gate = outcome && outcome.gate ? outcome.gate.gate : null;
    const result = outcome && outcome.result;

    if (result === "no-mission" || gate === GATE.NOT_ACTIVE) {
      return { decision: DECISION.STOP_NOT_ACTIVE, reason: "mission missing or not ACTIVE" };
    }
    if (gate === GATE.LOCKED) {
      return { decision: DECISION.STOP_LOCKED, reason: "another runner holds the lock" };
    }
    if (result === "aborted") {
      return { decision: DECISION.STOP_ABORTED, reason: "aborted by user/system" };
    }
    if (gate === GATE.COMPLETE) {
      return { decision: DECISION.STOP_COMPLETE, reason: "all units done" };
    }
    if (gate === GATE.AWAITING_REVIEW) {
      return { decision: DECISION.STOP_REVIEW, reason: "results awaiting human review" };
    }

    // ── Decay detection (2026-11-22) ──
    // Applied only when there is still runnable work, i.e. exactly the case dead-end detection cannot see:
    // the chain would otherwise keep firing. Thresholds are deliberately blunt and named, not tuned:
    // at least 4 decided units, and parked+blocked >= half of them.
    if (data) {
      const verdict = missionDecay(data.units);
      if (verdict.decays) {
        return {
          decision: DECISION.STOP_DECAY,
          reason: verdict.reason + "; stopping instead of spending another session on it",
        };
      }
    }

    // Dead-end detection: pending work exists but is blocked behind a
    // parked/blocked dependency → continuing is wasted.
    if (data) {
      const stuck = stuckUnitIds(data, { retryParked: this.retryParked });
      const pending = (data.units || []).filter(
        (u) => u.status === UNIT_STATUS.PENDING,
      ).length;
      if (pending > 0 && stuck.length === pending) {
        return {
          decision: DECISION.STOP_DEADEND,
          reason: `all ${pending} remaining unit(s) blocked behind a parked/blocked dependency`,
        };
      }
    }

    if (gate === GATE.FINAL_SWEEP) {
      // Only parked/blocked remain and they are NOT all stuck (some may be
      // retryable) → fall through to continue only if runnable work exists.
      if (data && hasRunnableUnit(data, this)) {
        return { decision: DECISION.CONTINUE, reason: "runnable work remains" };
      }
      // [W1110-A35] retryParked contract: the NEXT session re-opens every
      // parked/blocked unit (requeueParked) before it does anything else, so
      // stopping now would silently skip the retry the caller asked for.
      const retryable = (data && (data.units || []).filter((u) => TERMINAL_BLOCK.has(u.status)).length) || 0;
      if (this.retryParked && retryable > 0) {
        return {
          decision: DECISION.CONTINUE,
          reason: `retryParked: next session re-queues ${retryable} parked/blocked unit(s)`,
        };
      }
      return { decision: DECISION.STOP_DEADEND, reason: "only parked/blocked remain" };
    }

    if (gate === GATE.NONE) {
      return { decision: DECISION.CONTINUE, reason: "runnable work remains" };
    }

    // BUDGET_EXHAUSTED / BLOCKED per-session results, or unknown → be safe:
    // continue only if the disk shows runnable work; else stop.
    if (data && hasRunnableUnit(data, this)) {
      return { decision: DECISION.CONTINUE, reason: "session budget/blocker — runnable work remains" };
    }
    return { decision: DECISION.STOP_DEADEND, reason: "no runnable work remains" };
  }

  /**
   * The auto-chain loop. Awaits each session to FULLY complete before the
   * idle delay + next session. Never fires mid-work.
   * @returns {Promise<object>} chain summary
   */
  async run() {
    if (this._running) {
      return { ran: false, reason: "already-running", sessions: this._sessions };
    }
    this._running = true;
    this._sessions = 0;
    this._stopped = null;
    const startedAt = Date.now();
    const log = [];

    try {
      for (;;) {
        if (this._sessions >= this.maxSessions) {
          this._stopped = { decision: DECISION.STOP_BUDGET, reason: `maxSessions (${this.maxSessions}) reached` };
          break;
        }
        if (Date.now() - startedAt >= this.maxTotalMs) {
          this._stopped = { decision: DECISION.STOP_BUDGET, reason: "maxTotalMs reached" };
          break;
        }

        this._sessions += 1;
        const sessionNo = this._sessions;
        this._onEvent({ type: "session-start", session: sessionNo });

        let outcome;
        try {
          outcome = await this._runSession({
            dir: this.dir,
            run: this._run,
            maxUnits: this.maxUnits,
            maxWallClockMs: this.maxWallClockMs,
            retryParked: this.retryParked,
            replanHook: this.replanHook,
          });
        } catch (err) {
          this._stopped = { decision: DECISION.STOP_ERROR, reason: `session threw: ${err && err.message}` };
          this._onEvent({ type: "session-error", session: sessionNo, error: String(err && err.message) });
          break;
        }

        // Reload authoritative on-disk state for the decision.
        let data = null;
        try {
          data = new MissionStore({ dir: this.dir }).load();
        } catch (e) {
          // [LaneB 2026-11-09] §5: defense-in-depth — load() normally warns and
          // returns null for unreadable files; this arm is for structural throws.
          data = null;
          this._onEvent({
            type: "ledger-reload-failed",
            session: sessionNo,
            error: `load threw: ${String((e && e.message) || e).slice(0, 160)}`,
          });
        }
        if (data == null) {
          // [LaneB 2026-11-09] §5: the store warns for unreadable files, but the
          // scheduler silently reasoned over a null ledger — surface it per
          // session so a torn ledger can never steer decisions invisibly.
          this._onEvent({
            type: "ledger-reload-failed",
            session: sessionNo,
            error: "ledger reload returned null (unreadable/absent after session)",
          });
        }

        const { decision, reason } = this.decide(outcome, data);
        const entry = {
          session: sessionNo,
          result: outcome && outcome.result,
          unitsRun: outcome && outcome.unitsRun,
          gate: outcome && outcome.gate && outcome.gate.gate,
          decision,
          reason,
          // P1: carry the human-readable re-entry brief + counts so downstream
          // reporting surfaces substance (what/why/next), not a bare tick.
          summary: outcome && outcome.summary,
          counts: outcome && outcome.counts,
        };
        log.push(entry);
        this._onEvent({ type: "session-end", ...entry });

        if (decision !== DECISION.CONTINUE) {
          this._stopped = { decision, reason };
          break;
        }

        // Completion-triggered idle: only AFTER this session fully finished.
        if (this.idleMs > 0) await this._sleep(this.idleMs);
      }
    } finally {
      this._running = false;
    }

    return {
      ran: true,
      sessions: this._sessions,
      stopped: this._stopped,
      elapsedMs: Date.now() - startedAt,
      log,
    };
  }
}

module.exports = {
  MissionScheduler,
  DECISION,
  stuckUnitIds,
  hasRunnableUnit,
  missionDecay, // exported so the rule can be tested as a rule, not through a constructed scheduler
};
