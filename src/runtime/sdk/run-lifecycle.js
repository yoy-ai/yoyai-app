// run-lifecycle.js — THE single owner of a turn's lifecycle.
//
// WHY THIS EXISTS (2026-11-12, Boss directive "reduction fix"):
//   agent.js took 172 commits in 30 days and every one was a different symptom
//   of the same missing thing: no single authority for "is this turn running?".
//   Seven independent mechanisms had grown around it —
//     · progress-watchdog.js      (no-progress abort)
//     · abort-gate.js             (abort storm)
//     · stream-timers-consume.js  (idle timer + _toolRunning counter)
//     · tool-settlement.js        (tool "settled" bookkeeping)
//     · tool-input-progress.js    (tool-input chunks invisible to the watchdog)
//     · run-inner-stop-when.js    (completion gate)
//     · turn-resume.js            (auto-resume after a transient outage)
//   Each new guard read or wrote its own timer/flag, so they could disagree:
//   a failed tool stayed "running" (P3-145), an abort could storm a shut gate
//   (P3-138/139), a tool-input stream beat neither timer (P3-143), resume could
//   resurrect a settled turn (#960-b). Every fix added a mechanism; each new
//   mechanism created the next bug.
//
// WHAT THIS IS
//   A pure state machine with ONE clock and ONE terminal transition. Consumers
//   stop keeping their own counters and ask this object instead.
//
//   phases:  idle → starting → streaming ⇄ tool-wait → aborting → settled
//
// INVARIANTS (these are the bugs the old guards kept re-fixing)
//   I1  exactly one phase at any time
//   I2  abort is IDEMPOTENT and terminal — a second abort is a no-op, which is
//       what structurally ends abort storms (P3-138/139)
//   I3  a beat can never move a run out of aborting/settled, so a late chunk or
//       a resume attempt cannot resurrect a dead turn (#960-b)
//   I4  tool waits are COUNTED (enter/leave with a token), so a failed tool that
//       settles as tool-error releases the wait exactly once (P3-145)
//   I5  settle happens exactly once and records why
//   I6  every decision is derived from timestamps passed IN (now), never from
//       internal timers — the manager is testable and has no event-loop coupling
//
// The transition table is data, not code, so a future phase can be added in one
// place instead of seven.

const PHASES = Object.freeze({
  IDLE: "idle",
  STARTING: "starting",
  STREAMING: "streaming",
  TOOL_WAIT: "tool-wait",
  ABORTING: "aborting",
  SETTLED: "settled",
});

// from → allowed next phases
const TRANSITIONS = Object.freeze({
  idle: ["starting"],
  starting: ["streaming", "aborting"],
  streaming: ["tool-wait", "aborting", "settled", "streaming"],
  "tool-wait": ["streaming", "tool-wait", "aborting", "settled"],
  aborting: ["settled"],
  settled: [],
});

const DEFAULTS = Object.freeze({
  // A stream that produces no chunk for this long is dead (was 300s scattered).
  streamIdleMs: 300000,
  // While a tool runs the model may legitimately be silent (shell/test).
  toolIdleMs: 600000,
  // No observable progress at all (what the old watchdog measured).
  noProgressMs: 1800000,
  // Hard wall clock for the whole turn.
  wallMs: 3600000,
});

class RunLifecycle {
  /**
   * @param {{id?:string, now?:number, limits?:object}} [opts]
   */
  constructor(opts = {}) {
    this.id = opts.id || `run-${Date.now().toString(36)}`;
    this.limits = Object.assign({}, DEFAULTS, opts.limits || {});
    this.phase = PHASES.IDLE;
    this.startedAt = null;
    this.settledAt = null;
    this.abortReason = null;
    this.settleReason = null;
    // clocks (all ms timestamps)
    this.lastBeatAt = null;
    this.lastProgressAt = null;
    this.lastToolActivityAt = null;
    this.lastModelWaitAt = null;
    // counters
    this.steps = 0;
    this.toolWaits = new Map(); // token -> startedAt
    this.abortsRequested = 0;
    this.abortsHonoured = 0;
    this.history = []; // [{at, from, to, why}]
    this._seq = 0;
  }

  // ── state queries ───────────────────────────────────────────────────────
  isTerminal() {
    return this.phase === PHASES.ABORTING || this.phase === PHASES.SETTLED;
  }
  isAborted() {
    return this.phase === PHASES.ABORTING || this.phase === PHASES.SETTLED;
  }
  toolWaitCount() {
    return this.toolWaits.size;
  }
  inToolWait() {
    return this.toolWaits.size > 0;
  }

  // ── transitions ─────────────────────────────────────────────────────────
  _to(next, at, why) {
    const allowed = TRANSITIONS[this.phase] || [];
    if (!allowed.includes(next)) {
      return false; // I1: illegal transition is refused, never forced
    }
    this.history.push({ at, from: this.phase, to: next, why: why || null });
    this.phase = next;
    return true;
  }

  start(now = Date.now()) {
    if (this.phase !== PHASES.IDLE) return false;
    this.startedAt = now;
    this.lastBeatAt = now;
    this.lastProgressAt = now;
    this.lastModelWaitAt = now;
    return this._to(PHASES.STARTING, now, "start");
  }

  /** The model call was issued — we are now waiting on the provider. */
  streaming(now = Date.now()) {
    if (this.isTerminal()) return false; // I3
    if (this.phase === PHASES.TOOL_WAIT && this.toolWaits.size > 0) return false;
    this.lastModelWaitAt = now;
    this.beat(now);
    return this._to(PHASES.STREAMING, now, "stream");
  }

  /** Any sign of life from the provider or the tool layer. */
  beat(now = Date.now()) {
    if (this.isTerminal()) return false; // I3: no resurrection
    this.lastBeatAt = now;
    return true;
  }

  /** Real work happened (text written, tool produced a result). */
  progress(now = Date.now()) {
    if (this.isTerminal()) return false;
    this.lastProgressAt = now;
    this.lastBeatAt = now;
    return true;
  }

  /**
   * A tool started. Returns a token that MUST be passed back to leaveTool().
   * Counting (not a boolean) is what fixes "failed tool stayed running" (P3-145).
   */
  enterTool(name, now = Date.now()) {
    if (this.isTerminal()) return null;
    const token = `${++this._seq}:${name || "tool"}`;
    this.toolWaits.set(token, now);
    this.lastToolActivityAt = now;
    this.lastBeatAt = now;
    if (this.phase === PHASES.STREAMING || this.phase === PHASES.STARTING) {
      this._to(PHASES.TOOL_WAIT, now, `tool:${name || "tool"}`);
    }
    return token;
  }

  /** A tool settled — success, error or not-found all come through here once. */
  leaveTool(token, now = Date.now(), outcome = "ok") {
    if (!token || !this.toolWaits.has(token)) return false;
    this.toolWaits.delete(token);
    this.lastToolActivityAt = now;
    this.lastBeatAt = now;
    if (outcome === "ok" || outcome === "error") this.lastProgressAt = now;
    if (this.toolWaits.size === 0 && this.phase === PHASES.TOOL_WAIT && !this.isTerminal()) {
      this._to(PHASES.STREAMING, now, `tool-settled:${outcome}`);
    }
    return true;
  }

  step(now = Date.now()) {
    if (this.isTerminal()) return false;
    this.steps += 1;
    return this.beat(now);
  }

  /**
   * Request an abort. IDEMPOTENT: the first call wins, later calls are counted
   * and ignored — this is what removes abort storms (I2 / P3-138, P3-139).
   * @returns {boolean} true only for the call that actually transitioned
   */
  abort(reason, now = Date.now()) {
    this.abortsRequested += 1;
    if (this.isTerminal()) {
      return false; // already aborting/settled — do not storm the gate
    }
    const ok = this._to(PHASES.ABORTING, now, reason);
    if (ok) this.abortsHonoured += 1;
    this.abortReason = reason || "abort";
    return ok;
  }

  /** Close the run exactly once (I5). */
  settle(reason, now = Date.now()) {
    if (this.phase === PHASES.SETTLED) return false;
    this.settledAt = now;
    this.settleReason = reason || this.abortReason || "completed";
    if (this.phase === PHASES.IDLE) {
      this.startedAt = now;
      this.phase = PHASES.STARTING;
    }
    if (!this._to(PHASES.SETTLED, now, this.settleReason)) {
      // aborting → settled is always legal; anything else is forced
      this.history.push({ at: now, from: this.phase, to: PHASES.SETTLED, why: "forced:" + this.settleReason });
      this.phase = PHASES.SETTLED;
    }
    this.toolWaits.clear();
    return true;
  }

  // ── derived decisions ───────────────────────────────────────────────────
  /**
   * Would we abort right now, and why? Single source of truth for every
   * watchdog. Pure function of (timestamps, limits) — no timers inside.
   * @returns {{abort:boolean, reason?:string, idleMs:number, noProgressMs:number, wallMs:number}}
   */
  evaluate(now = Date.now()) {
    const idleMs = this.lastBeatAt === null ? 0 : now - this.lastBeatAt;
    const noProgressMs = this.lastProgressAt === null ? 0 : now - this.lastProgressAt;
    const wallMs = this.startedAt === null ? 0 : now - this.startedAt;
    const out = { abort: false, idleMs, noProgressMs, wallMs };

    if (this.isTerminal()) return out;

    if (wallMs > this.limits.wallMs) {
      return Object.assign(out, { abort: true, reason: "wall_clock_exceeded" });
    }
    const idleLimit = this.inToolWait() ? this.limits.toolIdleMs : this.limits.streamIdleMs;
    if (idleMs > idleLimit) {
      return Object.assign(out, {
        abort: true,
        reason: this.inToolWait() ? "tool_idle_exceeded" : "stream_idle_exceeded",
      });
    }
    if (noProgressMs > this.limits.noProgressMs) {
      return Object.assign(out, { abort: true, reason: "no_progress_exceeded" });
    }
    return out;
  }

  snapshot(now = Date.now()) {
    return {
      id: this.id,
      phase: this.phase,
      steps: this.steps,
      toolWaits: this.toolWaits.size,
      abortsRequested: this.abortsRequested,
      abortsHonoured: this.abortsHonoured,
      abortReason: this.abortReason,
      settleReason: this.settleReason,
      ...this.evaluate(now),
    };
  }
}

module.exports = { RunLifecycle, PHASES, TRANSITIONS, DEFAULTS };
