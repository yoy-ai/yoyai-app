/**
 * cdp-blind-watch.js — [2026-11-02] the gap P3-148 left open.
 *
 * P3-148 (src/main/cdp-bind-recovery.js) relaunches ONCE when DuplicateMainGuard
 * retired a stale generation that was holding our --remote-debugging-port. That is
 * only one of the ways Chromium can fail its one-shot DevTools bind: a transient
 * bind failure on a FRESH boot (loaded machine, half-closed socket left by a
 * previous tree-kill, another process grabbing the port first) produces exactly the
 * same outcome and gets no cure at all.
 *
 * Live evidence (2026-11-02, Windows fleet): HugoDay pid 632 and GraceRoy pid 14892
 * both started with --remote-debugging-port in argv, both ports were completely free
 * (netstat: zero sockets), and both apps ran BLIND for 6.5 hours — CDP 000 on every
 * health check, screenshot lane and browser tool, while the watchdog kept resetting
 * its NO-CDP counter because the process was alive and logging. Nothing in the app
 * knew, and nothing would fix it short of a human restart.
 *
 * WHAT THIS DOES: after boot, watch the debug port for a bounded window. If a port
 * was requested and nothing ever listens, log loudly and relaunch the app ONCE with
 * a marker argv so a pathological loop is impossible (the relaunch attempt starts
 * with the marker, so its own watch exits immediately).
 *
 * WHAT THIS DOES NOT DO: it never acts when no --remote-debugging-port was requested
 * (standard product and port-less deployments are untouched), it never retries more
 * than once per launch chain, YOY_CDP_BLIND_RELAUNCH=0 is an escape hatch, and every
 * error path fails open — the watch can never brick a boot.
 */

const { debugPortFromArgv } = require("./duplicate-main-guard");
const { probePort, hasRecoveryMarker, pollUntil } = require("./cdp-bind-recovery");

/** argv marker: proves this process is already the blind-watch relaunch attempt. */
const MARKER = "--cdp-blind-watch-attempted";

// 40 x 500ms = 20s: long enough for a loaded boot to bring Chromium's DevTools
// server up (it binds during browser-process init, well before whenReady finishes),
// short enough that a blind fleet is noticed inside a coffee break.
const DEFAULT_ATTEMPTS = 40;
const DEFAULT_INTERVAL_MS = 500;

function hasBlindWatchMarker(argv) {
  return Array.isArray(argv) && argv.includes(MARKER);
}

/**
 * Pure decision + action; every side effect is injected so this is testable without
 * Electron and without real sockets.
 *
 * @param {object} opts
 * @param {string[]} [opts.argv]
 * @param {(port:number, timeoutMs?:number)=>Promise<boolean>} [opts.probe]
 * @param {(marker:string)=>void} [opts.relaunch]
 * @param {(code:number)=>void} [opts.exit]
 * @param {(msg:string)=>void} [opts.log]
 * @param {number} [opts.attempts]
 * @param {number} [opts.intervalMs]
 * @param {boolean} [opts.enabled]
 * @returns {Promise<{action:"skipped"|"healthy"|"relaunched", reason:string, port:number|null}>}
 */
async function watchBlindCdp(opts = {}) {
  const {
    argv = [],
    probe = probePort,
    relaunch = null,
    exit = null,
    log = () => {},
    attempts = DEFAULT_ATTEMPTS,
    intervalMs = DEFAULT_INTERVAL_MS,
    enabled = true,
  } = opts;

  if (!enabled) return { action: "skipped", reason: "disabled", port: null };
  const port = debugPortFromArgv(argv);
  if (!port) return { action: "skipped", reason: "no-debug-port", port: null };
  if (hasBlindWatchMarker(argv) || hasRecoveryMarker(argv)) {
    // P3-148's relaunch already proves this launch chain used its one free boot.
    return { action: "skipped", reason: "already-attempted", port };
  }
  if (typeof probe !== "function") return { action: "skipped", reason: "no-probe-seam", port };

  // pollUntil (cdp-bind-recovery) is the poll owner — probe first, sleep between probes.
  if (await pollUntil(() => probe(port), { attempts, intervalMs })) {
    return { action: "healthy", reason: "port-listening", port };
  }

  log(
    `[CDP-BLIND] DevTools port ${port} never listened in ${Math.round((attempts * intervalMs) / 1000)}s ` +
      `after boot — Chromium does not retry the bind, so this instance is blind (CDP 000). Relaunching once (${MARKER})`,
  );

  if (typeof relaunch !== "function" || typeof exit !== "function") {
    // Fail-open: without both seams we can only report, never act.
    return { action: "skipped", reason: "no-relaunch-seam", port };
  }
  try {
    relaunch(MARKER);
    exit(0);
  } catch (e) {
    log(`[CDP-BLIND] relaunch failed (fail-open): ${(e && e.message) || e}`);
    return { action: "skipped", reason: "relaunch-failed", port };
  }
  return { action: "relaunched", reason: "cdp-never-bound", port };
}

/**
 * Electron factory used from the whenReady orchestrator. The returned function is
 * fire-and-forget: boot must never wait on a diagnostic.
 * @returns {()=>void}
 */
function createWhenreadyBlindWatch(ctx = {}) {
  const { app, argv = process.argv, probe, logger = console, env = process.env } = ctx;
  return function startBlindWatch() {
    try {
      watchBlindCdp({
        argv,
        probe: probe || probePort,
        relaunch: (marker) => app.relaunch({ args: argv.slice(1).concat(marker) }),
        exit: (code) => app.exit(code),
        log: (m) => logger.log(m),
        enabled: String(env.YOY_CDP_BLIND_RELAUNCH || "1") !== "0",
      }).catch((e) => logger.warn(`[CDP-BLIND] watch failed (fail-open): ${(e && e.message) || e}`));
    } catch (e) {
      logger.warn(`[CDP-BLIND] watch wiring failed (fail-open): ${(e && e.message) || e}`);
    }
  };
}

module.exports = {
  MARKER,
  hasBlindWatchMarker,
  watchBlindCdp,
  createWhenreadyBlindWatch,
};
