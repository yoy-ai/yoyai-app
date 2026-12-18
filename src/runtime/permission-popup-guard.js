/**
 * permission-popup-guard.js — global kill-switch + rate limiter for
 * macOS System-Settings pane opening.
 * ─────────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-11-09): four independent code paths could `open`
 * `x-apple.systempreferences:…` panes with no guard and no throttling:
 *   1. src/ipc/sc-handlers.js   -> sc.permissionOpenPane / sc.openAccessibilitySettings
 *   2. src/renderer/js/connect-perm-wizard.js (5 call sites + 3s poll)
 *   3. src/renderer/js/voice-picker.js (universalaccess?Hearing)
 *   4. scripts/permissions-doctor.js (TTY guard already added [P4b])
 * Result: System Settings erupts onto the screen repeatedly (blocking the
 * user AND desktop-automation agents), plus a home-folder window.
 *
 * FIX POLICY (this module):
 *   • SUPPRESSED iff any of:
 *       env YOY_SUPPRESS_PERMISSION_POPUPS = "1"
 *       file ~/.yoy-suppress-permission-popups          (user/ops kill-switch)
 *       file <appData>/SUPPRESS_PERMISSION_POPUPS       (per-instance switch)
 *   • RATE LIMITED: same pane may auto-open at most ONCE per 30 min,
 *     globally across all paths (persisted in ~/.yoy-permission-popup-state.json).
 *     A human explicitly clicking "Fix" still gets the pane if it hasn't
 *     opened in the window; repeat spam is blocked.
 *
 * Never throws. Zero dependencies beyond node core.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { writeFileAtomicSync } = require("./util/atomic-write");

const WINDOW_MS = 30 * 60 * 1000; // 30 minutes per pane
// [W1212 popup-hardening 2026-12-12] Measured on the dev MacBook: three pane requests landed in the SAME
// second (guard state file 19:07:48; runningboard shows two System Settings launches) and the screen
// erupted again. The per-pane window never saw it because each pane has its own key. A user who is
// fixing permissions grants one at a time, so a global burst limit costs them nothing.
const BURST_WINDOW_MS = 60 * 1000;
const BURST_MAX = 2; // pane opens across ALL panes inside BURST_WINDOW_MS
const STATE_FILE = path.join(os.homedir(), ".yoy-permission-popup-state.json");
const KILL_SWITCH_HOME = path.join(os.homedir(), ".yoy-suppress-permission-popups");

function _exists(p) {
  try {
    return fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

/** true => do NOT open any System Settings pane. */
function isSuppressed(extraPaths) {
  try {
    if (String(process.env.YOY_SUPPRESS_PERMISSION_POPUPS || "") === "1") return true;
    if (_exists(KILL_SWITCH_HOME)) return true;
    if (Array.isArray(extraPaths)) {
      for (const p of extraPaths) if (p && _exists(p)) return true;
    }
  } catch (_) {
    /* fail-open is intentional: a broken guard must not brick the app */
  }
  return false;
}

function _readState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : {};
  } catch (_) {
    return {};
  }
}

// [W1116] Persist-failure visibility. The write below is the ONLY thing standing
// between a rate-limit decision and System Settings re-erupting — the exact bug
// this module exists to stop. It used to be an empty catch: when the write failed
// the 30-min window was simply never recorded, so the pane reopened on the next
// tick, with no trace anywhere. warn-once per process because a read-only $HOME
// must not turn every popup into a log line.
let _persistFailureWarned = false;

function _writeState(o) {
  try {
    writeFileAtomicSync(STATE_FILE, JSON.stringify(o), "utf8");
  } catch (err) {
    /* best-effort only */ // ...but no longer silent
    if (!_persistFailureWarned) {
      _persistFailureWarned = true;
      console.warn(
        `[permission-popup-guard] state persist failed — rate-limit window NOT recorded, a pane may reopen (${(err && err.message) || err}); further failures counted silently.`,
      );
    }
  }
}

/**
 * Decide whether `key` (e.g. "Accessibility") may be opened right now.
 * Does NOT record the open — call noteOpen() after actually opening.
 */
function mayOpen(key, extraPaths) {
  if (isSuppressed(extraPaths)) return false;
  try {
    const st = _readState();
    const last = Number(st[key] || 0);
    if (Date.now() - last < WINDOW_MS) return false;
    // [W1212] global burst guard: at most BURST_MAX pane opens (any pane) per BURST_WINDOW_MS.
    const recent = Array.isArray(st.__recent)
      ? st.__recent.filter((t) => Date.now() - Number(t) < BURST_WINDOW_MS)
      : [];
    if (recent.length >= BURST_MAX) return false;
    return true;
  } catch (_) {
    return true;
  }
}

/** Record that `key` was just opened. */
function noteOpen(key) {
  try {
    const st = _readState();
    st[key] = Date.now();
    const recent = Array.isArray(st.__recent)
      ? st.__recent.filter((t) => Date.now() - Number(t) < BURST_WINDOW_MS)
      : [];
    recent.push(Date.now());
    st.__recent = recent;
    _writeState(st);
  } catch (_) {
    /* best-effort */
  }
}

/**
 * One-call helper: returns true if the caller may open AND records it.
 * Usage:  if (popupGuard.tryOpen("Accessibility")) exec('open "..."');
 */
function tryOpen(key, extraPaths) {
  // [W1212] A pane key must be a real name. sc.permissionOpenPane stringifies its argument, so a caller
  // that passed an object showed up here as the key "[object Object]" (seen in the state file): it never
  // opened anything, but it did consume a rate-limit slot. Treat it as "may not open".
  if (typeof key !== "string" || !key || key === "[object Object]") return false;
  if (!mayOpen(key, extraPaths)) return false;
  noteOpen(key);
  return true;
}

module.exports = {
  isSuppressed,
  mayOpen,
  noteOpen,
  tryOpen,
  KILL_SWITCH_HOME,
  STATE_FILE,
  WINDOW_MS,
  BURST_WINDOW_MS,
  BURST_MAX,
};
