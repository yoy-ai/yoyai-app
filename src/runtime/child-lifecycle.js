// child-lifecycle.js — ONE owner for every helper process (embedder, whisper, …)
//
// WHY THIS EXISTS (Boss directive 2026-11-12: "find the root cause, cure it at the
// root, cut the weeds and pull the roots"). Mission C found local-embedder.js had
// 27 of 32 commits marked `fix` in 60 days and NOT ONE of them removed a mechanism,
// because the child process had no single owner and no explicit state:
//
//   e9364abf3  flap loop     — a normal spin-down exit was classified as a crash,
//                              and two spawn paths raced each other
//   cc669d677  cold-load race — spawn allowed from several code paths
//   e005ff41d  overnight hang — had to add generation-scoped exit + single init
//   2026-11-03 probe SIGKILLed its own in-flight batch
//   2026-11-04 idle spin-down was instantly undone by an in-flight health check
//   2026-11-04 poison quarantine (3 bad items could freeze 1,500 good ones)
//
// Every one of those is the same missing thing: WHO owns the process, WHAT state is
// it in, and WHICH generation do these events belong to.
//
// THE RULE THIS ENFORCES
//   · exactly one transition authority (this object)
//   · stopping is only legal at refcount 0  → a probe can never kill live work
//   · an exit during `stopping` is EXPECTED; anywhere else it is a fault
//   · every event carries a generation; stale events are ignored by construction
//   · health is a pure function of (timestamps, limits) — no actor may "decide"
//     to kill based on one bad probe
//
// Not wired into production yet: pure module + invariant tests first (same
// discipline as run-lifecycle.js, which is live in shadow mode today).

const STATES = Object.freeze({
  STOPPED: "stopped",
  STARTING: "starting",
  READY: "ready",
  BUSY: "busy",
  STOPPING: "stopping",
  FAILED: "failed",
});

// Legal transitions per state. Anything else is refused (never forced silently).
const TRANSITIONS = Object.freeze({
  stopped: ["starting"],
  starting: ["ready", "failed", "stopping"],
  ready: ["busy", "stopping", "failed"],
  busy: ["ready", "stopping", "failed"],
  stopping: ["stopped", "failed"],
  failed: ["starting", "stopped"],
});

const DEFAULTS = Object.freeze({
  startTimeoutMs: 60000, // spawn → ready
  stopTimeoutMs: 15000, // stop → exited
  idleShutdownMs: 8 * 3600 * 1000, // the embedder's 8h spin-down
  unhealthyAfterMs: 120000, // no successful work for this long while ready
});

class ChildLifecycle {
  /**
   * @param {{
   *   name?: string,
   *   spawn?: () => Promise<any>,
   *   kill?: (handle:any, why:string) => Promise<void>|void,
   *   logger?: object,
   *   limits?: object,
   * }} opts  spawn/kill are INJECTED so this class never touches a real process;
   *          production passes the real ones, tests pass fakes.
   */
  constructor(opts = {}) {
    this.name = opts.name || "child";
    this._spawn = opts.spawn || (() => Promise.resolve({}));
    this._kill = opts.kill || (() => Promise.resolve());
    this._log = opts.logger || null;
    this.limits = Object.assign({}, DEFAULTS, opts.limits || {});
    // [HOST-SHARE 2026-11-29] Optional injected clock-reader: when a child
    // process is shared across processes (whisper host-share), the owner's
    // own refcount can't see other instances' requests. activityProbe()
    // returns a timestamp (ms) of the last EXTERNAL use, or 0/never. It
    // must never throw; it only WIDENS the idle baseline (can veto a kill,
    // can never cause one) — evaluate() stays a pure function of
    // (timestamps, limits) and this object stays the ONE kill authority.
    this._activityProbe = typeof opts.activityProbe === "function" ? opts.activityProbe : null;

    this.state = STATES.STOPPED;
    this.generation = 0;
    this.handle = null;
    /** in-flight spawn promise — lets a racing caller await the SAME spawn */
    this._startFlight = null;
    /** in-flight work count — the ONLY thing that may block a stop */
    this.refcount = 0;
    this.startedAt = null;
    this.readyAt = null;
    this.lastWorkAt = null;
    this.lastErrorAt = null;
    this.lastError = null;
    this.stopReason = null;
    this.failReason = null;
    /** set while a stop was requested but deferred because refcount > 0 */
    this.stopDeferred = false;
    /** generation of the child this lifecycle stopped itself - its late `exit` is expected (onExit) */
    this._stoppedGen = null;
    this.history = [];
  }

  // ── queries ────────────────────────────────────────────────────────────
  isReady() {
    return this.state === STATES.READY || this.state === STATES.BUSY;
  }
  isAlive() {
    return this.state === STATES.STARTING || this.isReady() || this.state === STATES.STOPPING;
  }
  canStop() {
    return this.refcount === 0;
  }

  _to(next, why) {
    if (!(TRANSITIONS[this.state] || []).includes(next)) return false;
    this.history.push({ at: Date.now(), from: this.state, to: next, why: why || null });
    this.state = next;
    return true;
  }

  _note(msg) {
    if (this._log && typeof this._log.debug === "function") {
      this._log.debug(`[ChildLifecycle:${this.name}] ${msg} (gen ${this.generation})`);
    }
  }

  // ── lifecycle ──────────────────────────────────────────────────────────
  /**
   * Start the child. Single-flight: a second call while starting/ready is a no-op
   * returning the existing handle — this is what removes the cold-load race and the
   * double-spawner race without any mutex flag of its own.
   */
  async start(why = "start") {
    // Single-flight. A caller arriving mid-spawn must ride the SAME flight —
    // returning this.handle here would hand it `null` (the handle is only
    // assigned when the spawn resolves), which reads as "start failed" and
    // silently drops a legitimate concurrent demand embed during cold load.
    if (this.state === STATES.STARTING && this._startFlight) return this._startFlight;
    if (this.isAlive()) return this.handle; // idempotent by construction
    if (!this._to(STATES.STARTING, why)) return null;

    this.generation += 1;
    this.startedAt = Date.now();
    this.readyAt = null;
    this.stopReason = null;
    this.failReason = null;

    this._startFlight = (async () => {
      try {
        this.handle = await this._spawn({ generation: this.generation });
        this.readyAt = Date.now();
        this.lastWorkAt = this.readyAt;
        this._to(STATES.READY, "spawned");
        this._note("ready");
        return this.handle;
      } catch (e) {
        this.lastError = e && e.message ? e.message : String(e);
        this.lastErrorAt = Date.now();
        this.failReason = "spawn_failed";
        this._to(STATES.FAILED, "spawn_failed");
        if (this._log && typeof this._log.warn === "function") {
          this._log.warn(`[ChildLifecycle:${this.name}] spawn failed: ${this.lastError}`);
        }
        return null;
      }
    })();
    try {
      return await this._startFlight;
    } finally {
      this._startFlight = null;
    }
  }

  /**
   * Mark work as in flight. Returns a release function that MUST be called.
   * While refcount > 0 the process cannot stop — which structurally fixes both
   * "probe kills its own batch" and "spin-down undone by in-flight check".
   */
  acquire(why = "work") {
    if (!this.isReady()) return null;
    this.refcount += 1;
    this.lastWorkAt = Date.now();
    this._to(STATES.BUSY, why);
    let released = false;
    return (outcome = "ok") => {
      if (released) return false; // idempotent release
      released = true;
      this.refcount = Math.max(0, this.refcount - 1);
      this.lastWorkAt = Date.now();
      if (outcome === "error") {
        this.lastErrorAt = Date.now();
        this.lastError = "work_error";
      }
      if (this.refcount === 0 && this.state === STATES.BUSY) {
        this._to(STATES.READY, `work-${outcome}`);
      }
      if (this.refcount === 0 && this.stopDeferred) {
        this.stopDeferred = false;
        // the deferred stop now proceeds; caller of stop() already resolved
        this.stop("deferred_stop").catch((e) => {
          if (this._log && typeof this._log.debug === "function") {
            const trail = ((e && e.message) || String(e)).slice(0, 200);
            this._log.debug(`[ChildLifecycle:${this.name}] deferred_stop rejected: ${trail}`);
          }
        });
      }
      return true;
    };
  }

  /**
   * Stop the child. If work is in flight the stop is DEFERRED until the last
   * acquire() is released — never killed mid-batch.
   * @returns {Promise<boolean>} true when the process actually stopped
   */
  async stop(reason = "stop") {
    if (this.state === STATES.STOPPED) return true;
    if (!this.canStop()) {
      this.stopDeferred = true;
      this.stopReason = reason;
      this._note(`stop deferred (${this.refcount} in-flight) — ${reason}`);
      return false;
    }
    if (!this._to(STATES.STOPPING, reason)) return false;
    this.stopReason = reason;
    const gen = this.generation;
    try {
      await this._kill(this.handle, reason);
    } catch (e) {
      if (this._log && typeof this._log.warn === "function") {
        this._log.warn(`[ChildLifecycle:${this.name}] kill threw: ${e && e.message}`);
      }
    }
    // The OS delivers `exit` asynchronously: whenever it arrives for this
    // generation, it is the exit we asked for (see onExit).
    this._stoppedGen = gen;
    this.handle = null;
    this._to(STATES.STOPPED, `stopped:${reason}`);
    this._note(`stopped by ${reason} (gen ${gen})`);
    return true;
  }

  /**
   * Report that the child exited. THIS is where the old code went wrong:
   *  · exit during `stopping`  → expected, no alarm (was classified as crash)
   *  · exit in any other state → fault, go to FAILED
   * @param {number} generation the generation the exit belongs to
   * @param {{code?:number, signal?:string}} [info]
   */
  onExit(generation, info = {}) {
    if (generation !== this.generation) {
      this._note(`ignored stale exit (gen ${generation} != ${this.generation})`);
      return { expected: false, ignored: true };
    }
    const wasStopping = this.state === STATES.STOPPING;
    // [2026-12-10] A kill can return before the process is gone (the embedder's
    // _killChildHard only sends the signal), so `exit` usually arrives AFTER
    // stop() completed: state STOPPED, same generation. That is our own stop
    // finishing - expected. Until this line it took the fault branch, and every
    // idle spin-down logged "unexpected exit" with expected=false.
    const ownStopLate = this.state === STATES.STOPPED && this._stoppedGen === generation;
    this.handle = null;
    if (wasStopping || ownStopLate) {
      if (wasStopping) this._to(STATES.STOPPED, "exit_during_stop");
      return { expected: true, ignored: false };
    }
    this.lastError = `exit code=${info.code} signal=${info.signal || "none"}`;
    this.lastErrorAt = Date.now();
    this.failReason = "unexpected_exit";
    this._to(STATES.FAILED, "unexpected_exit");
    if (this._log && typeof this._log.warn === "function") {
      this._log.warn(`[ChildLifecycle:${this.name}] unexpected exit: ${this.lastError}`);
    }
    return { expected: false, ignored: false };
  }

  /** Work succeeded — the only signal that resets the health clock. */
  recordWork(now = Date.now()) {
    this.lastWorkAt = now;
  }

  // ── health: pure, no side effects, no actor may "decide" ───────────────
  evaluate(now = Date.now()) {
    const out = { healthy: true, shouldRestart: false, reason: null, idleMs: 0, sinceWorkMs: 0 };
    if (this.state === STATES.STOPPED) return Object.assign(out, { healthy: false, reason: "stopped" });
    if (this.state === STATES.FAILED) {
      return Object.assign(out, { healthy: false, shouldRestart: true, reason: "failed" });
    }
    if (this.state === STATES.STARTING) {
      const startingMs = now - (this.startedAt || now);
      if (startingMs > this.limits.startTimeoutMs) {
        return Object.assign(out, { healthy: false, shouldRestart: true, reason: "start_timeout" });
      }
      return Object.assign(out, { healthy: true, reason: "starting", startingMs });
    }
    if (this.state === STATES.STOPPING) {
      const stoppingMs = now - (this.history[this.history.length - 1]?.at || now);
      if (stoppingMs > this.limits.stopTimeoutMs) {
        return Object.assign(out, { healthy: false, shouldRestart: true, reason: "stop_timeout" });
      }
      return out;
    }
    // READY / BUSY
    // [HOST-SHARE] The own baseline keeps its ORIGINAL semantics
    // (lastWorkAt, falling back to readyAt). The injected probe may only
    // WIDEN it — a fresher external activity pushes the idle clock back —
    // never narrow it and never synthesize freshness: a just-started shared
    // server with zero work and zero activity still idles out on schedule.
    let idleBaseline = this.lastWorkAt || this.readyAt || now;
    if (this._activityProbe) {
      let sharedActivityAt = 0;
      try {
        sharedActivityAt = Number(this._activityProbe()) || 0;
      } catch (e) {
        // probe contract: never throw, never kill — but never SILENT either:
        // a broken probe must leave a one-line trail (same guarded-warn shape
        // as the spawn-failed handler above).
        sharedActivityAt = 0;
        if (this._log && typeof this._log.warn === "function") {
          this._log.warn(
            `[ChildLifecycle:${this.name}] activityProbe threw (ignored, veto-only): ${(e && e.message) || e}`,
          );
        }
      }
      if (sharedActivityAt > idleBaseline) idleBaseline = sharedActivityAt;
    }
    const sinceWorkMs = now - idleBaseline;
    const idleMs = sinceWorkMs;
    if (this.refcount === 0 && idleMs > this.limits.idleShutdownMs) {
      return Object.assign(out, { healthy: true, shouldShutdown: true, reason: "idle_shutdown", idleMs });
    }
    if (
      this.refcount === 0 &&
      sinceWorkMs > this.limits.unhealthyAfterMs &&
      this.lastErrorAt &&
      this.lastErrorAt > (this.lastWorkAt || 0)
    ) {
      return Object.assign(out, { healthy: false, shouldRestart: true, reason: "unhealthy", sinceWorkMs });
    }
    return Object.assign(out, { healthy: true, sinceWorkMs });
  }

  snapshot() {
    return {
      name: this.name,
      state: this.state,
      generation: this.generation,
      refcount: this.refcount,
      stopDeferred: this.stopDeferred,
      stopReason: this.stopReason,
      failReason: this.failReason,
      lastError: this.lastError,
      ...this.evaluate(),
    };
  }
}

module.exports = { ChildLifecycle, STATES, TRANSITIONS, DEFAULTS };
