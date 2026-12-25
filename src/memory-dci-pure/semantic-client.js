"use strict";

/**
 * [2026-12-23] SemanticClient — the parent-side proxy for the LanceDB worker.
 *
 * WHY: Electron-2026-12-22-213904.ips / Electron-2026-12-21-162121.ips show a
 * SIGABRT raised INSIDE lancedb.darwin-arm64.node on the Electron main thread.
 * A Rust panic calls abort(); no JS uncaughtException handler can catch it, so
 * the whole app died and Electron showed the "JavaScript error occurred in the
 * main process" box.
 *
 * This class keeps the addon OUT of the main process:
 *   - spawns semantic-worker.js (child) lazily, on first call
 *   - forwards every public DCISemantic method over IPC
 *   - mirrors the SYNC accessors (isIndexOpen / isReady / modelReady) locally,
 *     fed by the worker's state pushes
 *   - when the worker dies by signal (SIGABRT/SIGSEGV) → rejects pending calls,
 *     restarts with backoff (max 3 in 10 min), then degrades to grep-only
 *
 * Contract parity with DCISemantic: every method resolves/rejects the same way
 * (search() → [] on failure, searchMany() → null when batching is unavailable,
 * embedLesson() fire-and-forget safe). Callers do not change.
 */

const { fork } = require("child_process");
const path = require("path");
const { Logger } = require("./logger");

const WORKER_PATH = path.join(__dirname, "semantic-worker.js");
const CALL_TIMEOUT_MS = 180000; // rebuild/optimize can run ~68s (semantic-optimize.js:16)
const RESTART_WINDOW_MS = 10 * 60 * 1000;
const MAX_RESTARTS = 3;
const RESTART_DELAY_MS = 500;

// Public DCISemantic methods forwarded over IPC (from prototype introspection,
// 2026-12-23). Anything NOT on this list stays undefined on the proxy — the
// callers' `typeof x === "function"` capability checks keep the same answers
// they had on the real instance.
const FORWARDED = [
  "backfillLessons",
  "dispose",
  "embedAndStore",
  "embedLesson",
  "flush",
  "getQueueStatus",
  "getStats",
  "init",
  "lessonIndexHealth",
  "optimizeNow",
  "rebuild",
  "search",
  "searchLessons",
  "searchMany",
  "setApiKey",
  "setEmbeddingConfig",
  "wipe",
];

class SemanticClient {
  constructor() {
    this._log = new Logger("DCI:SemanticWorker");
    this._child = null;
    this._seq = 0;
    this._pending = new Map(); // id -> { resolve, reject, timer }
    this._state = { indexOpen: false, ready: false };
    this._restartAt = [];
    this._degraded = false;
    this._disposed = false;
    this._installing = false;

    for (const name of FORWARDED) {
      if (name === "dispose") continue; // handled locally — kills the child
      this[name] = (...args) => this._call(name, args);
    }
  }

  // ─── sync mirrors (the only sync reads callers make) ────────────────────
  isIndexOpen() {
    return !!this._state.indexOpen;
  }

  isReady() {
    return !!this._state.ready;
  }

  get modelReady() {
    return !!this._state.ready;
  }

  isDegraded() {
    return this._degraded;
  }

  // ─── lifecycle ─────────────────────────────────────────────────────────
  _spawn() {
    if (this._child || this._disposed) return this._child;
    const child = fork(WORKER_PATH, [], {
      serialization: "advanced",
      env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: "1" }),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    this._child = child;

    child.on("message", (msg) => this._onMessage(msg));

    child.on("error", (err) => {
      this._log.warn("semantic worker error: " + ((err && err.message) || err));
    });

    child.on("exit", (code, signal) => {
      if (this._child === child) this._child = null;
      const pendingIds = [...this._pending.keys()];
      for (const id of pendingIds) {
        const p = this._pending.get(id);
        if (!p) continue;
        clearTimeout(p.timer);
        this._pending.delete(id);
        p.reject(new Error("semantic worker exited (code=" + code + ", signal=" + signal + ")"));
      }
      this._state = { indexOpen: false, ready: false };
      if (this._disposed) return;

      // A signal exit is the native abort (SIGABRT/SIGSEGV) — the crash we
      // built this wall for. A non-zero code is a JS crash. Both restart.
      const crashed = signal !== null || (code !== null && code !== 0);
      this._log.warn(
        "[SEMANTIC-WORKER] " +
          (crashed ? "CRASHED" : "exited") +
          " code=" +
          code +
          " signal=" +
          signal +
          " — restarting (app unaffected)",
      );
      this._scheduleRestart();
    });

    return child;
  }

  _scheduleRestart() {
    const now = Date.now();
    this._restartAt = this._restartAt.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this._restartAt.length >= MAX_RESTARTS) {
      this._degraded = true;
      this._log.warn(
        "[SEMANTIC-WORKER] " +
          this._restartAt.length +
          " crashes in " +
          RESTART_WINDOW_MS / 60000 +
          "min — degraded to grep-only for this session",
      );
      return;
    }
    this._restartAt.push(now);
    const timer = setTimeout(() => {
      if (this._disposed || this._degraded) return;
      try {
        this._spawn();
      } catch (err) {
        this._log.warn("semantic worker respawn failed: " + ((err && err.message) || err));
      }
    }, RESTART_DELAY_MS);
    // Do not hold the event loop open just for a restart timer.
    if (timer.unref) timer.unref();
  }

  _onMessage(msg) {
    if (!msg || typeof msg !== "object") return;

    if (msg.ev === "state") {
      this._state = {
        indexOpen: !!(msg.state && msg.state.indexOpen),
        ready: !!(msg.state && msg.state.ready),
      };
      return;
    }

    if (msg.ev === "fatal") {
      this._log.warn("semantic worker fatal: " + String(msg.error || "unknown"));
      return;
    }

    // ── worker → parent: embedder bridge requests ─────────────────────────
    if (msg.ev === "embed" || msg.ev === "embedQueries") {
      this._answerEmbed(msg);
      return;
    }

    // ── worker → parent: method call reply ────────────────────────────────
    const p = this._pending.get(msg.id);
    if (!p) return;
    this._pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else {
      const err = new Error((msg.error && msg.error.message) || "semantic worker call failed");
      if (msg.error && msg.error.code) err.code = msg.error.code;
      p.reject(err);
    }
  }

  // The ONNX embedder child belongs to the PARENT — the worker must not spawn a
  // second one (~1.3GB). Calls arrive here and hit the same global.localEmbedder
  // every in-process caller uses.
  _answerEmbed(msg) {
    const le = global.localEmbedder;
    const fail = (e) =>
      this._send({ ev: "embed-err", rid: msg.rid, error: String((e && e.message) || e || "embedder failed") });
    if (!le || typeof le.embed !== "function") {
      fail(new Error("Local embedder unavailable — grep fallback"));
      return;
    }
    try {
      if (msg.ev === "embed") {
        Promise.resolve(le.embed(msg.text)).then((v) => this._send({ ev: "embed-ok", rid: msg.rid, result: v }), fail);
      } else {
        if (typeof le.embedQueries !== "function") {
          fail(new Error("embedQueries unavailable"));
          return;
        }
        Promise.resolve(le.embedQueries(msg.queries)).then(
          (v) => this._send({ ev: "embed-ok", rid: msg.rid, result: v }),
          fail,
        );
      }
    } catch (e) {
      fail(e);
    }
  }

  _send(msg) {
    try {
      if (this._child && this._child.connected) this._child.send(msg);
    } catch (e) {
      // best-effort: worker died between the check and the send.
      if (global.YOY_DEBUG) console.warn("[SEMANTIC-WORKER] send failed: " + ((e && e.message) || e));
    }
  }

  // ─── RPC ───────────────────────────────────────────────────────────────
  _call(method, args) {
    if (this._disposed) return Promise.reject(new Error("semantic client disposed"));
    if (this._degraded) {
      return Promise.reject(new Error("semantic worker degraded (grep fallback)"));
    }
    const child = this._spawn();
    if (!child || !child.connected) {
      return Promise.reject(new Error("semantic worker not connected"));
    }
    const id = ++this._seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this._pending.has(id)) return;
        this._pending.delete(id);
        reject(new Error("semantic worker call timeout: " + method));
      }, CALL_TIMEOUT_MS);
      this._pending.set(id, { resolve, reject, timer });
      try {
        child.send({ id, method, args: Array.isArray(args) ? args : [] }, (err) => {
          if (!err) return;
          const p = this._pending.get(id);
          if (!p) return;
          this._pending.delete(id);
          clearTimeout(timer);
          reject(err);
        });
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  dispose() {
    this._disposed = true;
    for (const [, p] of this._pending) {
      clearTimeout(p.timer);
      p.reject(new Error("semantic client disposed"));
    }
    this._pending.clear();
    const child = this._child;
    this._child = null;
    this._state = { indexOpen: false, ready: false };
    if (child) {
      try {
        child.kill();
      } catch (e) {
        // best-effort: already gone.
        if (global.YOY_DEBUG) console.warn("[SEMANTIC-WORKER] kill failed: " + ((e && e.message) || e));
      }
    }
  }
}

module.exports = { SemanticClient, FORWARDED };
