"use strict";
/**
 * renderer-recovery.js — auto-heal a dead renderer instead of leaving a frozen window.
 *
 * Bug class (observed 2026-10-31..11-02 on both Windows agents, six events on one
 * instance alone): the GPU process dies, the renderer follows (`render-process-gone`,
 * reason `crashed`, exit `-1`), and window-init.js only logged it. The BrowserWindow
 * keeps painting its last frame, so the desktop app looks completely frozen while the
 * main process keeps working — Telegram keeps replying, memory keeps persisting.
 * From the outside the app is "stuck"; from the inside nothing knows it is broken.
 *
 * Fix: on a crashed renderer, reload the webContents (bounded, so a crash loop cannot
 * spin forever), tell the user what happened, and only give up loudly when the budget
 * is exhausted.
 *
 * The decision logic is pure and fully driven by injected seams (clock, timers,
 * reload/afterReload/onGiveUp) so it is testable without Electron.
 */

const { emsg } = require("../tools/warn-once-owner");

const DEFAULT_MAX_RELOADS = 3;
const DEFAULT_WINDOW_MS = 5 * 60 * 1000; // crash budget window
const DEFAULT_RELOAD_DELAY_MS = 250;
const DEFAULT_UNRESPONSIVE_GRACE_MS = 20 * 1000; // wait before nuking a slow-but-alive window

// seam spec tables (single owner of "how every injected seam defaults"):
// each row = [seamName, optionKey, default]. The typeof/Number.isFinite
// ternary used to be hand-copied 13 times inside createRendererRecovery;
// one loop per seam KIND now owns that decision for all rows.
const _FN_SEAM_SPECS = [
  ["isAlive", "isAlive", () => true],
  ["reload", "reload", () => {}],
  ["afterReload", "afterReload", null],
  ["onGiveUp", "onGiveUp", null],
  ["now", "now", () => Date.now()],
  ["setTimer", "setTimeout", setTimeout],
  ["clearTimer", "clearTimeout", clearTimeout],
];
const _NUM_SEAM_SPECS = [
  ["maxReloads", "maxReloads", DEFAULT_MAX_RELOADS],
  ["windowMs", "windowMs", DEFAULT_WINDOW_MS],
  ["reloadDelayMs", "reloadDelayMs", DEFAULT_RELOAD_DELAY_MS],
  ["graceMs", "unresponsiveGraceMs", DEFAULT_UNRESPONSIVE_GRACE_MS],
];

// seam-default prologue single owner (debt beat 2026-11-19, CC39->budget row):
// default rules relocated from the top of createRendererRecovery, decision
// outcomes unchanged (same option keys, same defaults, same precedence).
// [W1110-A40] The diagnostic seam defaulted to a NO-OP (`() => {}`), and the only
// production caller (window-init.js:524) never passes `log` — so every diagnostic
// inside a module whose whole job is "the window died silently" was itself destroyed
// silently. census `audit-silent-catch` scored the four error-path sites below
// SILENT for that reason. Fix: (1) default the seam to console.warn; (2) on error
// paths write to the console DIRECTLY and before the seam, so a caller's no-op log
// can never be the only thing standing between a failed reload and the user.
function _resolveSeams(options) {
  const seams = {};
  for (const [seam, optKey, dflt] of _FN_SEAM_SPECS) {
    const given = options[optKey];
    seams[seam] = typeof given === "function" ? given : dflt;
  }
  for (const [seam, optKey, dflt] of _NUM_SEAM_SPECS) {
    const given = options[optKey];
    seams[seam] = Number.isFinite(given) ? given : dflt;
  }
  const injectedLog = typeof options.log === "function" ? options.log : null;
  seams.injectedLog = injectedLog;
  seams.log = injectedLog || ((msg) => console.warn(String(msg)));
  return seams;
}

// recovery state single owner: seams + mutable bookkeeping that the closure family
// used to capture. Handlers below are module-level verbatim relocations of the old
// closures; every `foo` closure reference became `st.foo` — logic unchanged.
function _createState(options) {
  return {
    ..._resolveSeams(options),
    crashTimes: [],
    reloads: 0,
    gaveUp: false,
    pendingUnresponsive: null,
  };
}

function _prune(st, ts) {
  st.crashTimes = st.crashTimes.filter((t) => ts - t < st.windowMs);
}

function _scheduleReload(st, reason) {
  const timer = st.setTimer(() => {
    try {
      st.reload();
      st.reloads += 1;
      st.log(`[Recovery] renderer reloaded (${reason}), attempt ${st.reloads}/${st.maxReloads}`);
      if (st.afterReload) {
        try {
          st.afterReload(reason);
        } catch (e) {
          const detail = emsg(e);
          console.warn(`[Recovery] afterReload hook failed: ${detail}`);
          if (st.injectedLog) st.injectedLog(`[Recovery] afterReload hook failed: ${detail}`);
        }
      }
    } catch (e) {
      const detail = emsg(e);
      console.error(`[Recovery] reload failed (${reason}): ${detail}`);
      if (st.injectedLog) st.injectedLog(`[Recovery] reload failed (${reason}): ${detail}`);
      _giveUp(st, `reload threw: ${detail}`);
    }
  }, st.reloadDelayMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return timer;
}

function _giveUp(st, reason) {
  st.gaveUp = true;
  if (st.onGiveUp) {
    try {
      st.onGiveUp(reason);
      return { action: "give-up", reason, reloads: st.reloads };
    } catch (e) {
      const detail = emsg(e);
      console.error(`[Recovery] onGiveUp hook failed: ${detail}`);
      if (st.injectedLog) st.injectedLog(`[Recovery] onGiveUp hook failed: ${detail}`);
    }
  }
  return { action: "give-up", reason, reloads: st.reloads };
}

/**
 * Handle Electron's `render-process-gone`. `clean-exit` means the window is being
 * torn down on purpose — never fight that.
 */
function _handleGone(st, details = {}) {
  const reason = String(details.reason || "unknown");

  if (reason === "clean-exit") {
    st.log("[Recovery] renderer exited cleanly — no action");
    return { action: "none", reason };
  }
  if (!st.isAlive()) {
    st.log(`[Recovery] renderer gone (${reason}) but window is gone too — no action`);
    return { action: "none", reason };
  }
  if (st.gaveUp) return { action: "gave-up-earlier", reason };

  const ts = st.now();
  _prune(st, ts);
  st.crashTimes.push(ts);

  // A dead renderer cannot receive IPC, so any pending unresponsive watchdog is moot.
  _cancelUnresponsive(st);

  if (st.crashTimes.length > st.maxReloads) {
    st.log(`[Recovery] crash budget exhausted (${st.crashTimes.length} in ${st.windowMs}ms) — not reloading`);
    return _giveUp(st, `too many renderer crashes (${st.crashTimes.length} in ${Math.round(st.windowMs / 1000)}s)`);
  }

  st.log(`[Recovery] renderer gone (${reason}) — reloading (${st.crashTimes.length}/${st.maxReloads} in window)`);
  _scheduleReload(st, reason);
  return { action: "reload", reason, attempt: st.crashTimes.length };
}

function _cancelUnresponsive(st) {
  if (st.pendingUnresponsive) {
    try {
      st.clearTimer(st.pendingUnresponsive);
    } catch (e) {
      // The handle is dropped either way (nothing saner exists when clearTimeout
      // itself throws), but a stale watchdog can later reload a HEALTHY window.
      const detail = emsg(e);
      const msg = `[Recovery] clearTimeout failed (${detail}) — watchdog may still fire`;
      console.warn(msg);
      if (st.injectedLog) st.injectedLog(msg);
    }
    st.pendingUnresponsive = null;
  }
}

/**
 * Handle Electron's `unresponsive`: a hung renderer looks identical to a frozen
 * window, so give it a short grace period and then reload it. Any `responsive`
 * event during the grace window cancels the reload.
 */
function _handleUnresponsive(st) {
  if (!st.isAlive() || st.pendingUnresponsive) return { action: st.pendingUnresponsive ? "already-pending" : "none" };
  if (st.gaveUp) return { action: "gave-up-earlier" };

  st.pendingUnresponsive = st.setTimer(() => {
    st.pendingUnresponsive = null;
    if (!st.isAlive()) return;
    const ts = st.now();
    _prune(st, ts);
    st.crashTimes.push(ts);
    if (st.crashTimes.length > st.maxReloads) {
      st.log("[Recovery] unresponsive budget exhausted — not reloading");
      _giveUp(st, `renderer hung ${st.crashTimes.length}x without recovering`);
      return;
    }
    st.log(`[Recovery] renderer still unresponsive after ${Math.round(st.graceMs / 1000)}s — reloading`);
    _scheduleReload(st, "unresponsive");
  }, st.graceMs);
  if (st.pendingUnresponsive && typeof st.pendingUnresponsive.unref === "function") st.pendingUnresponsive.unref();

  st.log(`[Recovery] renderer unresponsive — reload scheduled in ${Math.round(st.graceMs / 1000)}s`);
  return { action: "armed", graceMs: st.graceMs };
}

function _handleResponsive(st) {
  if (st.pendingUnresponsive) {
    _cancelUnresponsive(st);
    st.log("[Recovery] renderer became responsive — reload cancelled");
    return { action: "cancelled" };
  }
  return { action: "none" };
}

function createRendererRecovery(options = {}) {
  const st = _createState(options);
  return {
    handleGone: (details = {}) => _handleGone(st, details),
    handleUnresponsive: () => _handleUnresponsive(st),
    handleResponsive: () => _handleResponsive(st),
    stats: () => ({ reloads: st.reloads, crashes: st.crashTimes.length, gaveUp: st.gaveUp }),
  };
}

module.exports = { createRendererRecovery, DEFAULT_MAX_RELOADS, DEFAULT_WINDOW_MS };
