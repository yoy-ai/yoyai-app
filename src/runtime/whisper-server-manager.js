/**
 * WhisperServerManager — shared warm whisper-cli server for PTT STT
 * ─────────────────────────────────────────────────────────────────
 * [MISSION-B ROOT FIX 2026-11-13] ONE OWNER: ChildLifecycle.
 *
 * History (why this rewrite): "voice engine busy" recurred 5 times. Each fix
 * added a layer (45s ffmpeg blacklist, 8s→12s→15s probe timeouts,
 * self-heal-on-press, watchdog zombie restart, decisive last-chance probe,
 * decisive-probe-before-recovery, spawn-storm cooldown) because five
 * components each kept their own idea of "is the engine dead" and their own
 * right to kill. A loaded machine (probe TIMEOUT = unknown) was read as
 * proof of death, so the "fix" destroyed a healthy server and cost a 16s
 * cold start — under the same load that caused the timeout.
 *
 * The root cause was never any single probe: it was that KILL AUTHORITY was
 * distributed. This file now has exactly one authority (a ChildLifecycle
 * instance) and exactly the two positive proofs that may stop it:
 *   · port refused (ECONNREFUSED ×2) while we hold the handle — zombie
 *   · sidecar mismatch with a better model proven on disk — squatter
 * A probe timeout never kills anything. BUSY is expressed by
 * lifecycle.state === BUSY (refcount > 0), never inferred from a probe
 * timeout. (Probe timeouts are UNKNOWN, not evidence — STEER I1.)
 *
 * Deleted with this rewrite (see PR body): the probe ladder (decisive +
 * last-chance), the self-heal kill path, the spawn-storm backoff, the
 * degraded intermediate state, the re-arm watchdog's own probe, and the
 * prewarm debounce stamps.
 *
 * Kept unchanged: per-agent port derivation (DUAL-BIND), sidecar reuse
 * contract (model + threads), RAM gate, tri-state _probe, cold-start
 * 180s budget, CLI fallback for callers.
 */

const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { ChildLifecycle } = require("./child-lifecycle.js");
const { probeWhisperFlags, u05TuneArgs } = require("./whisper-capability-probe");
const { resolveWhisperModel } = require("./whisper-model-resolver");
const logger = require("./logger.js");

const DEFAULT_PORT = parseInt(process.env.YOY_WHISPER_SERVER_PORT || "8931", 10);
// [DUAL-BIND 2026-11-11] Explicit env override always wins (ops pin, tests).
const PORT_ENV_PINNED = Boolean(process.env.YOY_WHISPER_SERVER_PORT);
// [DEBT-1114] ONE sink owner for the whole file. Before this beat: 13 bare
// `catch (_) {}` / `.catch(() => {})` sinks sat beside 3 hand-copied warn-once
// blocks — one idiom written by hand 3 times and skipped 13 times. Bounded
// trail per site: say it once, 200 chars max, never spam, never throw, never
// crash (RATCHET C976). logger.log() is internally try/catch'd, so calling
// this from inside a catch handler cannot escalate a recoverable failure.
const _swallowedSites = new Set();

// ── [2026-12-21 spawn-race lock] ──────────────────────────────────────────
// Two YOY instances booting in the same minute both passed the health/settle
// checks in _spawnOrReuse and each spawned its own whisper-server on the SAME
// port (mini2 17:32: 2 × ~1.8GB resident, ~3.5GB wasted; same on MacBook and
// mini1). The HOST-SHARE design wants ONE owner + N clients. The health check
// alone loses the race because neither socket exists yet — serialise the
// spawn DECISION across processes with a host-wide O_EXCL lock file. Losers
// wait for the winner's server to become ready and reuse it (client mode).
const SPAWN_LOCK_STALE_MS = 30000;
function _spawnLockFile(port) {
  return path.join(os.tmpdir(), "yoy-whisper-spawn-" + port + ".lock");
}
function _tryAcquireSpawnLock(port) {
  const f = _spawnLockFile(port);
  try {
    const fd = fs.openSync(f, "wx");
    try {
      fs.writeSync(fd, String(process.pid));
    } catch (e) {
      noteSwallowed("spawnLock:write", e);
    }
    fs.closeSync(fd);
    return f;
  } catch (e) {
    // EEXIST — clear a STALE lock (holder died mid-spawn) once, then retry once.
    try {
      const st = fs.statSync(f);
      if (Date.now() - st.mtimeMs > SPAWN_LOCK_STALE_MS) {
        fs.unlinkSync(f);
        const fd = fs.openSync(f, "wx");
        try {
          fs.writeSync(fd, String(process.pid));
        } catch (e2) {
          noteSwallowed("spawnLock:write2", e2);
        }
        fs.closeSync(fd);
        return f;
      }
    } catch (e2) {
      noteSwallowed("spawnLock:stat", e2);
    }
    return null;
  }
}
function _releaseSpawnLock(f) {
  try {
    if (f) fs.unlinkSync(f);
  } catch (e) {
    noteSwallowed("spawnLock:release", e);
  }
}
function noteSwallowed(site, e) {
  if (_swallowedSites.has(site)) return;
  _swallowedSites.add(site);
  logger.warn("[STT-SWALLOW] " + site + ": " + String((e && e.message) || e).slice(0, 200));
}
// 8h warm window: on 15GB+ RAM 1.5GB resident is cheap — keep it warm all
// working day (Boss-reported 2026-11-03: 60min still killed the server
// between sessions, first press of every session paid a measured 16.2s cold
// start). Now enforced by lifecycle limits.idleShutdownMs — refcount > 0
// (a transcribe in flight) structurally blocks an idle shutdown.
const IDLE_KILL_MS = parseInt(process.env.YOY_WHISPER_IDLE_MS || "", 10) || 8 * 60 * 60 * 1000;
// [2026-11-02] RAM gate at 15GB usable (16GB sticker machines report
// ~15.4-15.6GB): same protection for 8GB machines, still allows the 16GB
// class the feature was written for. Silently degrading CI runners too.
const MIN_RAM_FOR_SERVER_BYTES = 15 * 1024 * 1024 * 1024;
// [2026-11-03] 180s cold-start budget: measured 86.5s on a cold page cache
// (Defender scanning the 1.43GB model). A slow first load must never become
// a permanent cold path. This is the lifecycle startTimeoutMs.
const COLD_START_TIMEOUT_MS = 180 * 1000;
const REQUEST_TIMEOUT_MS = 120 * 1000;
// Positive-proof threshold for a zombie verdict: two consecutive
// ECONNREFUSED probes (one can race a listen() backlog during spawn).
const ZOMBIE_REFUSAL_THRESHOLD = 2;
// [SLOW-STT-2 2026-11-06] Thread count is the single biggest CPU latency
// lever. Measured (24 cores, ggml-medium-q5_0, 13.4s clip): -t 8 = 3341ms,
// -t 24 = 2279ms → 31.8% faster. Safety flags measured at parity.
const MAX_WHISPER_THREADS = 24;

function resolveWhisperThreads() {
  const env = parseInt(process.env.YOY_WHISPER_THREADS || "", 10);
  const cores = (os.cpus() || []).length || 4;
  const n = Number.isFinite(env) && env > 0 ? env : cores;
  return Math.min(MAX_WHISPER_THREADS, Math.max(4, n));
}

class WhisperServerManager {
  constructor() {
    this.port = DEFAULT_PORT;
    this._portDerived = false; // [DUAL-BIND 2026-11-11] set once by _applyPortForModel
    this.lastError = null;
    // Last resolved opts — reused by the periodic ticker and _spawnOrReuse.
    this._prewarmOpts = null;
    // Consecutive ECONNREFUSED observations (positive proof for a zombie
    // verdict). Timeouts never count — a timeout is UNKNOWN, not evidence.
    this._refusals = 0;
    this._ticker = null; // ONE periodic pass (idle shutdown + zombie proof + re-arm)

    // ── THE ONE OWNER ──────────────────────────────────────────────────
    // spawn/kill are injected so ChildLifecycle never touches a real
    // process itself; every start/stop in this file goes through it.
    this._lifecycle = new ChildLifecycle({
      name: "whisper-server",
      spawn: async () => this._spawnOrReuse(),
      kill: async (handle, why) => this._killEngine(handle, why),
      // [HOST-SHARE 2026-11-29] shared idle clock: the owner reads the
      // activity file written by every instance (owner + clients), so
      // idle-kill counts from the LAST client request (acceptance #2).
      activityProbe: () => this._sharedActivityAt(),
      limits: {
        startTimeoutMs: COLD_START_TIMEOUT_MS,
        stopTimeoutMs: 15000,
        idleShutdownMs: IDLE_KILL_MS,
      },
    });
  }

  // ── projections (kept for callers/tests; no external mutation) ───────
  get state() {
    return this._lifecycle.state;
  }
  getState() {
    return this._lifecycle.state;
  }
  getTransitions() {
    return this._lifecycle.history.map((h) => ({
      from: h.from,
      to: h.to,
      reason: h.why || "",
      at: h.at,
    }));
  }
  getLifecycle() {
    return this._lifecycle;
  }

  /**
   * [DUAL-BIND 2026-11-11] Derive a per-agent port from the model path so
   * two HQ agents with different model copies never fight over one port.
   * Same model path ⇒ same port (multi-instance reuse intact); different
   * models ⇒ different ports (Brian/DavidParker/Eric: 9004/8939/8977).
   */
  _applyPortForModel(modelPath) {
    if (this._portDerived || PORT_ENV_PINNED || !modelPath) return;
    let h = 0;
    for (let i = 0; i < modelPath.length; i++) {
      h = (h * 31 + modelPath.charCodeAt(i)) >>> 0;
    }
    this.port = DEFAULT_PORT + (h % 100);
    this._portDerived = true;
  }

  // ── [HOST-SHARE 2026-11-29] shared activity file ─────────────────────
  // One mtime file beside the shared model: EVERY instance (owner and
  // clients) touches it at the start of each transcribe; the OWNER's
  // lifecycle reads it via activityProbe so the idle clock runs from the
  // last client request, not just the owner's own refcount history.
  // Best-effort by contract: missing/unwritable → 0 → old semantics.
  _activityFile() {
    const mp = this._prewarmOpts && this._prewarmOpts.modelPath;
    return mp ? mp + ".activity" : null;
  }

  _sharedActivityAt() {
    // Never throws INTO the lifecycle: stat-first, no catch needed (a missing
    // file is the normal pre-touch state, not an error worth a handler).
    const f = this._activityFile();
    if (!f) return 0;
    let st = null;
    try {
      st = fs.statSync(f);
    } catch (e) {
      // Every failure mode here (missing/EPERM) means "no external activity
      // known" — log once (bounded), never propagate (veto-only contract).
      noteSwallowed("activity:stat", e);
    }
    return st ? st.mtimeMs || 0 : 0;
  }

  _touchSharedActivity() {
    try {
      const f = this._activityFile();
      if (!f) return;
      const now = new Date();
      try {
        fs.utimesSync(f, now, now);
      } catch (e) {
        if (e && e.code === "ENOENT") fs.writeFileSync(f, "");
        else noteSwallowed("activity:utime", e);
      }
    } catch (e) {
      // activity is advisory: a silent miss only shortens OUR idle clock
      // (the owner's own idle semantics still apply) — say it once.
      noteSwallowed("activity:touch", e);
    }
  }

  /**
   * TRI-STATE probe — kept verbatim from the 11-12 engine-state work; it is
   * the classification layer, never an actor:
   *   "ok"      → something accepted a TCP connection on our port.
   *   "refused" → POSITIVE PROOF nothing is listening (ECONNREFUSED).
   *   "timeout" → UNKNOWN (loaded box / full backlog / dropping firewall).
   */
  _probe(timeoutMs = 8000) {
    return new Promise((resolve) => {
      const sock = new net.Socket();
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        try {
          sock.destroy();
        } catch (e) {
          noteSwallowed("probe:sock_destroy", e);
        }
        resolve(result);
      };
      sock.setTimeout(timeoutMs);
      sock.once("connect", () => done("ok"));
      sock.once("timeout", () => done("timeout"));
      sock.once("error", (e) => {
        done(e && e.code === "ECONNREFUSED" ? "refused" : "timeout");
      });
      try {
        sock.connect(this.port, "127.0.0.1");
      } catch (_) {
        done("timeout");
      }
    });
  }

  /** Boolean compatibility shim (callers/tests predate the tri-state probe). */
  async _healthCheck(timeoutMs = 8000) {
    return (await this._probe(timeoutMs)) === "ok";
  }

  /**
   * [2026-12-03] READINESS, distinct from liveness.
   *
   * `_healthCheck` only proves that something accepted a TCP connection. whisper-server opens the socket
   * before the model is fully resident, so a cold-starting peer looks "healthy" to us, we skip spawning,
   * and the user's first press is answered by a process that cannot serve yet — the "voice engine is
   * temporarily unavailable" report. Two agents booting together made it worse: each saw the other's socket,
   * both decided the port was taken, and both spawned anyway.
   *
   * Ready = the HTTP endpoint answers. Fall back to the TCP answer only when HTTP itself is unavailable, so
   * behaviour is never worse than before on an old build.
   */
  async _ready(timeoutMs = 4000) {
    const http = require("http");
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      const req = http.get({ host: "127.0.0.1", port: this.port, path: "/", timeout: timeoutMs }, (res) => {
        res.resume();
        done(true);
        req.destroy(); // idempotent: closing an already-closed request never throws
      });
      req.on("timeout", () => {
        req.destroy(); // idempotent: closing an already-closed request never throws
        done(false);
      });
      req.on("error", async () => {
        // No HTTP listener: either the socket is not open (refused → not ready) or the server is
        // mid-start. Distinguish with the tri-state probe so we never spawn on top of a live peer.
        done(await this._healthCheck(2000));
      });
    });
  }

  /**
   * Give an in-flight cold start time to finish before anyone decides to spawn a second server.
   * Bounded (SETTLE_MS) and only triggered when the port is OPEN but not READY — silence is not a peer.
   */
  async _settlePeer(maxMs = 8000, stepMs = 700) {
    if ((await this._probe(1200)) !== "ok") return false;
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (await this._ready(2500)) return true;
      await new Promise((r) => setTimeout(r, stepMs));
    }
    return false;
  }

  /**
   * Start-or-reuse, wrapped by the lifecycle as its spawn(). Returns a
   * handle: either our own child, or an EXTERNAL handle describing a
   * foreign server we proved serves the right model+threads (client mode —
   * we never kill what we don't own; the multi-instance contract).
   * Throws on failure so the lifecycle records FAILED (next press retries).
   */
  async _spawnOrReuse() {
    const opts = this._prewarmOpts || {};
    const modelPath = opts.modelPath;
    const threads = Number.isFinite(opts.threads) && opts.threads > 0 ? opts.threads : resolveWhisperThreads();

    // Reuse: someone's (possibly our previous process's) healthy server.
    if (await this._healthCheck(3000)) {
      const _expected = modelPath || null;
      if (!_expected || this._serverMatchesOpts(_expected, threads)) {
        this._refusals = 0;
        return { external: true, port: this.port, model: _expected || null };
      }
      // Squatter: port occupied by a server we can PROVE is worse (we hold
      // the expected model on disk). This is the only squatter kill path,
      // and it lives INSIDE a lifecycle start — never a side-channel kill.
      if (fs.existsSync(_expected)) {
        this._killPortOwner();
        await this._waitPortClosed(6000);
      } else {
        // Unknown foreign server, no proof — be a conservative client.
        this._refusals = 0;
        return { external: true, port: this.port, model: null, unverified: true };
      }
    }

    // [2026-12-03] A peer may be cold-starting on this exact port right now (two agents, same model).
    // Waiting for it to become READY is cheaper and correct; spawning a duplicate is what produced
    // "voice engine temporarily unavailable" on both sides.
    if (await this._settlePeer()) {
      this._refusals = 0;
      return { external: true, port: this.port, model: modelPath || null };
    }

    // [2026-12-21] cross-process spawn race guard (see _tryAcquireSpawnLock above):
    // if a peer is already spawning for this port, wait for its server instead of
    // spawning a duplicate.
    let _spawnLock = _tryAcquireSpawnLock(this.port);
    if (!_spawnLock) {
      for (let i = 0; i < 24; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (await this._ready(1500)) {
          this._refusals = 0;
          return { external: true, port: this.port, model: modelPath || null };
        }
        _spawnLock = _tryAcquireSpawnLock(this.port);
        if (_spawnLock) break;
      }
    }
    try {
      // We hold the lock — but a peer may have become ready while we waited.
      if (await this._healthCheck(2000)) {
        this._refusals = 0;
        return { external: true, port: this.port, model: modelPath || null };
      }
      // Spawn our own server and wait until the port answers.
      const child = await this._spawnServer({ ...opts, modelPath, threads });
      if (!child) {
        throw new Error("server binary missing (spawn returned null)");
      }
      const deadline = Date.now() + COLD_START_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        if (await this._ready(1500)) {
          this._refusals = 0;
          return child;
        }
        if (child.exitCode !== null) {
          // Port clash race (another instance won the bind) — reuse theirs.
          if (await this._healthCheck(2000)) {
            return { external: true, port: this.port, model: modelPath || null };
          }
          throw new Error("server child exited during startup");
        }
      }
      try {
        child.kill();
      } catch (e) {
        noteSwallowed("coldstart:kill", e);
      }
      throw new Error("server cold-start timeout (" + COLD_START_TIMEOUT_MS + "ms)");
    } finally {
      _releaseSpawnLock(_spawnLock);
    }
  }

  /**
   * The lifecycle's kill(). Owner-only by construction: an EXTERNAL handle
   * is never ours to kill (client mode). All stops funnel through here —
   * idle shutdown, zombie reclaim, app quit.
   */
  async _killEngine(handle, why) {
    if (!handle) return;
    if (handle.external) return; // never kill what we don't own
    try {
      handle.kill();
    } catch (e) {
      noteSwallowed("kill:" + why, e);
    }
  }

  /**
   * Ensure a server is reachable. Single-flight and idempotent BY
   * CONSTRUCTION (lifecycle.start()); true → caller may transcribe.
   */
  async ensureReady({ whisperBin, whisperDir, modelPath, threads }) {
    if (os.totalmem() < MIN_RAM_FOR_SERVER_BYTES) return false; // low-RAM gate
    this._applyPortForModel(modelPath);
    this._prewarmOpts = { whisperBin, whisperDir, modelPath, threads };
    if (this._lifecycle.isReady()) return true;
    const handle = await this._lifecycle.start("ensureReady");
    if (!handle) {
      this.lastError = this._lifecycle.lastError;
      return false;
    }
    // App-quit cleanup for a child we own (external handles skip).
    if (!handle.external) this._bindQuitCleanup(handle);
    return true;
  }

  /** Best-effort cleanup when this app quits (only for a child we own). */
  _bindQuitCleanup(child) {
    try {
      const { app } = require("electron");
      app.once("will-quit", () => {
        try {
          if (this._lifecycle && this._lifecycle.handle === child) child.kill();
        } catch (e) {
          noteSwallowed("quit:kill", e);
        }
      });
    } catch (e) {
      noteSwallowed("quit:bind", e);
    }
  }

  // ── sidecar reuse contract (unchanged) ────────────────────────────────

  // Single owners: sidecar read (was hand-copied at 2 sites) and JSON sidecar
  // parse (was hand-copied at 2 sites). Missing/unreadable -> ""; callers keep
  // their fail-closed contracts (false / respawn), never throw.
  _readSidecarRaw(expected) {
    try {
      const sidecar = expected + ".serving";
      return fs.existsSync(sidecar) ? fs.readFileSync(sidecar, "utf8").trim() : "";
    } catch (_) {
      return "";
    }
  }

  _serverServesModel(expected) {
    return this._sidecarModel(this._readSidecarRaw(expected)) === expected;
  }

  _sidecarJson(raw) {
    if (!raw || raw.charAt(0) !== "{") return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  _sidecarModel(raw) {
    if (raw && raw.charAt(0) !== "{") return raw; // legacy sidecar (model path only)
    return (this._sidecarJson(raw) || {}).model || "";
  }

  _sidecarThreads(raw) {
    const t = (this._sidecarJson(raw) || {}).threads;
    return Number.isFinite(t) ? t : null;
  }

  _serverMatchesOpts(expected, threads) {
    const raw = this._readSidecarRaw(expected);
    if (this._sidecarModel(raw) !== expected) return false;
    const want = Number.isFinite(threads) && threads > 0 ? threads : resolveWhisperThreads();
    const have = this._sidecarThreads(raw);
    if (have === null) return false; // legacy sidecar -> force one respawn
    return have === want;
  }

  /**
   * Poll until nothing is listening on our port (a killed squatter
   * releases the socket asynchronously; spawning too early loses the race).
   */
  _waitPortClosed(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const tryOnce = () => {
        const sock = new net.Socket();
        let done = false;
        const finish = (closed) => {
          if (done) return;
          done = true;
          try {
            sock.destroy();
          } catch (e) {
            noteSwallowed("waitport:sock_destroy", e);
          }
          if (closed || Date.now() > deadline) return resolve(closed);
          setTimeout(tryOnce, 300);
        };
        sock.setTimeout(800);
        sock.once("connect", () => finish(false));
        sock.once("error", () => finish(true));
        sock.once("timeout", () => finish(false));
        sock.connect(this.port, "127.0.0.1");
      };
      tryOnce();
    });
  }

  /** Kill whatever process owns our port (squatter) — platform parity. */
  _killPortOwner() {
    try {
      const cp = require("child_process");
      let out = "";
      if (process.platform === "win32") {
        out = cp
          .execSync(
            'powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ' +
              this.port +
              ' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess"',
            { timeout: 5000 },
          )
          .toString()
          .trim();
      } else {
        out = cp
          .execSync("lsof -nP -iTCP:" + this.port + " -sTCP:LISTEN -t", { timeout: 5000 })
          .toString()
          .trim();
      }
      for (const line of out.split(/\r?\n/)) {
        const pid = parseInt(line, 10);
        if (pid > 0) {
          try {
            process.kill(pid);
            this.lastError = "killed foreign server pid " + pid;
          } catch (e) {
            if (!e || e.code !== "ESRCH") throw e; // already-dead squatter is fine
          }
        }
      }
    } catch (e) {
      noteSwallowed("killport:owner", e);
    }
  }

  // ── ONE periodic pass ────────────────────────────────────────────────
  // Replaces: the idle kill timer, the re-arm watchdog's own probe,
  // watchdog's own probe, and the zombie restart logic. The lifecycle's
  // evaluate() is a PURE function of (timestamps, limits) — no actor may
  // "decide" to kill from one bad probe here. The only kill triggers are
  // evaluate().shouldShutdown (idle, refcount 0) and the positive-proof
  // zombie check below (ECONNREFUSED ×2 while we hold the handle).
  async _tick() {
    const lc = this._lifecycle;
    // 1) positive-proof zombie check (only when we believe we are healthy)
    if (lc.isReady() && lc.handle && !lc.handle.external) {
      const verdict = await this._probe(2000);
      if (verdict === "refused") {
        this._refusals += 1;
        if (this._refusals >= ZOMBIE_REFUSAL_THRESHOLD) {
          this.lastError = "ticker: port refused x" + this._refusals + " while child alive (zombie) — reclaiming";
          this._refusals = 0;
          await lc.stop("zombie_reclaim").catch((e) => noteSwallowed("tick:zombie_stop", e));
          await lc.start("zombie_rearm").catch((e) => noteSwallowed("tick:zombie_start", e));
          return;
        }
      } else if (verdict === "ok") {
        this._refusals = 0;
      }
      // verdict === "timeout": UNKNOWN — never evidence, never a kill (I1).
    }
    // 2) pure health/idle evaluation — the clock, not a probe, decides
    const v = lc.evaluate();
    if (v.shouldShutdown && lc.canStop()) {
      await lc.stop("idle_shutdown").catch((e) => noteSwallowed("tick:idle_stop", e));
    } else if (v.shouldRestart) {
      await lc.start("ticker_rearm:" + v.reason).catch((e) => noteSwallowed("tick:restart", e));
    }
    // 3) re-arm if we know how and the engine is down (idle-killed earlier)
    if (!lc.isAlive() && this._prewarmOpts && !v.shouldRestart) {
      await lc.start("ticker_rearm:idle").catch((e) => noteSwallowed("tick:rearm_idle", e));
    }
  }

  /**
   * Fire-and-forget warm-up. Never throws, never blocks a caller. The old
   * debounce stamps and single-flight promise are DELETED — lifecycle.start()
   * is idempotent (second call while alive returns the handle) which is the
   * same protection with zero extra state.
   */
  prewarm(opts) {
    if (!opts || !opts.whisperBin) return Promise.resolve(false);
    this._applyPortForModel(opts.modelPath);
    this._prewarmOpts = opts;
    if (os.totalmem() < MIN_RAM_FOR_SERVER_BYTES) return Promise.resolve(false);
    return this._lifecycle
      .start("prewarm")
      .then((h) => {
        if (h && !h.external) this._bindQuitCleanup(h);
        return Boolean(h);
      })
      .catch(() => false);
  }

  /** Start the ONE periodic pass. Idempotent. */
  startPrewarmWatchdog(opts) {
    if (opts && opts.whisperBin) this._prewarmOpts = opts;
    if (this._ticker) return;
    const TICK_MS = 5 * 60 * 1000;
    this._ticker = setInterval(() => {
      this._tick().catch((e) => noteSwallowed("ticker:tick", e));
    }, TICK_MS);
    if (this._ticker.unref) this._ticker.unref();
  }

  /** Stop the periodic pass (app shutdown / tests). */
  stopPrewarmWatchdog() {
    if (this._ticker) {
      clearInterval(this._ticker);
      this._ticker = null;
    }
  }

  /**
   * Transcribe a 16kHz mono WAV via the warm server.
   * Returns transcript string, or null on any failure (caller falls back).
   *
   * [MISSION-B ROOT FIX] One authority: acquire → infer → release. BUSY is
   * refcount > 0 (lifecycle.state === BUSY), never inferred from a probe
   * timeout. A fetch failure releases cleanly; only POSITIVE proof of death
   * (connection refused) stops the engine — and stop() is deferred while
   * refcount > 0, so an in-flight batch can never be killed by a probe.
   */
  async transcribe({ wavPath, lang, prompt }) {
    const lc = this._lifecycle;
    if (!lc.isReady()) {
      const handle = await lc.start("transcribe:ensure");
      if (!handle) {
        this.lastError = lc.lastError;
        return null;
      }
      if (!handle.external) this._bindQuitCleanup(handle);
    }
    const release = lc.acquire("transcribe");
    if (!release) {
      // Lost a race with a shutdown — honest busy verdict, kill nothing.
      this.lastError = "engine not ready at acquire (shutdown raced) — retry";
      return null;
    }
    // [HOST-SHARE] stamp the shared idle clock BEFORE the request (owner
    // and clients both pass here — clients' refcount is invisible to the
    // owner, this mtime is the one thing every instance CAN see).
    this._touchSharedActivity();
    try {
      const fd = new FormData();
      fd.append("file", new Blob([fs.readFileSync(wavPath)]), "audio.wav");
      fd.append("response_format", "json");
      fd.append("temperature", "0");
      fd.append("temperature_inc", "0.2");
      fd.append("language", lang || "auto");
      if (prompt) fd.append("prompt", prompt);
      const res = await fetch(`http://127.0.0.1:${this.port}/inference`, {
        method: "POST",
        body: fd,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.lastError = "server HTTP " + res.status;
        release("error");
        return null;
      }
      const j = await res.json();
      if (j && j.error) {
        this.lastError = "server " + String(j.error);
        release("error");
        return null;
      }
      const text = typeof j.text === "string" ? j.text : null;
      release(text === null ? "error" : "ok");
      return text;
    } catch (e) {
      this.lastError = e.message;
      release("error");
      // Positive proof only: connection refused while we believed we were
      // ready means the engine died — reclaim THROUGH the lifecycle (deferred
      // until this release, so any sibling batch finishes first).
      // [HOST-SHARE 2026-11-29] Node 24 fetch wraps socket errors as TypeError
      // "fetch failed" with the code on e.cause.code — the old message regex
      // never matched, so a client never reclaimed a dead shared server.
      const refused =
        e &&
        (e.code === "ECONNREFUSED" ||
          (e.cause && e.cause.code === "ECONNREFUSED") ||
          /ECONNREFUSED/i.test(String(e.message)));
      if (refused) {
        await lc.stop("engine_refused_reclaim").catch((e) => noteSwallowed("transcribe:refused_reclaim", e));
      }
      // A fetch timeout is UNKNOWN — busy, retry, kill nothing (I1).
      return null;
    }
  }

  // ── spawn (kept from the 11-06/11-07 hardening; injected into lifecycle) ──

  async _spawnServer({ whisperBin, whisperDir, modelPath, threads }) {
    const isWin = process.platform === "win32";
    const bin = isWin ? path.join(whisperDir, "whisper-server.exe") : path.join(whisperDir, "whisper-server");
    if (!fs.existsSync(bin)) return null;
    // [STT-OUTAGE 2026-11-06] never hardcode flags — probe the real binary
    // and pass only what it supports. -mc 0/-nc deliberately never emitted
    // (max-context 0 nullifies the per-request Cantonese prompt).
    let tuneArgs = [];
    try {
      tuneArgs = u05TuneArgs(await probeWhisperFlags(bin));
    } catch (e) {
      // A silent downgrade to legacy args is the exact outage class this file
      // documents — one bounded trail, then never again.
      noteSwallowed("flags:probe", e);
      tuneArgs = []; // conservative legacy args (always safe)
    }
    const _tt = Number.isFinite(threads) && threads > 0 ? threads : resolveWhisperThreads();
    try {
      // [SLOW-STT-2] JSON sidecar records model AND thread count so a stale
      // low-thread server can't "verify" and be reused forever.
      fs.writeFileSync(modelPath + ".serving", JSON.stringify({ model: modelPath, threads: _tt }));
    } catch (e) {
      // Advisory sidecar: a silent write failure can leave a stale low-thread
      // .serving reusable (the [SLOW-STT-2] outage class) — say it once.
      noteSwallowed("sidecar:write", e);
    }
    // [HOST-SHARE] bootstrap the shared activity clock so a just-spawned
    // shared server has a baseline (owner start = one legitimate activity).
    try {
      fs.writeFileSync(modelPath + ".activity", "");
    } catch (e) {
      // advisory only — clients/owner touches handle it from here; say it once.
      noteSwallowed("activity:bootstrap", e);
    }
    const child = spawn(bin, ["-m", modelPath, "--port", String(this.port), "-t", String(_tt), ...tuneArgs], {
      cwd: whisperDir,
      stdio: "ignore",
      detached: false,
      windowsHide: true,
      env: { ...process.env, DYLD_LIBRARY_PATH: whisperDir || process.env.DYLD_LIBRARY_PATH },
    });
    // W70: spawn failure must degrade, never crash the main process.
    child.once("error", (e) => {
      this.lastError = `server spawn failed: ${e && e.message ? e.message : e}`;
      if (this._lifecycle.handle === child) this._lifecycle.handle = null;
    });
    return child;
  }
}

// Single shared instance per process
const manager = new WhisperServerManager();
module.exports = {
  WhisperServerManager,
  resolveWhisperThreads,
  whisperServerManager: manager,
  // [2026-12-21] spawn-race lock helpers — exported for the race regression test
  __spawnLockFile: _spawnLockFile,
  __tryAcquireSpawnLock: _tryAcquireSpawnLock,
  __releaseSpawnLock: _releaseSpawnLock,
};
