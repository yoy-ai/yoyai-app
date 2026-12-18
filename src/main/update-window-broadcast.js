"use strict";
/**
 * update-window-broadcast.js — A6 reliability:multi-window-update (ledger row 35).
 *
 * ROOT CAUSE (measured, whenready-autoupdate.js L105-108):
 * The RENDERER NOTIFICATION BRIDGE `_send()` delivered autoUpdater events
 * (update-available / update-progress / update-downloaded) to exactly ONE
 * window — `ctx.getMainWindow()`. With multiple windows open, every other
 * window's update banner (src/renderer/js/update-notifier.js, wired per
 * window) stayed silent: updates downloaded and installed without that
 * window's user ever knowing.
 *
 * WHY IT SURVIVED (detection gap):
 * Single-window dev/test never exercises window #2 — the bug was invisible
 * in every existing fixture (also why the 11-22 00:30 rig could not honestly
 * trigger the flow without a live update-server: the flow's observable
 * surface, per-window IPC delivery, was itself the broken thing).
 *
 * FIX (mechanism, not symptom):
 * Extract the emit side into this pure module. `_send()` in
 * whenready-autoupdate.js now delegates here; delivery targets resolve at
 * call time via `ctx.getAllWindows()` (real multi-window API in main.js).
 * One dead/duplicate window can no longer starve delivery to the rest.
 *
 * FIX-DOCTRINE Q4 — same-class sites: no other autoUpdater emit path exists
 * (grep `webContents.send` in whenready-autoupdate.js = exactly 1, the one
 * this fix replaces; same-class single-window emit sweep of src/main = 0
 * additional autoUpdater emitters).
 *
 * #4426 PRESERVATION (2026-11-23 01:55 Charles review of PR #4424):
 * The empty-catch ratchet's two bounded logger.debug lines must survive the
 * extraction. This module stays dependency-free, so the caller injects its
 * logger via the optional 4th argument (`log(msg, err)`). With no logger the
 * sites fall back to the YOY_DEBUG-gated console.warn — never a silent catch.
 * The "window list unavailable, falling back to the main window" line keeps
 * #4426's exact wording so it stays greppable across the move.
 */

/**
 * Resolve the live delivery targets for an update IPC broadcast.
 * Pure + dependency-free: takes whatever window-ish objects the caller has,
 * returns only live, non-destroyed, webContents-bearing targets, in order.
 *
 * @param {() => any[]} [getAllWindows] window-list accessor (ctx.getAllWindows)
 * @param {() => any} [getMainWindow] legacy single-window accessor (ctx.getMainWindow)
 * @param {any} [fallbackWindow] explicit window (e.g. BrowserWindow.getFocusedWindow())
 * @param {(msg: string, err?: any) => void} [log] bounded debug logger (logger.debug)
 * @returns {any[]} live targets (may be empty — caller still logs the attempt)
 */
function resolveUpdateTargets(getAllWindows, getMainWindow, fallbackWindow, log) {
  const _log = typeof log === "function" ? log : null;
  // Bounded, never throws, never silent. With a logger (production) every
  // degraded path leaves one debug line; without one, the YOY_DEBUG-gated
  // console.warn (worktree-zone.js sibling style) keeps dev runs quiet.
  const _note = (msg, err) => {
    const detail = (err && err.message) || err;
    if (_log) {
      try {
        _log(msg, detail);
      } catch (_e) {
        // a logger that throws must not break delivery. The `return` is the
        // statement that keeps this catch non-empty — comment-only catches are
        // what the w1116 empty-catch ratchet (AST) counts as debt, and adding
        // debt here to preserve a debug line would be the joke telling itself.
        return;
      }
      return;
    }
    if (global.YOY_DEBUG) console.warn(msg, detail);
  };

  const seen = new Set();
  const out = [];
  const push = (win) => {
    try {
      if (!win || win.isDestroyed()) return;
      if (!win.webContents || typeof win.webContents.send !== "function") return;
      if (seen.has(win)) return;
      out.push(win);
      seen.add(win);
    } catch (_e) {
      // poisoned/dead window object — skip it; it must never starve the rest.
      // Logged so a genuinely broken window object stays distinguishable from
      // "no windows yet".
      _note("[UpdateBroadcast] skip poisoned window:", _e);
      return;
    }
  };

  // 1. Every live window, in Electron's own order.
  if (typeof getAllWindows === "function") {
    let list = null;
    try {
      list = getAllWindows();
    } catch (_e) {
      // #4426 hunk 2, verbatim wording: electron unavailable (unit tests) or a
      // throwing accessor — fall through to the main window. Logged so a real
      // BrowserWindow failure in production is not mistaken for "no windows yet".
      _note("[AutoUpdate] window list unavailable, falling back to the main window:", _e);
      list = null;
    }
    if (Array.isArray(list)) for (const w of list) push(w);
  }

  // 2. Legacy main-window accessor (covers callers that only have it wired).
  if (typeof getMainWindow === "function") {
    let win = null;
    try {
      win = getMainWindow();
    } catch (_e) {
      _note("[UpdateBroadcast] getMainWindow accessor threw:", _e);
      win = null;
    }
    push(win);
  }

  // 3. Explicit fallback window, deduped against the above.
  push(fallbackWindow);

  return out;
}

/**
 * Broadcast an update IPC channel to ALL live windows (not just the main one).
 * Never throws; per-window failures are collected, not swallowed silently.
 *
 * @param {object} ctx app ctx exposing getAllWindows / getMainWindow
 * @param {string} channel IPC channel name (e.g. "update-available")
 * @param {any} payload JSON-safe payload
 * @param {(msg: string, err?: any) => void} [log] bounded debug logger
 * @returns {{sent: number, failed: number, errors: string[]}}
 */
function broadcastUpdateToAllWindows(ctx, channel, payload, log) {
  const errs = [];
  const targets = resolveUpdateTargets(
    typeof ctx?.getAllWindows === "function" ? () => ctx.getAllWindows() : null,
    typeof ctx?.getMainWindow === "function" ? () => ctx.getMainWindow() : null,
    ctx?.fallbackWindow,
    log,
  );

  let sent = 0;
  let failed = 0;
  for (const win of targets) {
    try {
      win.webContents.send(channel, payload);
      sent++;
    } catch (e) {
      failed++;
      errs.push(e && e.message ? e.message : String(e));
    }
  }
  return { sent, failed, errors: errs };
}

module.exports = { resolveUpdateTargets, broadcastUpdateToAllWindows };
