"use strict";
/**
 * focus-anchor.js — P1-5 Phase B: perception-anchored input validity.
 *
 * WHY: Phase A (tools/focus-guard.js) only OBSERVES and only on a11y_click.
 * The classic incident is: agent perceives a screen, a popup/notification steals
 * focus, then mouse_click fires at coordinates that belong to a DIFFERENT screen —
 * the click lands on the wrong control, nothing happens, the agent assumes failure
 * and retries (new tab, retry spiral, wasted tokens). Same for keystrokes landing
 * in the wrong app.
 *
 * KEY INSIGHT: coordinates can only come from a perception, and every perception
 * action stamps the anchor. So the anchor is always "the screen the agent's plan
 * was computed from". If the frontmost app is no longer that app, the plan is
 * stale — restoring focus to the anchor is therefore always consistent with the
 * intent, and blocking is only the residue when restore fails.
 *
 * CONTRACT
 *   stamp(session, meta)        -> record { front, at, source }
 *   check(session, opts)        -> { ok, checked, stale, ... }   (async: may refocus)
 *
 *   ok:false  => caller MUST NOT perform the input (coords/keystrokes are stale)
 *   ok:true   => safe to proceed; `recovered:true` means focus was restored
 *
 * FAIL-OPEN ALWAYS: no anchor, no telemetry, or any internal error => ok:true.
 * Kill switches: YOY_DISABLE_FOCUS_ANCHOR=1 (off), YOY_FOCUS_ANCHOR_MODE=annotate.
 */

const DEFAULT_TTL_MS = 180000; // 3 min — anchor older than this is flagged, never blocked on age alone
const REFOCUS_COOLDOWN_MS = 2000;
const REFOCUS_SETTLE_MS = 350;

const _anchors = new Map(); // session -> { front, at, source }
const _lastRefocus = new Map(); // session -> last refocus attempt ts

function _disabled() {
  return process.env.YOY_DISABLE_FOCUS_ANCHOR === "1";
}

function _annotateOnly() {
  return String(process.env.YOY_FOCUS_ANCHOR_MODE || "").toLowerCase() === "annotate";
}

let _senseOverride = null;

/** Test/DI seam: inject a fake DesktopSense singleton (null restores default). */
function setSense(s) {
  _senseOverride = s || null;
}

/** Fail-open guards must be OBSERVABLE — otherwise a silently broken guard
 *  looks identical to a healthy one (the exact failure class W50 targets).
 *  Diagnostics stay off unless YOY_FOCUS_ANCHOR_DEBUG=1. */
function logError(where, e) {
  if (process.env.YOY_FOCUS_ANCHOR_DEBUG !== "1") return;
  try {
    console.warn("[focus-anchor] " + where + " failed open: " + ((e && e.message) || e));
  } catch (_) {
    return; // logging must never throw
  }
}

function _sense(opts) {
  const o = opts || {};
  if (o.sense) return o.sense;
  if (_senseOverride) return _senseOverride;
  try {
    return require("./desktop-sense").sense;
  } catch (_) {
    return null;
  }
}

/** Current frontmost app name, or null when telemetry is unavailable. */
function currentFront(opts) {
  try {
    const s = _sense(opts);
    const st = s && typeof s.status === "function" ? s.status() : null;
    const front = st && st.state ? st.state.focusApp : null;
    return front ? String(front) : null;
  } catch (_) {
    return null;
  }
}

/** True when a menu/window/dialog/popup event landed inside the recent window. */
function popupRisk(opts) {
  try {
    const s = _sense(opts);
    const windowMs = (opts && opts.popupWindowMs) || 3000;
    const evs = s && typeof s.recentEvents === "function" ? s.recentEvents(8) : null;
    const list = evs && Array.isArray(evs.events) ? evs.events : [];
    const cutoff = Date.now() - windowMs;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      const t = Date.parse((e && e.at) || "") || 0;
      if (t && t < cutoff) break;
      if (/menu_opened|window_created|dialog|popup|sheet/i.test(String((e && e.type) || ""))) return true;
    }
  } catch (e) {
    logError("popupRisk", e);
  }
  return false;
}

function stamp(session, meta) {
  const key = String(session || "default");
  const m = meta || {};
  const front = m.front !== undefined ? m.front : currentFront(m);
  if (!front) return { ok: false, stamped: false, reason: "no-focus-telemetry" };
  const rec = { front: String(front), at: Date.now(), source: m.source || "unknown" };
  _anchors.set(key, rec);
  return { ok: true, stamped: true, anchor: rec };
}

function getAnchor(session) {
  return _anchors.get(String(session || "default")) || null;
}

function clear(session) {
  _anchors.delete(String(session || "default"));
}

function _readFrontSafe(opts) {
  return currentFront(opts);
}

/**
 * Validate that the current screen still matches the agent's last perception.
 * Never throws. Never blocks on missing telemetry.
 */
async function check(session, opts) {
  const o = opts || {};
  const key = String(session || "default");
  if (_disabled()) return { ok: true, checked: false, reason: "kill-switch" };
  try {
    const anchor = _anchors.get(key);
    if (!anchor) return { ok: true, checked: false, reason: "no-anchor" };
    if (o.anchorFront) {
      // caller-supplied anchor (tests / DI) overrides the stored one
      anchor.front = String(o.anchorFront);
    }

    const nowFront = _readFrontSafe(o);
    const ageMs = Date.now() - (anchor.at || 0);
    const overTtl = ageMs > (o.ttlMs || DEFAULT_TTL_MS);
    const risk = popupRisk(o);

    if (!nowFront) {
      return {
        ok: true,
        checked: false,
        reason: "no-focus-telemetry",
        frontAtAnchor: anchor.front,
        frontNow: null,
        popupRisk: risk,
        ageMs,
      };
    }

    const same = String(nowFront).toLowerCase() === String(anchor.front).toLowerCase();
    if (same) {
      return {
        ok: true,
        checked: true,
        stale: false,
        recovered: false,
        frontAtAnchor: anchor.front,
        frontNow: nowFront,
        popupRisk: risk,
        ageMs,
        overTtl,
      };
    }

    // Focus moved away from the screen the agent planned against.
    let recovered = false;
    let refocusAttempted = false;
    if (o.refocus !== false) {
      const last = _lastRefocus.get(key) || 0;
      if (Date.now() - last >= REFOCUS_COOLDOWN_MS) {
        _lastRefocus.set(key, Date.now());
        refocusAttempted = true;
        try {
          const refocus = o.refocusFn || _openApp;
          const okOpen = await refocus(anchor.front);
          if (okOpen) {
            await new Promise((r) => setTimeout(r, o.settleMs || REFOCUS_SETTLE_MS));
            const after = _readFrontSafe(o);
            recovered = !!after && String(after).toLowerCase() === String(anchor.front).toLowerCase();
            if (recovered) {
              // re-anchor so subsequent inputs in the same plan stay valid
              _anchors.set(key, { front: anchor.front, at: Date.now(), source: "refocus" });
            }
          }
        } catch (e) {
          logError("refocus", e);
        }
      }
    }

    if (recovered) {
      return {
        ok: true,
        checked: true,
        stale: false,
        recovered: true,
        refocusAttempted: true,
        frontAtAnchor: anchor.front,
        frontNow: anchor.front,
        popupRisk: risk,
        ageMs,
        overTtl,
      };
    }

    const detail =
      'FOCUS_STOLEN: your last perception was of "' +
      anchor.front +
      '" but the frontmost app is now "' +
      nowFront +
      '"' +
      (risk ? " (popup/menu/dialog detected)" : "") +
      ".";

    if (_annotateOnly() || o.block === false) {
      return {
        ok: true,
        checked: true,
        stale: true,
        wouldBlock: true,
        recovered: false,
        refocusAttempted,
        frontAtAnchor: anchor.front,
        frontNow: nowFront,
        popupRisk: risk,
        ageMs,
        overTtl,
        detail,
        warning: detail + " Input proceeded in annotate mode — verify the result before repeating.",
      };
    }

    return {
      ok: false,
      checked: true,
      stale: true,
      blocked: true,
      recovered: false,
      refocusAttempted,
      frontAtAnchor: anchor.front,
      frontNow: nowFront,
      popupRisk: risk,
      ageMs,
      overTtl,
      detail,
      hint:
        "Focus changed since your last perception, so the coordinates you were about to use belong to a " +
        "different screen. Do NOT retry the same input. Re-perceive (take_screenshot / perceive / a11y_snapshot) " +
        'and recompute the target from the CURRENT screen. If "' +
        anchor.front +
        '" was the intended target, ' +
        "call focus_window first.",
    };
  } catch (e) {
    return { ok: true, checked: false, reason: "guard-error fail-open: " + (e && e.message) };
  }
}

/** refocus helper — DI-able, default `open -a <app>` (no shell). */
// [2026-11-09 POPUP-CURE Fay] `open -a` LAUNCHES an app that is not running —
// when the anchor recorded Finder (or any background app) as frontmost, every
// refocus attempt opened a NEW window of it ("Finder folder keeps popping up").
// Fix: probe first (AppleScript version ping — authoritative, catches zombies);
// only activate an app that is ALREADY running. Not running → report false with
// reason instead of resurrecting it.
// [2026-12-24 STRAY-APP-CURE] macOS system UI is never the target of an automation refocus —
// same list as focus-guard.js (this copy lacked it: anchor could `open -a` System Settings/Finder).
const NEVER_REFOCUS = new Set([
  "Finder",
  "System Settings",
  "System Preferences",
  "Spotlight",
  "Dock",
  "Launchpad",
  "Control Center",
  "Notification Center",
]);

function _openApp(appName) {
  return new Promise(function (resolve) {
    try {
      const cp = require("child_process");
      const name = String(appName);
      if (NEVER_REFOCUS.has(name)) {
        console.debug("[FocusRefocus] skip open -a (system UI, never refocused): " + name);
        resolve(false);
        return;
      }
      // [2026-12-24 STRAY-APP-CURE] `tell application "X" to version` returns a version
      // WITHOUT launching X and exits 0 (verified: Calculator/Stickies stayed closed) — so the
      // probe never detected a non-running app and `open -a` launched it (blank Safari windows).
      // `application X is running` returns true/false and never launches.
      cp.execFile(
        "osascript",
        ["-e", 'application "' + name + '" is running'],
        { timeout: 3000 },
        function (probeErr, probeOut) {
          if (probeErr || String(probeOut || "").trim() !== "true") {
            console.debug("[FocusRefocus] skip open -a (not running): " + name);
            resolve(false);
            return;
          }
          cp.execFile("open", ["-a", name], { timeout: 4000 }, function (err) {
            resolve(!err);
          });
        },
      );
    } catch (_) {
      resolve(false);
    }
  });
}

/** Compact, agent-readable annotation for tool results. */
function annotate(verdict) {
  if (!verdict || !verdict.checked) return null;
  if (!verdict.stale && !verdict.recovered) return null;
  return {
    stale: !!verdict.stale,
    recovered: !!verdict.recovered,
    frontAtAnchor: verdict.frontAtAnchor || null,
    frontNow: verdict.frontNow || null,
    popupRisk: !!verdict.popupRisk,
    overTtl: !!verdict.overTtl,
  };
}

module.exports = {
  stamp,
  check,
  getAnchor,
  clear,
  currentFront,
  popupRisk,
  annotate,
  logError,
  setSense,
  _openApp,
  DEFAULT_TTL_MS,
  _reset() {
    _anchors.clear();
    _lastRefocus.clear();
  },
};
