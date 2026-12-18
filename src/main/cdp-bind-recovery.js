/**
 * cdp-bind-recovery.js — [P3-148 2026-11-01] the other half of the P3-68 story.
 *
 * Live incident (mini1 / GraceRoy, 2026-10-31T20:07:49Z):
 *   [InstanceLock] PID 68423 alive but not YOY — recycled PID, removing stale lock
 *   [DupMainGuard] port 9242 held by stale generation pids=[68423] — killing
 *   [DupMainGuard] SIGKILL escalation done for pids=[68423]
 * The guard did its job — but too late for the NEW generation's Chromium: the
 * DevTools HTTP server had already tried to bind 9242 while the stale process
 * still held it. Chromium does NOT retry that bind (it logs `bind() failed:
 * Address already in use (48)` and continues headless). Result: the process lives,
 * webhook + TTS + turns work, but CDP answers 000 forever — every CDP-based
 * health check, screenshot lane and HQ tool goes blind until a human kickstarts.
 * Only a fresh process fixes it (the bind is decided once, at startup).
 *
 * WHAT THIS DOES: after DupMainGuard settles, if it actually retired a stale
 * generation AND our debug port never comes up, relaunch the app ONCE (with a
 * marker argv so a pathological loop is impossible). That turns "silently blind
 * until noticed" into "one extra boot ~15s, CDP healthy".
 *
 * WHAT THIS DOES NOT DO: it never relaunches when no stale generation was killed
 * (so healthy boots, port-less boots, and every non-CD-p deployments are untouched),
 * it never retries more than once, and every error path fails open (boot continues).
 */

const net = require("net");
const { debugPortFromArgv } = require("./duplicate-main-guard");

/** argv marker: proves this process is already the relaunch attempt. */
const MARKER = "--cdp-recovery-attempted";

const DEFAULT_ATTEMPTS = 6;
const DEFAULT_INTERVAL_MS = 500;

function hasRecoveryMarker(argv) {
  return Array.isArray(argv) && argv.includes(MARKER);
}

/**
 * Is something LISTENing on 127.0.0.1:port right now?
 * @returns {Promise<boolean>} false on timeout / error / refusal (never throws).
 */
function probePort(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => finish(false));
    s.once("connect", () => finish(true));
    s.once("error", () => finish(false));
  });
}

/** How many pids did the duplicate-generation guard actually retire this boot? */
function killedCount(guardResult) {
  if (!guardResult || !Array.isArray(guardResult.killed)) return 0;
  return guardResult.killed.filter((p) => Number.isInteger(p) && p > 0).length;
}

/** THE poll owner — both recovery wait phases were this loop hand-written twice. Pinned: probe first, sleep only between probes. */
async function pollUntil(want, { attempts, intervalMs }) {
  for (let i = 0; i < attempts; i++) {
    if (await want()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/**
 * Pure decision + action. All side effects are injected so this stays testable
 * without Electron and without real sockets.
 *
 * @param {object} opts
 * @param {string[]} opts.argv            process.argv
 * @param {object|null} opts.guardResult  result of guardDuplicateMain()
 * @param {(port:number)=>Promise<boolean>} [opts.probe]
 * @param {(marker:string)=>void} [opts.relaunch]
 * @param {(code:number)=>void} [opts.exit]
 * @param {(msg:string)=>void} [opts.log]
 * @param {number} [opts.attempts]
 * @param {number} [opts.intervalMs]
 * @returns {Promise<{action:"skipped"|"healthy"|"relaunched", reason:string, port:number|null}>}
 */
async function recoverDevtoolsPort(opts = {}) {
  const {
    argv = [],
    guardResult = null,
    probe = probePort,
    relaunch = null,
    exit = null,
    log = () => {},
    attempts = DEFAULT_ATTEMPTS,
    intervalMs = DEFAULT_INTERVAL_MS,
  } = opts;

  const port = debugPortFromArgv(argv);
  if (!port) return { action: "skipped", reason: "no-debug-port", port: null };
  if (hasRecoveryMarker(argv)) {
    return { action: "skipped", reason: "already-attempted", port };
  }
  const killed = killedCount(guardResult);
  if (killed === 0) {
    return { action: "skipped", reason: "no-stale-generation", port };
  }
  if (typeof relaunch !== "function" || typeof exit !== "function") {
    // Fail-open: without both seams we can only report, never act.
    return { action: "skipped", reason: "no-relaunch-seam", port };
  }

  // Phase 1 — wait for the retired generation to release the socket.
  // A stale main can survive its SIGTERM for a few seconds (swap pressure is the
  // reason it was stale in the first place); a false "still held" answer here is
  // harmless (we simply do not act), so wait rather than guess.
  const cleared = await pollUntil(() => probe(port).then((ok) => !ok), { attempts, intervalMs });
  if (!cleared) {
    // Something still owns the port after the guard's SIGKILL escalation. That is
    // a different problem (and possibly our own working debug server) — do not relaunch.
    log(`[P3-148] CDP port ${port} still held after DuplicateMainGuard killed [${killed}] — not relaunching`);
    return { action: "skipped", reason: "port-still-held", port };
  }

  // Phase 2 — give our own instance a chance to be the listener. Chromium binds at
  // startup, so this normally never comes true after a stale-generation boot; it is
  // here so a working debug server can never be thrown away on a race.
  if (await pollUntil(() => probe(port), { attempts: 3, intervalMs }))
    return { action: "healthy", reason: "port-listening", port };

  log(
    `[P3-148] CDP port ${port} never came up after retiring ${killed} stale generation(s) — ` +
      `Chromium will not retry the bind, relaunching once (${MARKER})`,
  );
  try {
    relaunch(MARKER);
    exit(0);
  } catch (e) {
    // Fail-open: a relaunch that throws must not take the (working) app down with it.
    log(`[P3-148] relaunch failed (fail-open): ${(e && e.message) || e}`);
    return { action: "skipped", reason: "relaunch-failed", port };
  }
  return { action: "relaunched", reason: "cdp-dead", port };
}

/** Wait for the guard promise without ever blocking boot on it. */
async function settleGuard(promise, timeoutMs = 12000) {
  if (!promise || typeof promise.then !== "function") return null;
  // [W1110-CDP-SETTLE 2026-11-10] settle-once + clearTimeout + unref.
  // The 12s guard timer used to be armed and then simply abandoned: a guard
  // that settles in ~20ms (the normal case) still left a live timer behind,
  // and no unref meant a script/test process could be held open for the full
  // 12s window. Bind the handle, unref it, and release it exactly once in
  // `finally` so whichever side of the race loses can never linger.
  let _settleTimer = null;
  const timeout = new Promise((resolve) => {
    _settleTimer = setTimeout(() => resolve(null), timeoutMs);
    if (_settleTimer && typeof _settleTimer.unref === "function") _settleTimer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (_e) {
    return null; // guard is fail-open; a rejected guard is "no verdict"
  } finally {
    if (_settleTimer !== null) {
      clearTimeout(_settleTimer);
      _settleTimer = null;
    }
  }
}

/**
 * Electron factory used from the whenReady orchestrator.
 * @returns {()=>Promise<boolean>} true when this boot is being replaced by a relaunch
 */
function createWhenreadyCdpRecovery(ctx = {}) {
  const { app, argv = process.argv, probe, logger = console } = ctx;
  return async function recoverCdpAfterDuplicateGuard() {
    try {
      const guardResult = await settleGuard(ctx.guardPromise);
      const result = await recoverDevtoolsPort({
        argv,
        guardResult,
        probe,
        relaunch: (marker) => app.relaunch({ args: argv.slice(1).concat(marker) }),
        exit: (code) => app.exit(code),
        log: (m) => logger.log(m),
      });
      return result.action === "relaunched";
    } catch (e) {
      // Fail-open: recovery must never be able to brick booting.
      logger.warn(`[P3-148] CDP bind recovery failed (fail-open): ${(e && e.message) || e}`);
      return false;
    }
  };
}

module.exports = {
  MARKER,
  hasRecoveryMarker,
  probePort,
  killedCount,
  recoverDevtoolsPort,
  pollUntil,
  settleGuard,
  createWhenreadyCdpRecovery,
};
