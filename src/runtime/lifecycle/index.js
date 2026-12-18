/**
 * YOY LifecycleManager — Phase 1
 *
 * On-demand process lifecycle for all local AI runtimes and resource-heavy tools.
 *
 * Supported local AI runtimes (Phase 1):
 *   ollama    — fully managed (spawn / health / idle-stop / watchdog)
 *   lmstudio  — managed via `lms server start` CLI if installed, else detect-only
 *   jan       — detect-only (GUI app, no headless CLI yet)
 *   llamacpp  — detect-only (developer tool, port varies)
 *   comfyui   — detect-only (Phase 2 will add installer + managed start)
 *
 * PIN vs ON-DEMAND:
 *   Pinned    — user set this runtime as their default AI provider.
 *               Always on. No idle timer. Watchdog restarts if it crashes.
 *   On-demand — fallback / secondary. Starts when needed, stops after idle.
 *
 * Usage:
 *   const lifecycle = require('../lifecycle');
 *   const lc = await lifecycle.ensure('ollama');
 *   if (!lc.ready) return { error: lc.error };
 *   lifecycle.use('ollama');  // reset idle timer after each call
 *
 * Config-driven pinning (call on startup + every config change):
 *   lifecycle.updateFromConfig(config);
 */

const { spawn } = require("child_process");
const path = require("path");
const os = require("os");
const logger = require("../logger.js");
const { sleep: _sleep } = require("../util/sleep"); // single owner (was a 3-file dup family)

// ── Kill-failure observability (W1110-A134) ─────────────────────────────────
// proc.kill() throws ESRCH / EINVAL / EPERM for reasons that matter, and every
// kill site below used to swallow it. The dangerous part is not the throw — it
// is what the caller does next: it clears the slot unconditionally. A process
// that refuses to die therefore becomes an untracked orphan that still holds
// its port, while the watchdog believes it is stopped and spawns a duplicate.
// Module-scope (not per-instance) so a repeating failure warns exactly once per
// process instead of once per stop cycle.
let startupKillFailures = 0; // half-started process survived timeout cleanup
let termKillFailures = 0; // SIGTERM refused, escalating to SIGKILL
let hardKillFailures = 0; // SIGKILL refused → slot dropped, no handle left

// ── State machine ────────────────────────────────────────────────────────────
const S = { STOPPED: "stopped", STARTING: "starting", READY: "ready", STOPPING: "stopping" };

// ── All local AI runtime / tool names this manager understands ───────────────
const LOCAL_AI_PROVIDERS = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);

// ── Per-tool static config ───────────────────────────────────────────────────
function _buildConfigs() {
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";

  // LM Studio CLI paths (check at runtime)
  const lmsPaths = isMac
    ? ["/usr/local/bin/lms", `${os.homedir()}/.lmstudio/bin/lms`]
    : isWin
      ? [`${os.homedir()}\\AppData\\Local\\LM-Studio\\lms.exe`]
      : ["/usr/bin/lms", `${os.homedir()}/.lmstudio/bin/lms`];

  return {
    // ── Local AI runtimes ──────────────────────────────────────────────────
    ollama: {
      displayName: "Ollama",
      startCmd: isWin ? ["ollama.exe", "serve"] : ["ollama", "serve"],
      healthUrl: "http://localhost:11434/",
      port: 11434,
      startupTimeout: 15_000,
      idleTimeout: 30 * 60_000, // 30 min when on-demand
      managed: true,
    },
    lmstudio: {
      displayName: "LM Studio",
      // Resolved at start time by _resolveLmsCmd()
      startCmdPaths: lmsPaths,
      startCmdArgs: ["server", "start"],
      healthUrl: "http://localhost:1234/v1/models",
      port: 1234,
      startupTimeout: 20_000,
      idleTimeout: 30 * 60_000,
      managed: "conditional", // only if lms CLI found
    },
    jan: {
      displayName: "Jan",
      startCmd: null, // GUI app only for now
      healthUrl: "http://localhost:1337/v1/models",
      port: 1337,
      startupTimeout: 30_000,
      idleTimeout: 30 * 60_000,
      managed: false, // Phase 2: detect lms-equivalent for Jan
    },
    llamacpp: {
      displayName: "llama.cpp",
      startCmd: null, // developer tool — too many config variants
      healthUrl: null, // port varies — resolved from config
      port: 8080,
      startupTimeout: 30_000,
      idleTimeout: 30 * 60_000,
      managed: false,
    },
    // ── Other tools ────────────────────────────────────────────────────────
    comfyui: {
      displayName: "ComfyUI",
      startCmd: null, // Phase 2: installer provides path
      healthUrl: null, // resolved from user config at call time
      port: 8188,
      startupTimeout: 90_000,
      idleTimeout: 5 * 60_000, // 5 min — VRAM heavy
      managed: false,
    },
  };
}

// ── LifecycleManager ─────────────────────────────────────────────────────────
class LifecycleManager {
  constructor() {
    this._cfg = _buildConfigs();
    this._state = {}; // name → S.*
    this._procs = {}; // name → ChildProcess | null
    this._timers = {}; // name → setTimeout ref
    this._pending = {}; // name → Promise (dedup concurrent ensure())
    this._external = {}; // name → true if process was already up when we checked
    this._pinned = {}; // name → true if user set as default (always-on)
    // name → { code?, exitCode?, stderr? } — WHAT killed the last start attempt.
    // Kept because the remedy we print must follow the cause: EADDRINUSE is a
    // port collision, never an install problem.
    this._startErr = {};

    for (const name of Object.keys(this._cfg)) {
      this._state[name] = S.STOPPED;
    }
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Ensure a tool is running and healthy.
   * opts.healthUrl — override the static config healthUrl (used for comfyui / llamacpp)
   *
   * Returns { ready: true }
   *      or { ready: false, error: string, notInstalled?: true }
   */
  async ensure(name, opts = {}) {
    const cfg = this._cfg[name];
    if (!cfg) return { ready: false, error: `[Lifecycle] Unknown tool: ${name}` };

    const healthUrl = opts.healthUrl || cfg.healthUrl;

    // ── Already READY → quick ping + reset idle ───────────────────────────
    if (this._state[name] === S.READY) {
      if (await this._ping(healthUrl)) {
        this._resetIdle(name);
        return { ready: true };
      }
      // Died without telling us
      logger.debug(`[Lifecycle] ${name}: was READY but no longer responding — will restart`);
      this._state[name] = S.STOPPED;
      this._procs[name] = null;
    }

    // ── Already STARTING → share the existing promise ─────────────────────
    if (this._state[name] === S.STARTING && this._pending[name]) {
      logger.debug(`[Lifecycle] ${name}: startup in progress — joining`);
      return this._pending[name];
    }

    // ── Kick off startup ──────────────────────────────────────────────────
    this._pending[name] = this._start(name, cfg, healthUrl);
    return this._pending[name];
  }

  /**
   * Reset idle timer after a successful tool operation.
   * Pinned tools ignore this (they have no idle timer).
   */
  use(name) {
    if (this._state[name] === S.READY) this._resetIdle(name);
  }

  /**
   * Pin or unpin a tool.
   * Pinned = user's default provider → always-on + watchdog restart.
   * Unpinned = on-demand → idle timer.
   *
   * Pinning a running tool: clears its idle timer immediately.
   * Unpinning a running tool: starts its idle timer.
   */
  pin(name, shouldPin) {
    const was = !!this._pinned[name];
    this._pinned[name] = !!shouldPin;

    if (was === !!shouldPin) return; // no change

    if (shouldPin) {
      // Clear any existing idle timer — this tool stays up now
      clearTimeout(this._timers[name]);
      this._timers[name] = null;
      logger.debug(`[Lifecycle] ${name}: PINNED (always-on as default provider)`);
      // If not running, start it now
      if (this._state[name] === S.STOPPED) {
        this.ensure(name).catch((e) => console.warn(`[Lifecycle] Pin-start ${name} failed:`, e.message));
      }
    } else {
      logger.debug(`[Lifecycle] ${name}: un-pinned (back to on-demand)`);
      // If currently running, start the idle timer
      if (this._state[name] === S.READY) this._resetIdle(name);
    }
  }

  /**
   * Read config and update pins.
   * Call on app startup and whenever the user changes settings.
   *
   * Pin rule: if a local AI runtime is the user's EXPLICITLY configured
   * first provider (not just the silent fallback), it is pinned.
   * The implicit Ollama fallback (no entry in apiKeys) is NOT pinned.
   */
  updateFromConfig(config = {}) {
    const apiKeys = config.apiKeys || [];
    const routing = config.routing || {};

    // Unpin all local AI runtimes first
    for (const name of LOCAL_AI_PROVIDERS) this._pinned[name] = false;

    // Determine default from routing.task1 ("ollama:0", "lmstudio:0", etc.)
    const task1 = routing.task1 || "";
    const routedProvider = task1.split(":")[0];

    if (LOCAL_AI_PROVIDERS.has(routedProvider)) {
      this.pin(routedProvider, true);
      return;
    }

    // Fall back to checking apiKeys[0]
    if (apiKeys.length > 0 && LOCAL_AI_PROVIDERS.has(apiKeys[0]?.provider)) {
      this.pin(apiKeys[0].provider, true);
    }
    // Otherwise — no local AI is default, all run on-demand (no pin changes needed)
  }

  /** Status snapshot. */
  status(name) {
    return {
      name,
      state: this._state[name] || S.STOPPED,
      ready: this._state[name] === S.READY,
      pinned: !!this._pinned[name],
      external: !!this._external[name],
    };
  }

  /** Stop all managed tools (call on app quit). */
  async stopAll() {
    await Promise.all(Object.keys(this._cfg).map((n) => this._stop(n, true)));
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  async _start(name, cfg, healthUrl) {
    this._state[name] = S.STARTING;
    this._startErr[name] = null; // evidence is per-attempt, never inherited
    const t0 = Date.now();

    try {
      // ── Already running externally? ──────────────────────────────────────
      if (await this._ping(healthUrl)) {
        logger.debug(`[Lifecycle] ${name}: already running externally ✅`);
        this._state[name] = S.READY;
        this._external[name] = true;
        this._resetIdle(name);
        return { ready: true, external: true };
      }

      // ── Can we manage it? ────────────────────────────────────────────────
      const startCmd = this._resolveStartCmd(name, cfg);
      if (!startCmd) {
        this._state[name] = S.STOPPED;
        // "No start command" is NOT the same claim as "not installed". Every
        // detect-only tool (comfyui / llamacpp / jan) lands here unconditionally,
        // and lmstudio lands here whenever the lms CLI is merely absent — so a
        // port already held by another process used to be reported as a missing
        // install, which no reinstall can ever fix. Probe first, then speak.
        if (await this._portInUse(cfg.port)) {
          return _startupFailureMsg(name, cfg, { portOccupied: true });
        }
        return { ready: false, notInstalled: true, error: _notInstalledMsg(name, cfg) };
      }

      // ── Spawn ────────────────────────────────────────────────────────────
      logger.debug(`[Lifecycle] Starting ${cfg.displayName}...`);
      const [cmd, ...args] = startCmd;
      const proc = spawn(cmd, args, {
        detached: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true, // suppress console flash when spawning ollama/lms on win32
      });

      this._procs[name] = proc;
      this._external[name] = false;

      proc.stdout?.on("data", (d) => logger.debug(`[${name}] ${d.toString().trimEnd()}`));

      // stderr is the only place a child reports a bind collision ("address
      // already in use") — spawn() succeeds and the exit code alone is ambiguous.
      let stderrTail = "";
      proc.stderr?.on("data", (d) => {
        const chunk = d.toString();
        logger.debug(`[${name}] ${chunk.trimEnd()}`);
        stderrTail = (stderrTail + chunk).slice(-2_000);
        this._startErr[name] = { ...(this._startErr[name] || {}), stderr: stderrTail };
      });

      proc.on("error", (err) => {
        console.warn(`[Lifecycle] ${name} spawn error: ${err.message}`);
        this._startErr[name] = { ...(this._startErr[name] || {}), code: err.code || null, message: err.message };
        this._state[name] = S.STOPPED;
        this._procs[name] = null;
      });

      proc.on("exit", (code) => {
        const wasStopping = this._state[name] === S.STOPPING;
        if (!wasStopping) {
          this._startErr[name] = { ...(this._startErr[name] || {}), exitCode: code };
        }
        this._state[name] = S.STOPPED;
        this._procs[name] = null;
        clearTimeout(this._timers[name]);

        if (!wasStopping) {
          logger.debug(`[Lifecycle] ${name} exited unexpectedly (code ${code})`);
          // Watchdog: pinned tools get auto-restarted
          if (this._pinned[name]) {
            logger.debug(`[Lifecycle] ${name} is pinned — restarting in 3s...`);
            setTimeout(() => {
              if (this._pinned[name]) {
                this.ensure(name).catch((e) => console.warn(`[Lifecycle] Watchdog restart ${name} failed:`, e.message));
              }
            }, 3_000);
          }
        }
      });

      // ── Wait for health check ────────────────────────────────────────────
      const deadline = Date.now() + cfg.startupTimeout;
      while (Date.now() < deadline) {
        await _sleep(800);
        if (this._state[name] === S.STOPPED) {
          // The process is gone — ask WHY before writing the remedy. A child that
          // died of EADDRINUSE was always installed; it just lost the port.
          return _startupFailureMsg(name, cfg, await this._failureEvidence(name, cfg));
        }
        if (await this._ping(healthUrl)) {
          const ms = Date.now() - t0;
          logger.debug(`[Lifecycle] ${cfg.displayName} ready ✅ (${ms}ms)`);
          this._state[name] = S.READY;
          this._resetIdle(name);
          return { ready: true };
        }
      }

      // ── Timed out ────────────────────────────────────────────────────────
      console.warn(`[Lifecycle] ${name} startup timed out after ${cfg.startupTimeout / 1000}s`);
      try {
        this._procs[name]?.kill();
      } catch {
        // The half-started process refused to die. We drop the handle two lines
        // below, so it may keep running as an orphan on cfg.port and the next
        // ensure() will spawn a duplicate that collides with it.
        startupKillFailures += 1;
        if (startupKillFailures === 1) {
          console.warn(
            `[Lifecycle] ${name}: timed-out process could not be killed ` +
              `(port ${cfg.port ?? "unknown"}) — it may survive as an orphan and collide ` +
              `with the next start attempt.`,
          );
        }
      }
      this._state[name] = S.STOPPED;
      this._procs[name] = null;
      return _startupFailureMsg(name, cfg, {
        ...(await this._failureEvidence(name, cfg)),
        timedOut: true,
      });
    } finally {
      this._pending[name] = null;
    }
  }

  async _stop(name, force = false) {
    clearTimeout(this._timers[name]);
    this._timers[name] = null;

    // Don't kill externally-started tools (unless force=true on app quit)
    if (this._external[name] && !force) return;

    const proc = this._procs[name];
    if (!proc || this._state[name] === S.STOPPED) return;

    logger.debug(`[Lifecycle] Stopping ${name}...`);
    this._state[name] = S.STOPPING;

    try {
      proc.kill("SIGTERM");
    } catch {
      // Graceful signal refused — the 4s grace window below is pointless, and
      // the pid may already belong to something else.
      termKillFailures += 1;
      if (termKillFailures === 1) {
        logger.warn(`[Lifecycle] ${name}: SIGTERM failed — escalating straight to SIGKILL.`);
      }
    }
    await _sleep(4_000);
    if (this._procs[name]) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Worst case: the hard kill was refused too. The slot is cleared a few
        // lines below, so this process keeps running with no handle left to
        // retry with — unreachable, port held, watchdog none the wiser.
        hardKillFailures += 1;
        if (hardKillFailures === 1) {
          console.warn(
            `[Lifecycle] ${name}: SIGKILL failed — the process survives with no tracked ` +
              `handle (orphan). Its port stays occupied until it exits on its own.`,
          );
        }
      }
    }

    // Only clear the slot we were asked to stop: ensure() can start a fresh
    // process during the 4s shutdown wait, and nulling it here would orphan it.
    if (this._procs[name] === proc) {
      this._state[name] = S.STOPPED;
      this._procs[name] = null;
    }
    this._external[name] = false;
  }

  _resetIdle(name) {
    // Pinned tools never idle out
    if (this._pinned[name]) return;

    const cfg = this._cfg[name];
    if (!cfg?.idleTimeout || this._external[name]) return;

    clearTimeout(this._timers[name]);
    const t = setTimeout(() => {
      logger.debug(`[Lifecycle] ${name}: idle timeout — stopping`);
      this._stop(name);
    }, cfg.idleTimeout);
    if (t?.unref) t.unref();
    this._timers[name] = t;
  }

  /** Resolve start command, handling 'conditional' managed tools. */
  _resolveStartCmd(name, cfg) {
    if (!cfg.managed) return null; // detect-only

    if (cfg.managed === "conditional") {
      // Find the first existing binary from the paths list
      const fs = require("fs");
      for (const p of cfg.startCmdPaths || []) {
        if (fs.existsSync(p)) {
          return [p, ...(cfg.startCmdArgs || [])];
        }
      }
      return null; // CLI not found — detect-only fallback
    }

    return cfg.startCmd; // fully managed
  }

  /**
   * Is something ALREADY listening on this port?
   * A held port is the single most common reason a local AI runtime "fails to
   * start", and it is invisible to a health ping when the incumbent answers a
   * different path (or rejects). Injectable: tests override this on the instance.
   */
  async _portInUse(port) {
    if (!port) return false;
    const net = require("net");
    return new Promise((resolve) => {
      let settled = false;
      let sock = null;
      const done = (value) => {
        if (settled) return;
        settled = true;
        try {
          sock?.destroy();
        } catch {
          // Socket already released by the peer — nothing left to close, but
          // the handle must not stay reachable from this closure.
          sock = null;
        }
        resolve(value);
      };
      try {
        sock = net.connect({ host: "127.0.0.1", port });
      } catch {
        return done(false);
      }
      sock.setTimeout(700, () => done(false));
      sock.once("connect", () => done(true));
      sock.once("error", () => done(false));
    });
  }

  /** Everything we know about why the last start attempt died. */
  async _failureEvidence(name, cfg) {
    const rec = this._startErr[name] || {};
    const stderr = rec.stderr || "";
    const collisionFromStderr = /EADDRINUSE|address already in use|only one usage of each socket address/i.test(stderr);
    const portOccupied = collisionFromStderr ? true : await this._portInUse(cfg?.port);
    return { ...rec, portOccupied };
  }

  async _ping(url) {
    if (!url) return false;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Turn startup-failure EVIDENCE into an honest message. Pure — no I/O, no
 * process state, so the copy contract is testable without a real bind race.
 *
 * Rule: the remedy must follow the cause.
 *   ENOENT            → the binary really is missing → install advice is honest.
 *   EADDRINUSE / held → name the PORT and say what occupies it. Advising an
 *                       install here sends the user to reinstall a working app
 *                       while the real blocker keeps the socket.
 *   timeout           → still loading, or the port is blocked. Not an install.
 *   unknown exit      → say so, name the port, point at the app's own logs.
 *
 * @returns {{ready:false, error:string, notInstalled?:true}}
 */
function _startupFailureMsg(name, cfg, evidence = {}) {
  const display = cfg?.displayName || name;
  const port = evidence.port ?? cfg?.port ?? null;
  const where = port ? `port ${port}` : "its port";

  // A genuinely absent binary is the only honest reason to advise an install.
  if (evidence.code === "ENOENT") {
    return { ready: false, notInstalled: true, error: _notInstalledMsg(name, cfg) };
  }

  // Port collision: our process lost the race for the socket.
  if (evidence.code === "EADDRINUSE" || evidence.portOccupied === true) {
    return {
      ready: false,
      error:
        `${display} could not start because ${where} is already in use by another program. ` +
        `Quit whatever is using ${where} (or point ${display} at a different port), then try again.`,
    };
  }

  if (evidence.timedOut) {
    return {
      ready: false,
      error:
        `${display} did not start within ${(cfg?.startupTimeout || 0) / 1000}s. ` +
        `It may still be loading, or ${where} may be held by another program — ` +
        `check ${display}'s window for errors, then try again.`,
    };
  }

  return {
    ready: false,
    error:
      `${display} exited during startup (code ${evidence.exitCode ?? "unknown"}) before it was ` +
      `healthy on ${where}. Check ${display}'s own logs — ${where} may be held by another program.`,
  };
}

function _notInstalledMsg(name, cfg) {
  const msgs = {
    ollama: [
      "Ollama is not installed.",
      "Download it free from ollama.com — it takes 2 minutes.",
      "After installing, YOY will auto-detect it.",
    ].join(" "),
    lmstudio: [
      "LM Studio is not running or the LM Studio CLI (lms) is not installed.",
      "Open LM Studio and start the Local Server from the server tab.",
      "YOY will then connect to it automatically.",
    ].join(" "),
    jan: ["Jan is not running.", "Open Jan and make sure the local API server is enabled (Settings → Advanced)."].join(
      " ",
    ),
    llamacpp: [
      "llama.cpp server is not running on the expected port.",
      "Start it with: ./server -m your-model.gguf --port 8080",
    ].join(" "),
    comfyui: [
      "ComfyUI is not installed yet.",
      "Auto-install is coming in a future YOY update.",
      "For now, add an OpenAI or Together AI key in Skills → Image Generation for cloud image generation.",
    ].join(" "),
  };
  return msgs[name] || `${cfg?.displayName || name} is not installed or not running.`;
}

// ── Singleton export ─────────────────────────────────────────────────────────
const instance = new LifecycleManager();

module.exports = instance;
module.exports.LOCAL_AI_PROVIDERS = LOCAL_AI_PROVIDERS;
module.exports._startupFailureMsg = _startupFailureMsg; // pure — copy contract pins here
