// embedder-lifecycle-shadow.js — Mission C phase 2: bind ChildLifecycle to the
// REAL embedder child in SHADOW mode (observe + compare, change nothing).
//
// WHY SHADOW FIRST
// local-embedder.js carries 27 `fix` commits in 60 days because the child had no
// single owner. child-lifecycle.js (79246ee3e) is the owner — but it is still a
// pure module: flipping authority in one step would swap 7 intertwined guards
// (exit classifier, cold-start gate, single-flight init, generation scope,
// in-flight refcount, idle spin-down, poison quarantine) in a file that cannot
// be exercised without loading a 1.2GB ONNX model.
//
// Same discipline as run-lifecycle.js phase 1: the lifecycle runs alongside the
// real state. Every place the real code would have gone wrong is COUNTED here,
// so the flip in phase 3 is backed by production evidence instead of optimism.
//
// RULES (identical to the _embedTrail discipline in local-embedder.js)
//   · never throws — a broken observer must never break what it observes
//   · never touches a real process (spawn/kill are inert in shadow mode)
//   · never mutates embedder state — pure observation
//   · bounded output: divergence keeps at most MAX_EVENTS entries

const { ChildLifecycle } = require("../runtime/child-lifecycle");

/** real `_state` string → lifecycle state family */
const REAL_TO_SHADOW = Object.freeze({
  stopped: "stopped",
  loading: "starting",
  healthy: "ready", // or busy — both are "ready family"
  degraded: "failed",
  crashed: "failed",
});

const MAX_EVENTS = 40;

const DIVERGENCE = Object.freeze({
  DUPLICATE_SPAWN: "duplicate_spawn", // cold-load race (cc669d677)
  UNOWNED_KILL: "unowned_kill", // probe/batch kill while work in flight (2026-11-03)
  UNEXPECTED_EXIT: "unexpected_exit", // normal spin-down classified as crash (e9364abf3)
  STALE_EVENT: "stale_event", // event from a dead generation (e005ff41d)
  REAL_STATE_MISMATCH: "real_state_mismatch", // observed real state has no legal shadow transition
});

class EmbedderLifecycleShadow {
  constructor(opts = {}) {
    this._log = opts.logger || null;
    this.events = []; // bounded divergence log
    this.counts = {
      spawns: 0,
      duplicateSpawns: 0,
      kills: 0,
      unownedKills: 0,
      exits: 0,
      unexpectedExits: 0,
      staleEvents: 0,
      stateMismatches: 0,
    };
    this.seenGeneration = 0;
    this._lifecycle = new ChildLifecycle({
      name: "embedder-shadow",
      // Inert adapters: shadow mode never spawns or kills anything.
      spawn: () => Promise.resolve({ shadow: true }),
      kill: () => Promise.resolve(),
      logger: opts.logger || null,
      limits: {
        // Mirror the embedder's real constants so verdicts are comparable.
        idleShutdownMs: Number(process.env.YOY_EMBEDDER_IDLE_MS || 5 * 60 * 1000),
        unhealthyAfterMs: 180 * 1000,
      },
    });
  }

  get state() {
    return this._lifecycle.state;
  }

  _note(kind, detail) {
    this.events.push({ at: Date.now(), kind, ...detail });
    if (this.events.length > MAX_EVENTS) this.events.shift();
    if (this._log && typeof this._log.debug === "function") {
      this._log.debug(`[EmbedderLifecycleShadow] ${kind} ${JSON.stringify(detail)}`);
    }
  }

  /**
   * One owner for fire-and-forget lifecycle settling.
   *
   * Before this, three call sites each carried its own copy of
   *   Promise.resolve(this._lifecycle.<start|stop>(...)).catch(() => {});
   * i.e. three independent silent swallows: a rejected start/stop left no trail at
   * all, so "the child never came up" and "the child came up" looked identical in
   * the divergence log that phase-3 authority flip is supposed to rest on.
   *
   * Shadow mode is pure observation, so a rejected settle is not fatal — but it must
   * not be invisible. Bounded 200-char trail on the existing logger channel
   * (silent when no logger is injected), never throws, never retries.
   */
  _settle(site, p) {
    Promise.resolve(p).catch((e) => {
      const _msg = String((e && e.message) || e).slice(0, 200);
      if (this._log && typeof this._log.debug === "function") {
        this._log.debug(`[EmbedderLifecycleShadow] settle ${site} rejected: ${_msg}`);
      }
    });
  }

  /** A real child was forked. gen is the embedder's own _childGeneration. */
  noteSpawn(gen) {
    try {
      this.counts.spawns += 1;
      const alive = this._lifecycle.isAlive();
      if (alive) {
        // The real code would _killChildHard() a healthy child here — this is
        // exactly the 27ms SIGTERM flap. Count it; never act on it.
        this.counts.duplicateSpawns += 1;
        this._note(DIVERGENCE.DUPLICATE_SPAWN, { gen, state: this._lifecycle.state });
      }
      if (typeof gen === "number") this.seenGeneration = Math.max(this.seenGeneration, gen);
      // start() is single-flight: when already alive it returns the same handle.
      this._settle("spawn", this._lifecycle.start(`spawn:${gen}`));
      void alive;
      return true;
    } catch (_) {
      return false;
    }
  }

  /** The child reported ready / init-ok. */
  noteReady(gen) {
    try {
      if (typeof gen === "number" && gen < this.seenGeneration) {
        this.counts.staleEvents += 1;
        this._note(DIVERGENCE.STALE_EVENT, { gen, at: "ready", current: this.seenGeneration });
        return false;
      }
      this._lifecycle.lastWorkAt = Date.now();
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Work started (a request was sent to the child). */
  noteWorkStart(why) {
    try {
      if (!this._lifecycle.isReady()) return null;
      return this._lifecycle.acquire(why || "embed");
    } catch (_) {
      return null;
    }
  }

  /** A kill was issued against the real child. */
  noteKill(gen, why) {
    try {
      this.counts.kills += 1;
      if (typeof gen === "number" && gen < this.seenGeneration) {
        this.counts.staleEvents += 1;
        this._note(DIVERGENCE.STALE_EVENT, { gen, at: "kill", current: this.seenGeneration });
      }
      if (!this._lifecycle.canStop()) {
        // 2026-11-03: a probe SIGKILLed its own in-flight batch. In the real
        // code this is silent; here it is a counted defect.
        this.counts.unownedKills += 1;
        this._note(DIVERGENCE.UNOWNED_KILL, { gen, why: why || null, refcount: this._lifecycle.refcount });
      }
      this._settle("kill", this._lifecycle.stop(why || "kill"));
      return true;
    } catch (_) {
      return false;
    }
  }

  /** The real child emitted `exit`. */
  noteExit(gen, info = {}) {
    try {
      this.counts.exits += 1;
      if (typeof gen === "number" && gen < this.seenGeneration) {
        this.counts.staleEvents += 1;
        this._note(DIVERGENCE.STALE_EVENT, { gen, at: "exit", current: this.seenGeneration });
        return true;
      }
      const st = this._lifecycle.state;
      if (st === "ready" || st === "busy" || st === "starting") {
        // Exit outside `stopping` is a FAULT by contract (the flap loop: a
        // normal spin-down exit was classified as a crash).
        this.counts.unexpectedExits += 1;
        this._note(DIVERGENCE.UNEXPECTED_EXIT, {
          gen,
          state: st,
          code: info.code === undefined ? null : info.code,
          signal: info.signal === undefined ? null : info.signal,
        });
      }
      this._settle("exit", this._lifecycle.stop("exit"));
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Compare the shadow's state family with the embedder's real `_state` string.
   * Purely informational — returns what disagrees, never corrects it.
   */
  observeRealState(realState) {
    try {
      const expected = REAL_TO_SHADOW[realState] || "unknown";
      const actual = this._lifecycle.state;
      let agree;
      if (expected === "ready") agree = actual === "ready" || actual === "busy";
      else if (expected === "failed") agree = actual === "failed" || actual === "stopped";
      else agree = expected === actual;
      if (!agree) {
        this.counts.stateMismatches += 1;
        this._note(DIVERGENCE.REAL_STATE_MISMATCH, { realState, expected, actual });
      }
      return { agree, realState, expected, actual };
    } catch (_) {
      return { agree: null, realState, expected: "unknown", actual: "unknown" };
    }
  }

  /** Self-describing view for getStats()/logs. */
  snapshot() {
    try {
      return {
        mode: "shadow",
        state: this._lifecycle.state,
        generation: this._lifecycle.generation,
        refcount: this._lifecycle.refcount,
        counts: { ...this.counts },
        recent: this.events.slice(-8),
      };
    } catch (_) {
      return { mode: "shadow", state: "unknown" };
    }
  }

  /** True when the shadow saw NO defect that phase 3 would have prevented. */
  isClean() {
    return (
      this.counts.duplicateSpawns === 0 &&
      this.counts.unownedKills === 0 &&
      this.counts.unexpectedExits === 0 &&
      this.counts.stateMismatches === 0
    );
  }
}

module.exports = { EmbedderLifecycleShadow, REAL_TO_SHADOW, DIVERGENCE };
