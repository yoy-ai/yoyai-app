/* global _notifyHealthCallbacks, _ensureRunning, _touchActivity, initialize, getState, getStats, getDims, isReady, isHealthy, shutdown -- AME u310: declared in local-embedder-parts.js and bound into THIS module scope by the indirect-eval loader below. ESLint cannot see dynamic cross-file scope. */
/**
 * YOY Local Embedder — BGE-M3 (Bulletproof Local Embeddings)
 * ─────────────────────────────────────────────────────────────────────────────
 * 100% local, 100% free, zero API keys required.
 *
 * Model: Xenova/bge-m3 (ONNX format, 1024D, multilingual XLM-RoBERTa)
 *
 * ARCHITECTURE (Aug 2026 crash-isolation redesign):
 *   The BGE-M3 ONNX inference runs in a SEPARATE CHILD PROCESS
 *   (local-embedder-child.js). This is the fix for the SIGTRAP crashes:
 *
 *   Crash evidence (Aug 9-10 2026, verified from macOS crash reports):
 *     EXC_BREAKPOINT (SIGTRAP) on main thread
 *     onnxruntime::BFCArena::Extend → Tensor::Tensor → MatMul<float>::Compute
 *     → InferenceSession::Run (BGE-M3 embedding inference)
 *
 *   Why: A native SIGTRAP in the main process CANNOT be caught by JS
 *   try/catch. It kills the entire Electron app instantly. By running
 *   ONNX in a child process, a SIGTRAP kills ONLY the child. The parent
 *   detects the exit and auto-restarts the child. YOY never dies.
 *
 *   Additional mitigations in the child:
 *     - BATCH_SIZE reduced 32 → 8 (smaller arena allocations)
 *     - TEXT_LIMIT reduced 32000 → 12000 (smaller MatMul tensors)
 *     - Serial embedding (no concurrent inference)
 *
 * Usage (unchanged API):
 *   const localEmbedder = require('./local-embedder');
 *   await localEmbedder.initialize(cacheDir);
 *   const vector = await localEmbedder.embed('some text');
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { fork } = require("child_process");
// Mission C: ONE owner for the child process (states, generations, refcount).
const { ChildLifecycle, STATES } = require("../runtime/child-lifecycle");
// [2026-11-07 embed-memo] query-side LRU memo. Embeddings are a pure function of
// the text, so a repeated query must not pay a second BGE-M3 IPC round-trip.
// Kill switch: YOY_DISABLE_EMBED_MEMO=1.
const embedMemo = require("./embed-memo");
// [P0 2026-11-06] Bulletproof embedder (Boss directive): machine-wide singleton
// lobby + RAM gate. Fixes: 4GB orphan BGE-M3 children after parent kill;
// dual-model parallel (source backfill vs deploy app). Parts file uses this via
// eval scope leak. Cross-platform (os.freemem/process.kill(0)) — Mac + Windows.
const embedderHygiene = require("./embedder-hygiene");

// ── Mission C phase 2: embedder child lifecycle (SHADOW) ─────────────────────
// child-lifecycle.js owns helper processes; this binds it to the REAL embedder
// child in observe-only mode. Zero behaviour change: it counts the defects the
// 27 historical patches were compensating for (duplicate spawn, kill while work
// is in flight, exit classified as crash, stale-generation events) so phase 3
// can flip authority on evidence instead of optimism.
const { EmbedderLifecycleShadow } = require("./embedder-lifecycle-shadow");
const _embedderShadow = new EmbedderLifecycleShadow();
/** Never let the observer break the observed. @private */
function _shadow(fn) {
  try {
    return fn();
  } catch (e) {
    _trailWarn(_embedTrail("shadow/observer", e));
    return null;
  }
}

// ── Constants ────────────────────────────────────────────────────────────────

const MODEL_ID = "Xenova/bge-m3";
const BATCH_SIZE = 8; // Must match child
const MAX_RETRIES = 3;
const HEALTH_CHECK_MS = 60 * 1000;
// [T2-T 5.5b 2026-11-15] Background warm budget, comfortably above the real
// load. Fleet evidence: the budget USED to be 120s while the measured load is
// ~112s (Charles timeline 01:40:24 spawn -> 01:42:16 ready) — an 8s race margin
// the load regularly loses, killing the warm attempt at the timeout so every
// post-idle search paid the full cold path again. 300s gives ~2.7x headroom;
// interactive callers never wait this out (COLD_WAIT_MS caps them at 2s).
const CHILD_START_TIMEOUT_MS =
  Number(process.env.YOY_EMBED_CHILD_START_TIMEOUT_MS) > 0
    ? Number(process.env.YOY_EMBED_CHILD_START_TIMEOUT_MS)
    : 300 * 1000;
// [P0 2026-10-28] Interactive embed timeout. A wedged child used to burn the
// full 60 s per call, and the stuck-child watchdog needed 3 consecutive
// timeouts before killing it -> a single stalled caller could block a chat turn
// for ~100-180 s. Fleet measurement (Brian, 21:27): send -> reply 108 s with a
// 1.4 s model call; between the two memory_search lines there were 99 s of
// nothing. A healthy bge-m3 embed is 50-200 ms, so 15 s is already 75x slack.
// Fail fast, then let the watchdog kill + respawn; the turn continues without
// semantic recall instead of hanging. Override with YOY_EMBED_TIMEOUT_MS.
const EMBED_TIMEOUT_MS =
  Number(process.env.YOY_EMBED_TIMEOUT_MS) > 0 ? Number(process.env.YOY_EMBED_TIMEOUT_MS) : 15 * 1000;
// [T2-T 5.5a 2026-11-15] Interactive COLD-WAIT budget, separate from the warm
// IPC timeout above. Frozen fleet measurement (Charles 2026-11-15): a warm
// wake is 38-66ms, so 2s is ~30x slack for the interactive semantic lane,
// while a cold load (~112s measured on this fleet) is never waited out
// interactively — the background flight keeps warming and later searches ride
// the warm child. The warm IPC leg keeps EMBED_TIMEOUT_MS (stuck-child guard).
const COLD_WAIT_MS =
  Number(process.env.YOY_EMBED_COLD_WAIT_MS) > 0 ? Number(process.env.YOY_EMBED_COLD_WAIT_MS) : 2 * 1000;
// [P1-7 2026-10-25] Log-storm guard. Live evidence (Eric, Mini2): 16,160
// "Embedder child not running" ERROR lines; worst burst = 1,000 lines in 4ms
// (2026-10-24 20:43:18.338→.342) — a backfill loop with no delay on failure
// saturated the event loop and caused a false fleet DOWN (07:40). One line per
// minute, carrying the suppressed count. [Mission C] The give-up latch that rode
// on this counter is gone: "no child right now" is a lifecycle STATE
// (STOPPED/STARTING/FAILED), not a failure count that trips a flag.
const NOT_RUNNING_LOG_INTERVAL_MS = 60 * 1000;
// ── Idle spin-down (memory cap) ─────────────────────────────────────────────
// After this many ms with ZERO embedding activity, the child ONNX process is
// killed to free its ~1.3GB RSS. It is lazily restarted on the next embed call.
// Default 15 min: cold-load takes ~2min on CPU, so a too-short idle window
// would cause a slow first search after idle. Tune via YOY_EMBEDDER_IDLE_MS.
// [2026-11-04] 15 min → 5 min. The child holds ~1.3GB while idle; on a 16GB Mac
// running two agents that is the difference between swap and no swap. Restarting
// is cheap (lazy, on demand, ~1.3s) — sitting idle is not. Override per machine
// with YOY_EMBEDDER_IDLE_MS when RAM is plentiful.
const IDLE_SPIN_DOWN_MS = Number(process.env.YOY_EMBEDDER_IDLE_MS || 5 * 60 * 1000);
const _IDLE_ENABLED = !(process.env.YOY_EMBEDDER_DISABLE_IDLE === "1");

// ── Mission C: the single process owner ─────────────────────────────────────
// Spawn / stop / probe / exit verdicts all go through this object. `_child` below
// is only a mirror of lifecycle.handle for IPC convenience — never a decision input.
const _lifecycle = new ChildLifecycle({
  name: "embedder",
  // spawn = fork + init handshake. This is deliberate: READY must mean "the
  // model is loaded and answering", otherwise the cold-load lie comes straight
  // back and every downstream guard has to re-learn it.
  spawn: async () => {
    const child = await _spawnChildProcess();
    await _sendToChild("init", { cacheDir: _cacheDir }, CHILD_START_TIMEOUT_MS);
    // [2026-12-10] The idle clock starts with every child. _touchActivity() is the ONLY thing that arms the
    // idle spin-down and only embed()/embedBatch()/embedQueries() called it, so a child started here and then
    // never used through one of them had no timer at all and lived until the next restart. Every start site
    // (boot, demand, restart, health) passes through this choke point; a real embed re-arms it as before.
    _touchActivity();
    return child;
  },
  kill: (child) => _killChildHard(child),
  logger: console,
  limits: { idleShutdownMs: IDLE_SPIN_DOWN_MS, startTimeoutMs: CHILD_START_TIMEOUT_MS },
});

/** Public `_state` is now a PROJECTION of the lifecycle, not an input to it. */
function _syncState() {
  const s = _lifecycle.state;
  _state =
    s === STATES.READY || s === STATES.BUSY
      ? "healthy"
      : s === STATES.STARTING
        ? "loading"
        : s === STATES.STOPPING
          ? "stopping"
          : s === STATES.STOPPED
            ? "stopped"
            : "crashed";
  return _state;
}

// ── State ────────────────────────────────────────────────────────────────────

let _child = null; // Child process handle
let _childGeneration = 0; // mirror of ChildLifecycle.generation for diagnostics only
let _state = "stopped"; // stopped -> loading -> healthy -> degraded -> crashed
let _consecutiveFailures = 0;
let _notRunningCount = 0; // [P1-7] not-running calls suppressed since the last log line
let _notRunningLastLog = 0; // [P1-7] ts of the last not-running log line (storm guard)
let _coldWaitTimeouts = 0; // [T2-T 2026-11-15] interactive embeds that hit the cold-wait cap
let _coldWaitLastLog = 0; // [T2-T] storm guard: one cold-wait line per minute
let _embedCount = 0;
let _totalTimeMs = 0;
let _lastError = null;
let _healthCheckInterval = null;
/* [2026-11-19 P0] The health-callback list was lost in the AME u310 split: local-embedder-parts.js calls
   `_notifyHealthCallbacks()`, whose body does `_healthCallbacks.forEach(...)`, but NOTHING declared
   `_healthCallbacks` — not here, not in the parts file, not anywhere in src/. So every call threw
   `ReferenceError: _healthCallbacks is not defined`. At startup that path is wrapped, but on the child-exit
   handler it is not: when the ONNX child is SIGTERM'd the ReferenceError escapes as an uncaught exception and
   the whole agent dies.

   Measured on mini1 (Hugo): after a planned restart the embedder child exited, the app crashed, and
   auto-restart is blocked by policy, so the agent stayed dead until someone noticed. Any embedder child exit —
   idle spin-down, restart, OOM — would do the same to every Mac instance.

   `var` (not let/const) is deliberate: the parts file is executed with eval inside this module scope, and a
   `var` declaration is visible there regardless of where the eval call sits relative to this line. */
var _healthCallbacks = [];
let _cacheDir = null;
let _initialized = false;
let _lobbyHeld = false; // machine-wide singleton lobby ownership
// [Mission C] Deleted here: the crash counter, the give-up latch, the cold-load
// parking queue, the spawn rate-limiter window, the restart timer and the
// _initPromise single-flight. ChildLifecycle owns start/stop/exit, so none of
// these has anything left to decide.

// Orphan guard (AME 2026-10-19): parent process exit must never leave the
// ONNX child running. Hook every exit path we CAN trap; the child also
// self-terminates on IPC disconnect for the paths we cannot (SIGKILL).
let _exitGuardInstalled = false;

// ── Bounded degraded trail (AME W1109, 2026-11-09) ───────────────────────────
// Every catch below is a best-effort guard: the happy path must never change,
// but a permanently-broken guard used to look exactly like a healthy one.
// Rules: (a) dedupe per (site, code) and cap total emissions; (b) NEVER read
// err.message — embedder payloads can carry user text; (c) the trail itself can
// never throw, so logging cannot break the guard it is observing.
const _EMBED_TRAIL_CAP = 6;
const _embedTrailSeen = new Set();
let _embedTrailEmitted = 0;
function _embedTrailCode(err) {
  const raw = (err && (err.code || err.name)) || (err && err.constructor && err.constructor.name) || "unknown";
  return String(raw).slice(0, 40);
}
function _embedTrail(site, err) {
  try {
    const code = _embedTrailCode(err);
    const key = `${site}|${code}`;
    if (_embedTrailSeen.has(key)) return null;
    if (_embedTrailEmitted >= _EMBED_TRAIL_CAP) {
      _embedTrailSeen.add(key); // remember so we never re-emit this key
      return null;
    }
    _embedTrailSeen.add(key);
    _embedTrailEmitted++;
    return `[LocalEmbedder] degraded ${site} (${code})`;
  } catch (_) {
    return null;
  }
}

/** Single owner for the bounded-trail idiom (W1109): warn only when the trail emits. @private */
function _trailWarn(line) {
  if (line) console.warn(line);
}
function _installExitGuard() {
  if (_exitGuardInstalled) return;
  _exitGuardInstalled = true;
  const reap = () => {
    try {
      if (_child && !_child.killed) _child.kill("SIGKILL");
    } catch (e) {
      _trailWarn(_embedTrail("exit-guard/reap-kill", e));
    }
  };
  process.once("exit", reap);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(sig, () => {
      reap();
      process.exit(sig === "SIGINT" ? 130 : 143);
    });
  }
}
let _lastActivityMs = 0; // last real embed()/embedBatch() timestamp
let _idleTimer = null; // pending idle spin-down timer

// ── Pending request tracking ─────────────────────────────────────────────────

let _reqId = 0;
const _pending = new Map(); // id -> { resolve, reject, timer, type }

// 🔒 STUCK-CHILD WATCHDOG (2026-09-12): A wedged ONNX child (observed: 100% CPU
// for 46h straight after ingesting a malformed batch) never responds, never
// crashes, never exits — so the crash-restart path never fires. Every caller
// just times out (60s) while the child keeps burning CPU forever. Fix: track
// consecutive timeouts; 2 in a row = child is unresponsive → kill it and let
// the existing exit handler restart it cleanly. [P0 2026-10-28] Threshold was 3:
// with a 60 s call timeout that meant 180 s of dead air before the kill. Now
// that an embed call fails at 15 s, 2 strikes gets a wedged child recycled in
// ~30 s worst case instead of three minutes.
const _STUCK_CHILD_THRESHOLD = 2;
let _consecutiveTimeouts = 0;
let _watchdogKillCount = 0;

/**
 * Send a request to the child and await response.
 * @private
 */
// [FIX 2026-10-28] Throttled child-unavailability logging.
// A single corrupt ONNX model produced 139 identical "Embedder child not running"
// ERROR lines in one day, drowning real signals and bloating main.log. Log at most
// once per 5 minutes and report how many calls were folded into that window.
let _lastUnavailableLogAt = 0;
let _unavailableSuppressed = 0;
function _logChildUnavailable() {
  const now = Date.now();
  if (now - _lastUnavailableLogAt < 5 * 60 * 1000) {
    _unavailableSuppressed++;
    return;
  }
  const tail = _unavailableSuppressed ? ` (+${_unavailableSuppressed} further calls suppressed)` : "";
  console.warn(`[LocalEmbedder] child unavailable${tail}`);
  _lastUnavailableLogAt = now;
  _unavailableSuppressed = 0;
}
function _sendToChild(type, payload = {}, timeoutMs = 60000, opts = {}) {
  return new Promise((resolve, reject) => {
    if (!_child || !_child.connected) {
      _logChildUnavailable();
      const _unavailableErr = new Error("Embedder child not running");
      _unavailableErr.code = "EMBEDDER_NOT_RUNNING";
      return reject(_unavailableErr);
    }
    const id = ++_reqId;
    // [T2-X 2026-11-15] capture the child this request is bound to. Fleet
    // evidence (Charles 2026-11-15, frozen timeline): a request waited the
    // FULL 120s timeout against a doomed child while a healthy replacement
    // (pid 6031) had already answered "ready" — the request was never told.
    // On timeout, if the owner has a DIFFERENT live+ready child, re-bind and
    // resend once instead of burning the caller's budget on a dead binding.
    const boundChild = _child;
    let rebound = false;
    const timer = setTimeout(() => {
      _pending.delete(id);
      // [T2-X] bounded single re-bind: the replacement child is READY and is
      // NOT the one we were bound to -> resend once against the current child.
      // Init/probe (opts.rebind !== true) never take this path: the spawn
      // flight owns init, and re-sending it would double-load the model.
      if (opts.rebind && !rebound && _lifecycle.isReady() && _child && _child !== boundChild && _child.connected) {
        rebound = true;
        console.warn(
          `[LocalEmbedder] [T2-X] request ${type} timed out on bound child (pid ${boundChild.pid}) — rebinding once to current child (pid ${_child.pid})`,
        );
        const rid = ++_reqId;
        const rtimer = setTimeout(() => {
          _pending.delete(rid);
          reject(new Error(`Embedder request timed out after rebind (${type})`));
        }, timeoutMs);
        _pending.set(rid, { resolve, reject, timer: rtimer, type });
        try {
          _child.send({ id: rid, type, ...payload });
        } catch (e) {
          clearTimeout(rtimer);
          _pending.delete(rid);
          reject(e);
        }
        return;
      }
      if (!_lifecycle.isReady()) {
        // The child has not finished starting. A demand timeout carries no
        // health verdict until the owner says READY — so never watchdog-kill
        // (this replaces the _state==="loading" || !_childReady cold-start gate
        // with a single state query on the owner).
        reject(new Error(`Embedder request timed out before child was ready (${type})`));
        return;
      }
      _consecutiveTimeouts++;
      if (_consecutiveTimeouts >= _STUCK_CHILD_THRESHOLD && _child) {
        _watchdogKillCount++;
        console.error(
          `[LocalEmbedder] 🔴 Watchdog: child unresponsive (${_consecutiveTimeouts} consecutive timeouts, pid ${_child.pid}) — killing stuck child (kill #${_watchdogKillCount})`,
        );
        _shadow(() => _embedderShadow.noteKill(_childGeneration, "watchdog_unresponsive")); // Mission C shadow
        try {
          _child.kill("SIGKILL");
        } catch (e) {
          // exit handler will restart; surface why the kill itself failed
          _trailWarn(_embedTrail("watchdog/kill-stuck-child", e));
        }
        _consecutiveTimeouts = 0; // reset; restart may succeed
      }
      reject(new Error(`Embedder request timed out (${type})`));
    }, timeoutMs);

    _pending.set(id, { resolve, reject, timer, type });
    try {
      _child.send({ id, type, ...payload });
      // Child answered something since this request was queued — it is alive.
      // (Reset only on successful responses, in _onChildMessage, not here.)
    } catch (e) {
      clearTimeout(timer);
      _pending.delete(id);
      reject(e);
    }
  });
}

/**
 * Handle a message from the child.
 * @private
 */
function _onChildMessage(msg) {
  if (!msg || typeof msg !== "object") return;

  // "ready" handshake
  // [P3-89] The child actually sends { id: "ready", ok: true, data: { pid } } —
  // the old condition (msg.type === "ready" && !msg.id) could never match it,
  // so the ready signal was silently dropped and the parent never learned the
  // child finished loading. Accept BOTH shapes.
  if ((msg.type === "ready" && !msg.id) || (msg.id === "ready" && msg.ok)) {
    _shadow(() => _embedderShadow.noteReady(_childGeneration)); // Mission C shadow
    console.log(`[LocalEmbedder] Child ready (pid ${msg.data?.pid})`);
    _resetFailureCounters();
    _consecutiveTimeouts = 0;
    return;
  }
  if (msg.type === "uncaught") {
    console.error("[LocalEmbedder] Child uncaught error:", msg.error);
    return;
  }

  // Response to a pending request
  if (msg.id && _pending.has(msg.id)) {
    const { resolve, reject, timer, type } = _pending.get(msg.id);
    _pending.delete(msg.id);
    clearTimeout(timer);
    if (msg.ok) {
      _consecutiveTimeouts = 0; // watchdog: child proved it is alive
      resolve(msg.data);
    } else {
      reject(new Error(msg.error || `Child request failed (${type})`));
    }
  }
}

/**
 * Hard-kill a child: SIGTERM first, escalate to SIGKILL after grace.
 * Why: a child loading the 1.2GB native ONNX model has a blocked JS event
 * loop, so a plain SIGTERM is never handled -> orphan child leaks RAM
 * (evidence 2026-10-08: 21MB + 1.2GB embedder children co-existed).
 * @private
 */
function _killChildHard(child) {
  if (!child) return;
  try {
    child.kill("SIGTERM");
  } catch (e) {
    // Self-contained on purpose: this function is extracted and eval'd in
    // isolation by embedder-orphan-hard-kill.test.js, so no module helpers here.
    const _c = String((e && (e.code || e.name)) || "unknown").slice(0, 40);
    console.warn(`[LocalEmbedder] degraded killChildHard/term (${_c})`);
  }
  const killer = setTimeout(() => {
    try {
      // 2026-10-22: `child.killed` means "a signal was SENT", not "process is
      // dead" — it is true the instant SIGTERM is issued, so the old
      // `!child.killed` check made SIGKILL escalation unreachable. Children
      // stuck in native ONNX init ignore SIGTERM and lingered forever (the
      // 50MB stragglers). Correct liveness check: exitCode AND signalCode null.
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        console.warn("[LocalEmbedder] 🔫 SIGKILL escalation — old child ignored SIGTERM");
      }
    } catch (e) {
      const _c = String((e && (e.code || e.name)) || "unknown").slice(0, 40);
      console.warn(`[LocalEmbedder] degraded killChildHard/sigkill-escalation (${_c})`);
    }
  }, 3000);
  if (killer.unref) killer.unref();
}

/**
 * Spawn the child process.
 * @private
 */
async function _spawnChildProcess() {
  // Single-flight and "kill the old one first" now belong to ChildLifecycle:
  // start() is a no-op while alive, and stop() hard-kills before the next start.
  const childPath = path.join(__dirname, "local-embedder-child.js");

  // ── Windows DLL fix (2026-09-25): fork() children cannot find onnxruntime.dll
  // unless its bin dir is on PATH (macOS uses @rpath so is unaffected).
  // Crash evidence: child exit 3221225786 (0xC0000135 DLL_NOT_FOUND).
  if (process.platform === "win32") {
    try {
      const ortBin = path.join(
        __dirname,
        "..",
        "..",
        "node_modules",
        "onnxruntime-node",
        "bin",
        "napi-v6",
        "win32",
        "x64",
      );
      if (fs.existsSync(ortBin) && !process.env.PATH.includes(ortBin)) {
        process.env.PATH = ortBin + ";" + process.env.PATH; // fork() inherits env
      }
    } catch (e) {
      _trailWarn(_embedTrail("spawn/win32-ort-path", e));
    }
  }
  if (!fs.existsSync(childPath)) {
    console.error("[LocalEmbedder] ❌ Child file missing:", childPath);
    throw new Error("Embedder child file missing");
  }

  console.log("[LocalEmbedder] 🔄 Spawning child process (ONNX isolation)...");
  _syncState();

  try {
    // L2 heap-cap isolation (2026-09-27): the parent main process may run with
    // NODE_OPTIONS=--max-old-space-size (HQ multi-agent RAM control). The embedder
    // loads BGE-M3 into NATIVE heap (onnxruntime, outside V8), but an inherited
    // V8 cap could still bite its JS-side buffers. Strip NODE_OPTIONS so the
    // embedder always runs uncapped — zero perf impact, zero inheritance risk.
    const _childEnv = { ...process.env };
    delete _childEnv.NODE_OPTIONS;
    // 2026-10-22: offline-first — the storm's fuel was children trying to
    // FETCH the BGE-M3 model (network flake) before dying. Cached model must
    // load without any hub round-trip; if not cached, fail fast (breaker
    // bounds the damage anyway).
    _childEnv.HF_HUB_OFFLINE = "1";
    _childEnv.TRANSFORMERS_OFFLINE = "1";
    const child = fork(childPath, [], {
      execArgv: [],
      silent: false,
      env: _childEnv,
    });
    const childGeneration = _lifecycle.generation;
    _childGeneration = childGeneration;
    _shadow(() => _embedderShadow.noteSpawn(childGeneration)); // Mission C shadow

    child.on("message", _onChildMessage);

    child.on("exit", (code, signal) => {
      _shadow(() => _embedderShadow.noteExit(childGeneration, { code, signal })); // Mission C shadow
      // Mission C: ONE verdict. "expected during stopping / fault otherwise" used
      // to be a string compare on _state here (the exit classifier) — now it is
      // the lifecycle's generation-scoped decision, and stale exits are ignored.
      const verdict = _lifecycle.onExit(childGeneration, { code, signal });
      if (verdict.ignored) return;
      console.warn(`[LocalEmbedder] ⚠️ Child exited: code=${code} signal=${signal} expected=${verdict.expected}`);
      _child = null;
      _syncState();

      // Reject everything in flight exactly once — whoever caused the exit.
      for (const [, p] of _pending) {
        clearTimeout(p.timer);
        p.reject(new Error(verdict.expected ? "Embedder child stopped" : "Embedder child crashed"));
      }
      _pending.clear();

      // No crash counter, no cooldown timer, no second spawner: the demand path
      // and the health path both just call start(), which is single-flight.
      _notifyHealthCallbacks();
    });

    child.on("error", (err) => {
      console.error("[LocalEmbedder] Child spawn error:", err.message);
      _lastError = err;
    });

    _child = child; // mirror only — lifecycle.handle is the owner
    _installExitGuard();
    return child;
  } catch (e) {
    console.error("[LocalEmbedder] ❌ Failed to spawn child:", e.message);
    _lastError = e;
    _syncState();
    _notifyHealthCallbacks();
    throw e; // ChildLifecycle turns a thrown spawn into state=failed
  }
}

// [AME u310] lifecycle family moved to local-embedder-parts.js (byte-verbatim)
// Executed via indirect eval inside this module scope so declarations bind here:
// eslint-disable-next-line security/detect-eval-with-expression -- reads a trusted first-party file shipped in this repo, not user input
eval(fs.readFileSync(require("path").join(__dirname, "local-embedder-parts.js"), "utf8"));

// ── Embedding (Core — proxied to child) ─────────────────────────────────────

/**
 * [T2-T 2026-11-15] Bound the cold-wait for INTERACTIVE lanes only.
 * `_ensureRunning()` can legally take minutes: the lobby gate polls for up to
 * 2 min (a live sibling app can hold the singleton) and a cold child load pays
 * CHILD_START_TIMEOUT_MS (120s) — fleet evidence: [MEM:SLOW] semantic=121.7s
 * (embedder-hygiene 2026-10-28), a 108s chat turn with a 1.4s model call.
 * That is correct for background lanes (embedBatch backfill waits for warm),
 * but an interactive search embed must fail fast per the P0 2026-10-28
 * doctrine — which previously only bounded the warm IPC leg
 * (_sendToChild EMBED_TIMEOUT_MS=15s), never this cold wait. On timeout the
 * caller gets `false` -> null -> grep/keyword lanes answer the turn; the
 * spawn flight itself is NEVER aborted (a later embed rides the same
 * single-flight start and finds a warm child — P3-89 G2 intent preserved).
 * @private
 */
async function _ensureRunningBounded() {
  let timedOut = false;
  const budget = new Promise((resolve) => {
    const t = setTimeout(() => {
      timedOut = true;
      resolve(false);
    }, COLD_WAIT_MS);
    if (typeof t.unref === "function") t.unref();
  });
  try {
    return await Promise.race([_ensureRunning(), budget]);
  } finally {
    if (timedOut) {
      _coldWaitTimeouts++;
      const now = Date.now();
      if (now - _coldWaitLastLog >= NOT_RUNNING_LOG_INTERVAL_MS) {
        // Storm-guarded like _handleNotRunning: one line per minute max.
        console.warn(
          `[LocalEmbedder] Cold-wait cap ${COLD_WAIT_MS}ms hit (spawn continues in background) — interactive embed returns null, grep lane answers this turn (coldWaitTimeouts=${_coldWaitTimeouts})`,
        );
        _coldWaitLastLog = now;
      }
    }
  }
}

/**
 * Generate embedding for a single text.
 * @param {string} text - Input text (any language)
 * @returns {Promise<number[]|null>} 1024D vector, or null on failure
 */
async function embed(text) {
  if (!text || typeof text !== "string") return null;
  // [2026-11-07 embed-memo] deterministic value -> safe to serve from memo.
  // Placed BEFORE _ensureRunning so a cache hit costs neither a spawn check nor
  // an IPC round-trip. Never throws, never caches null (a failed embed must not
  // pin a permanent null), and returns a copy so callers cannot corrupt a hit.
  const _memoHit = embedMemo.get(text);
  if (_memoHit) return _memoHit;
  // [T2-T 2026-11-15] interactive lane: bounded cold-wait. `await _ensureRunning()`
  // alone can block for minutes (lobby 2min + cold load 120s, MEM:SLOW 121.7s
  // fleet). Bounded here -> null -> caller grep fallback; spawn continues.
  const ok = await _ensureRunningBounded();
  if (!ok) {
    _handleNotRunning(); // [P1-7] was: per-call _handleError → 1,000 ERROR lines in 4ms
    return null;
  }
  _touchActivity();

  // Mission C: work in flight holds a lease — a stop (idle spin-down, shutdown,
  // probe) is DEFERRED until this releases, so nothing can kill a live batch.
  const _release = _lifecycle.acquire("embed");
  if (!_release) {
    _handleNotRunning();
    return null;
  }
  try {
    const vector = await _sendToChild("embed", { text }, EMBED_TIMEOUT_MS, { rebind: true });
    if (vector && vector.length === 1024) {
      _release("ok");
      _embedCount++;
      _resetFailureCounters(); // [P1-7] success — "consecutive" means consecutive again
      embedMemo.set(text, vector); // [2026-11-07] store only verified vectors
      return vector;
    }
    _release("ok");
    return vector || null;
  } catch (e) {
    _release("error");
    _handleError(e);
    return null;
  }
}

/**
 * Generate embeddings for a batch of texts (memory-safe, proxied to child).
 * @param {string[]} texts - Array of input texts
 * @param {Function} [onProgress] - Optional callback(completed, total)
 * @returns {Promise<number[][]>} Array of 1024D vectors (same order as input)
 */
async function embedBatch(texts, onProgress, opts = {}) {
  if (!texts || !Array.isArray(texts) || texts.length === 0) return [];
  // [T2-T 2026-11-15] opts.boundedColdWait: interactive lanes (embedBatchFast)
  // cap the cold wait at EMBED_TIMEOUT_MS like embed(); background backfill
  // (embedBatch, e.g. email-semantic) keeps waiting — warm data is the point.
  const ok = await (opts.boundedColdWait ? _ensureRunningBounded() : _ensureRunning());
  if (!ok) {
    _handleNotRunning(); // [P1-7] same storm guard as embed()
    return new Array(texts.length).fill(null);
  }
  _touchActivity();

  const _releaseBatch = _lifecycle.acquire("embedBatch");
  if (!_releaseBatch) {
    _handleNotRunning();
    return new Array(texts.length).fill(null);
  }
  try {
    // Split into child-sized batches and proxy sequentially
    const results = new Array(texts.length);
    const childBatchSize = BATCH_SIZE;
    const chunks = [];
    for (let i = 0; i < texts.length; i += childBatchSize) {
      chunks.push(texts.slice(i, i + childBatchSize));
    }

    for (let c = 0; c < chunks.length; c++) {
      const chunk = chunks[c];
      const startIdx = c * childBatchSize;
      try {
        const vectors = await _sendToChild("embedBatch", { texts: chunk }, EMBED_TIMEOUT_MS);
        for (let i = 0; i < chunk.length; i++) {
          results[startIdx + i] = vectors && vectors[i] ? vectors[i] : null;
        }
        _embedCount += chunk.length;
        if (vectors && vectors.length) _resetFailureCounters(); // [P1-7] chunk success resets consecutive count
      } catch (e) {
        console.error(`[LocalEmbedder] Chunk ${c + 1}/${chunks.length} failed:`, e.message);
        _handleError(e);
        for (let i = 0; i < chunk.length; i++) results[startIdx + i] = null;
      }
      if (onProgress) onProgress(Math.min(startIdx + chunk.length, texts.length), texts.length);
    }

    _releaseBatch("ok");
    return results;
  } catch (e) {
    _releaseBatch("error");
    _handleError(e);
    return new Array(texts.length).fill(null);
  }
}

/**
 * Fast batch embed — alias for embedBatch.
 */
async function embedBatchFast(texts) {
  // [T2-T 2026-11-15] interactive semantic tools (find_duplicates/cluster/
  // similarity) — bounded cold-wait, same contract as embed(): null on cap,
  // caller degrades, spawn continues in background.
  return embedBatch(texts, undefined, { boundedColdWait: true });
}

// ── Memory Safety (parent-side guard) ────────────────────────────────────────

/**
 * Check system RAM. If under pressure, pause briefly.
 * The child also has its own guard. This is belt-and-braces.
 * @private
 */
async function _checkMemoryPressure() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedPercent = ((totalMem - freeMem) / totalMem) * 100;
  const freeMB = freeMem / (1024 * 1024);

  const isPressure = (usedPercent > 95 && freeMB < 300) || freeMB < 100;

  if (isPressure) {
    console.warn(
      `[LocalEmbedder] ⚠️ RAM pressure: ${usedPercent.toFixed(0)}% used, ${freeMB.toFixed(0)}MB free — pausing 2s`,
    );
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// ── Error Handling & Auto-Restart ──────────────────────────────────────────

/** Reset ALL consecutive-failure counters after verified success. [P1-7] @private */
function _resetFailureCounters() {
  _consecutiveFailures = 0;
  _notRunningCount = 0;
  _notRunningLastLog = 0;
}

/**
 * [P1-7 2026-10-25] Log storm guard. Old behaviour logged ONE ERROR LINE PER
 * CALL — a backfill loop with no delay-on-failure produced 1,000 lines in 4ms
 * (Eric 2026-10-24 20:43, 16,160 total), saturating the event loop → false fleet
 * DOWN. Now: at most ONE line per NOT_RUNNING_LOG_INTERVAL_MS, carrying the
 * suppressed-call count. [Mission C] The give-up clause that used to live here is
 * deleted — see the comment inside the function.
 * @private
 */
function _handleNotRunning() {
  const now = Date.now();
  // Mission C: the give-up latch and its trip are gone. "No child right now" is
  // a STATE (lifecycle STOPPED/FAILED/STARTING), not a failure count —
  // _ensureRunning() owns the spawn decision, so there is nothing to give up on.
  _lastError = new Error("Embedder child not running");
  if (now - _notRunningLastLog >= NOT_RUNNING_LOG_INTERVAL_MS) {
    const extra = _notRunningCount > 0 ? ` — ${_notRunningCount} further calls suppressed` : "";
    console.error(
      `[LocalEmbedder] Error (consecutive: ${_consecutiveFailures}/${MAX_RETRIES}): Embedder child not running${extra}`,
    );
    _notRunningLastLog = now;
    _notRunningCount = 0;
  } else {
    _notRunningCount++;
  }
}

function _handleError(e) {
  _lastError = e;
  _consecutiveFailures++;
  _trailWarn(_embedTrail("embed/handle-error", e));
}

async function _restartPipeline() {
  // Mission C: a restart is just stop() then start(). The cooldown clause and
  // the second spawner (_spawnChild + _sendInit) are gone — start() is
  // single-flight, so there is no spawn race left for a cooldown to paper over.
  console.log("[LocalEmbedder] 🔄 Restart requested — cycling through the owner");
  await _lifecycle.stop("restart");
  const child = await _lifecycle.start("restart");
  _syncState();
  _notifyHealthCallbacks();
  return !!child;
}

// ── Health Monitor ──────────────────────────────────────────────────────────

function _startHealthCheck() {
  if (_healthCheckInterval) clearInterval(_healthCheckInterval);
  _healthCheckInterval = setInterval(async () => {
    if (!_initialized) return;
    // When idle, the child may be intentionally spun down — skip health ping.
    if (_IDLE_ENABLED && _state === "stopped" && !_child) return;
    if (!_lifecycle.isAlive()) {
      // Mission C: "is the child dead?" is a question for the owner, and the
      // answer to it is start(), not a bare spawn from inside a timer.
      console.warn("[LocalEmbedder] Health check: child not alive — asking the owner to start");
      await _lifecycle.start("health");
      _syncState();
      return;
    }
    // Mission C: the probe takes a LEASE instead of pre-checking the in-flight
    // batch list (the probe-before-batch guard). If real work is in flight the
    // probe is simply skipped — and even if it raced in, stop() would defer.
    const _probeRelease = _lifecycle.acquire("probe");
    if (!_probeRelease) return;
    if (_lifecycle.isReady()) {
      try {
        const vector = await _sendToChild("embed", { text: "health" }, 30000);
        if (!vector || vector.length !== 1024) {
          console.warn("[LocalEmbedder] Health check failed — bad output");
          _probeRelease("error");
          await _restartPipeline();
          return;
        }
        _probeRelease("ok");
      } catch (e) {
        // [2026-11-04] An intentional idle spin-down kills the child on purpose,
        // so any health probe already in flight rejects. Treating that as ill
        // health respawned the child ~50ms later and defeated the entire point of
        // spinning down (Brian 19:38:36 — "Idle spin-down, freed ~1.3GB" followed
        // on the same tick by "Restarting child" + a fresh 1.3GB allocation).
        _probeRelease("error");
        if (!_lifecycle.isAlive() || /idle spin-down|child stopped/i.test(e.message || "")) return;
        console.warn("[LocalEmbedder] Health check error:", e.message);
        await _restartPipeline();
      }
    }
  }, HEALTH_CHECK_MS);
}

// [AME u310] public API tail moved to local-embedder-parts.js (byte-verbatim)
// Executed by the same eval above — definitions bind in this module scope.

// ── Exports ─────────────────────────────────────────────────────────────────

// ── Wave D: process-wide singleton guard ─────────────────────────────
// Multi-instance safety: if this module is require()d twice in the same
// process (hot-reload, dual wiring), reuse ONE child. Prevents 2×~1.5-3GB
// RAM from duplicate BGE-M3 children on the same machine.
if (!global.__yoyEmbedderSingleton) {
  global.__yoyEmbedderSingleton = { initialized: false, api: null };
}

/**
 * [T2-AR 2026-11-15] Interactive multi-query embed — ONE embedBatch IPC for
 * N distinct texts known upfront.
 * WHY: the AE probe fan-out issued 3 separate `embed` IPC calls for probe
 * texts it knew before any probe ran, and the ONNX child's serial _ipcQueue
 * made that cost exactly 3x one embed — the live [MEM:SLOW] semantic_at
 * traffic is bimodal with sample-by-sample ratio 3.00x (fast band
 * 591/618/647ms, slow band 1773/1779/1806ms, EMPTY middle), which is an
 * integer embed-count difference (1 vs 3), not contention (T2-AD measured
 * contention at only 1.55x). One batched _infer call collapses the serial
 * multiplier while inference itself is unchanged.
 * CONTRACT: returns vectors aligned to the DISTINCT non-empty input list
 * (duplicates collapse to one slot), nulls where inference failed; returns
 * [] when the child is cold/unavailable so callers fall back to per-text
 * embed() untouched. Does NOT touch the embed() memo — a batched-inference
 * vector must not masquerade as single-embed truth in the memo.
 */
async function embedQueries(texts) {
  if (!texts || !Array.isArray(texts) || texts.length === 0) return [];
  const distinct = [];
  const seen = new Set();
  for (const t of texts) {
    if (typeof t !== "string" || !t.trim()) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    distinct.push(t);
  }
  if (distinct.length === 0) return [];
  const ok = await _ensureRunningBounded();
  if (!ok) {
    _handleNotRunning();
    return [];
  }
  _touchActivity();
  const _release = _lifecycle.acquire("embedQueries");
  if (!_release) {
    _handleNotRunning();
    return [];
  }
  try {
    // distinct.length is <=4 in every current caller (probes + primary) — a
    // single child chunk (BATCH_SIZE=8), no chunk loop needed.
    const vectors = await _sendToChild("embedBatch", { texts: distinct }, EMBED_TIMEOUT_MS);
    const out = new Array(distinct.length).fill(null);
    let good = 0;
    for (let i = 0; i < distinct.length; i++) {
      if (vectors && vectors[i] && vectors[i].length === 1024) {
        out[i] = vectors[i];
        good++;
      }
    }
    if (good) {
      _embedCount += good;
      _resetFailureCounters();
    }
    _release("ok");
    return out;
  } catch (e) {
    _release("error");
    _handleError(e);
    return [];
  }
}

module.exports = {
  initialize,
  embed,
  embedBatch,
  embedBatchFast,
  embedQueries,
  getState,
  getStats,
  getMemoStats: () => embedMemo.getStats(), // [2026-11-07 embed-memo] observability
  getDims,
  isReady,
  isHealthy,
  ensureRunning: _ensureRunning, // [2026-12-10] wakes a spun-down child for a caller about to embed (initialize() is a no-op once _initialized)

  shutdown,
  // Constants
  MODEL_ID,
  BATCH_SIZE,
};
