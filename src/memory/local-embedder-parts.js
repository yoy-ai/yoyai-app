/* eslint-disable no-undef -- AME u310 eval fragment: this file is require()d by local-embedder.js and executed via indirect eval inside the host module scope, so every identifier it uses (_child, _state, _cacheDir, CHILD_START_TIMEOUT_MS, ...) is declared by the host, not here. ESLint cannot see cross-file dynamic scope. */
// [AME u310] local-embedder-parts.js — two-zone carve from local-embedder.js
// Contract: module is require()d by the host INSIDE its own module scope, then executed
// via indirect eval so every function declaration leaks into the host's module scope
// (non-strict file). Zone bodies are byte-verbatim from the pre-carve source.

// Mission C: _sendInit() deleted. The init handshake is part of spawn(), so a
// child is never reported READY before the 1.2GB model has actually loaded —
// and no second, un-awaited init path is left to race the first one.

// ── Idle spin-down helpers ──────────────────────────────────────────────────

/** Touch activity and (re)arm the idle spin-down timer. @private */
function _touchActivity() {
  _lastActivityMs = Date.now();
  if (!_IDLE_ENABLED) return;
  if (_idleTimer) clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    _idleTimer = null;
    const idleMs = Date.now() - _lastActivityMs;
    if (idleMs >= IDLE_SPIN_DOWN_MS && _child && _child.connected) {
      _spinDown();
    }
  }, IDLE_SPIN_DOWN_MS + 1000);
  if (_idleTimer.unref) _idleTimer.unref();
}

/** Kill the child + health check to free memory, but allow lazy restart. @private */
async function _spinDown() {
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (_healthCheckInterval) {
    clearInterval(_healthCheckInterval);
    _healthCheckInterval = null;
  }
  if (_lifecycle.handle) {
    _shadow(() => _embedderShadow.noteKill(_lifecycle.generation, "idle_spindown")); // Mission C shadow
    try {
      _lifecycle.handle.send({ id: "shutdown", type: "shutdown" });
    } catch (sendErr) {
      // [W1114 debt beat] shutdown send failure was invisible (stop() below
      // hard-kills anyway) — bounded trail via family single-owner idiom.
      _trailWarn(_embedTrail("spindown/shutdown-send", sendErr));
    }
  }
  // Mission C: stop() is DEFERRED while work holds a lease, so an idle timer can
  // never kill a live batch. It hard-kills through the injected kill().
  const stopped = await _lifecycle.stop("idle_spindown");
  if (!stopped) {
    console.log("[LocalEmbedder] Idle spin-down deferred — work still in flight");
    _notifyHealthCallbacks();
    return;
  }
  _child = null;
  _syncState();
  // Keep _initialized = true so embed() can lazily restart.
  console.log("[LocalEmbedder] Idle spin-down — child killed, freed ~1.3GB (restarts on demand)");
  _notifyHealthCallbacks();
}

/**
 * Single owner for the [P0 2026-11-06 Boss directive] "one BGE-M3 per machine"
 * lobby + RAM gate. This block was hand-copied three times: twice in
 * _ensureRunning (the second copy omitted `_lobbyHeld = true`, so a cold start
 * waited the SAME 2-minute gate twice, back to back) and once in initialize().
 * Wait up to 2 min for a concurrent burst (e.g. DCI backfill) to finish; if
 * still busy, proceed with a loud warning instead of wedging app boot.
 * RAM floor: darwin 256MB / others 1024MB (os.freemem on macOS sits low by
 * design — file cache — so the floor is a last-resort OOM guard).
 * The lobby lock is bound to THIS pid — a crash makes it stale and the next
 * initializer self-heals.
 * @private
 */
async function _acquireLobbyGate() {
  if (_lobbyHeld) return;
  // [2026-11-23] The single-user 60s reclaim in embedder-hygiene._isStale() only fires when the lock carries the
  // SAME dataDir we are running under (`opts.dataDir && lock.dataDir && equal`). This caller used to pass neither,
  // so the reclaim branch was dead code on the only production path and a crashed-then-relaunched orphan kept
  // semantic memory paused for the full 15-minute TTL — the exact symptom the reclaim was written to remove.
  // Resolve lazily and defensively: a paths() failure must never block the gate.
  let dataDir;
  try {
    dataDir = require("../runtime/paths").getDataDir();
  } catch (dirErr) {
    dataDir = null;
    console.warn("[LocalEmbedder] could not resolve dataDir for lobby lock (reclaim disabled):", dirErr && dirErr.message);
  }
  try {
    const gate = await embedderHygiene.waitForEmbedderLobby({
      owner: `embedder-${process.pid}`,
      dataDir: dataDir || undefined,
      pollMs: 5000,
      maxWaitMs: 2 * 60 * 1000,
    });
    if (gate.ok) {
      _lobbyHeld = true;
      console.log("[LocalEmbedder] \u2705 lobby acquired (singleton + RAM ok)");
    } else {
      console.warn("[LocalEmbedder] \u26a0\ufe0f lobby/RAM gate not acquired, continuing loudly:", gate.reason);
    }
  } catch (gateErr) {
    console.warn("[LocalEmbedder] \u26a0\ufe0f hygiene gate error (non-fatal):", gateErr && gateErr.message);
  }
}

/** Ensure a healthy child is running; lazily start one if not. @private */
async function _ensureRunning() {
  // Mission C: one question — is the owner ready? — replaces the
  // `_child && _child.connected && _state === "healthy"` fingerprint check.
  if (_lifecycle.isReady()) return true;

  await _acquireLobbyGate();
  // ── 2026-10-22 storm breakers ──────────────────────────────────────────
  if (process.env.YOY_DISABLE_LOCAL_EMBEDDER === "1") return false; // fleet kill-switch (8GB minis)
  // Mission C — DELETED here: (1) `_state === "loading"` spawn guard,
  // (2) the 5-per-10-min rate limiter + 5s gap, (3) `_initPromise` single-flight,
  // (4) the give-up latch gate. ChildLifecycle.start() is single-flight by
  // construction: a second caller while STARTING/READY gets the existing handle,
  // so no spawn can race and there is no storm left for a breaker to bound.
  if (!_initialized) {
    _cacheDir = _cacheDir || null;
    await _acquireLobbyGate();
    _initialized = true;
  }
  // Spawn + init ride the SAME single flight inside the owner: spawn() forks and
  // completes the init handshake, so STARTING covers cold load and READY means
  // "the child answered init". No _initPromise, no _state="loading", no crash
  // counter, no kill-on-failed-init branch of its own.
  const child = await _lifecycle.start("demand");
  _syncState();
  if (!child) {
    _lastError = new Error(_lifecycle.lastError || "Embedder spawn failed");
    return false;
  }
  _startHealthCheck();
  console.log("[LocalEmbedder] Lazy restart on demand — child healthy");
  return true;
}

function _notifyHealthCallbacks() {
  const stats = getStats();
  _healthCallbacks.forEach((cb) => {
    try {
      cb(stats);
    } catch (cbErr) {
      // [AME 2026-11-09] silent-catch sweep: one broken health callback was
      // swallowed whole — every other subscriber still ran, but the failure
      // was invisible (health UI/memory monitors silently stale).
      console.warn("[LocalEmbedder] ⚠️ health callback threw (others unaffected):", cbErr && cbErr.message);
    }
  });
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Initialize the local embedder (spawns the ONNX child process).
 * @param {string} cacheDir - User data directory for model cache
 */
async function initialize(cacheDir) {
  if (_initialized) return;
  _cacheDir = cacheDir;

  await _acquireLobbyGate();
  _initialized = true;
  // state moves to STARTING inside lifecycle.start()

  // Pre-clean: remove nested onnxruntime-web if present (both parent & child dirs)
  const nestedWeb = path.join(
    __dirname,
    "..",
    "..",
    "node_modules",
    "@huggingface",
    "transformers",
    "node_modules",
    "onnxruntime-web",
  );
  if (fs.existsSync(nestedWeb)) {
    console.warn("[LocalEmbedder] Pre-cleaning nested onnxruntime-web...");
    try {
      fs.rmSync(nestedWeb, { recursive: true, force: true });
      console.log("[LocalEmbedder] ✅ Cleaned nested onnxruntime-web");
    } catch (e) {
      console.warn("[LocalEmbedder] Could not remove nested onnxruntime-web:", e.message);
    }
  }

  // Mission C: boot goes through the same owner as every other spawn path —
  // there is no second, boot-only spawn+init sequence any more.
  _cacheDir = cacheDir;
  const child = await _lifecycle.start("boot");
  _syncState();
  if (!child) {
    const msg = _lifecycle.lastError || "Failed to spawn embedder child";
    console.error("[LocalEmbedder] ❌ Initialization failed:", msg);
    _lastError = new Error(msg);
    return { success: false, error: msg };
  }
  _startHealthCheck();
  console.log("[LocalEmbedder] ✅ Initialized successfully");
  return { success: true };
}

/**
 * Get current state.
 */
function getState() {
  return _state;
}

/**
 * Get stats object (compatible with EmbeddingService.getStats).
 */
function getStats() {
  const avgMs = _embedCount > 0 ? (_totalTimeMs / _embedCount).toFixed(1) : 0;
  // Mission C phase 2: observe-only lifecycle comparison. Cheap, never throws.
  const lifecycle = _shadow(() => {
    _embedderShadow.observeRealState(_state);
    return _embedderShadow.snapshot();
  });
  return {
    lifecycle,
    state: _state,
    provider: "local",
    model: MODEL_ID,
    dims: 1024,
    embedCount: _embedCount,
    avgMsPerEmbed: avgMs,
    consecutiveFailures: _consecutiveFailures,
    lastError: _lastError?.message || null,
    coldWaitTimeouts: typeof _coldWaitTimeouts === "number" ? _coldWaitTimeouts : 0, // [T2-T 2026-11-15] interactive cold-wait caps hit (see local-embedder.js)
    pipelineLoaded: !!(_child && _child.connected && _state === "healthy"),
    batchSize: BATCH_SIZE,
    memorySafe: true,
    childProcess: _child ? `pid ${_child.pid}` : null,
  };
}

/**
 * Get dimensions (always 1024 for BGE-M3).
 */
function getDims() {
  return 1024;
}

/**
 * Check if embedder is ready.
 */
function isReady() {
  return _state === "healthy" && !!_child && _child.connected;
}

function isHealthy() {
  return isReady();
}

/**
 * Shutdown gracefully (kills child).
 */
function shutdown() {
  // [P0 2026-11-06] release the singleton lobby so the next embedder can start
  try {
    if (embedderHygiene.releaseEmbedderLobby()) {
      console.log("[LocalEmbedder] lobby released");
    }
  } catch (lobbyErr) {
    // [AME 2026-11-09] silent-catch sweep: a failed release leaves a stale
    // lobby lock that gates the NEXT embedder start for up to 2 min.
    console.warn("[LocalEmbedder] ⚠️ lobby release failed (stale-lock risk):", lobbyErr && lobbyErr.message);
  }
  if (_healthCheckInterval) {
    clearInterval(_healthCheckInterval);
    _healthCheckInterval = null;
  }
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  // Capture a local handle BEFORE nulling _child. The deferred 500ms kill used
  // to read the module-level _child binding, which is set to null below, so it
  // called null.kill() -> threw -> swallowed -> a child that ignored the
  // shutdown message orphaned with the full ~1.3GB ONNX model resident.
  const dying = _child;
  if (dying && dying.connected) {
    try {
      dying.send({ id: "shutdown", type: "shutdown" });
      setTimeout(() => {
        try {
          dying.kill();
        } catch (killErr) {
          // [AME 2026-11-09] silent-catch sweep: deferred kill failed = the
          // child ignored both the shutdown message and SIGTERM — orphan risk.
          console.error(
            "[LocalEmbedder] ❌ deferred kill failed (orphan risk, pid %s):",
            dying.pid,
            killErr && killErr.message,
          );
        }
      }, 500);
    } catch (sendErr) {
      try {
        dying.kill();
      } catch (killErr) {
        // [AME 2026-11-09] silent-catch sweep: shutdown message AND kill both
        // failed — ~1.3GB child stays resident with zero signal.
        console.error(
          "[LocalEmbedder] ❌ shutdown send + kill both failed (orphan, pid %s):",
          dying.pid,
          sendErr && sendErr.message,
          killErr && killErr.message,
        );
      }
    }
  }
  // Route shutdown through the lifecycle owner; it performs the hard kill and
  // preserves the same generation/exit contract as idle spin-down.
  _lifecycle.stop("shutdown").catch((err) => {
    console.warn("[LocalEmbedder] shutdown lifecycle stop failed:", err && err.message);
  });
  _child = null;
  _syncState();
  _initialized = false;
  console.log("[LocalEmbedder] Shut down");
}

module.exports = {
  zones: { lifecycle: true, publicApi: true },
  zoneASha: "36b7746e1ee47cf3",
  zoneBSha: "1ef5b61e2f78b7f8",
};
