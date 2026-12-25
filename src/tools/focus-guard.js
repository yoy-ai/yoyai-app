"use strict";
/**
 * focus-guard.js — W2/P1-5: focus-steal protection for desktop automation.
 * Before click/type actions: confirm expected frontmost app via DesktopSense;
 * if stolen, try `open -a` refocus once; if still wrong -> explicit FOCUS_LOST
 * so the agent re-perceives instead of blindly clicking. Also flags popupRisk
 * when menu/dialog/window events landed within popupWindowMs.
 * Fail-open: any error -> { ok:true, checked:false }. Kill switch:
 * YOY_DISABLE_FOCUS_GUARD=1.
 */
const _recent = new Map();

/** Record the verdict for this session and hand it back — one place that writes the recent-verdict map. */
function _remember(session, verdict) {
  _recent.set(session, { at: Date.now(), verdict });
  return verdict;
}

/**
 * True when a menu/window/dialog opened inside the window — i.e. a popup may have stolen focus.
 * Events are optional telemetry: any failure means "no evidence of a popup", never an error.
 */
function _detectPopupRisk(sense, popupWindowMs) {
  try {
    const evs = sense && sense.recentEvents ? sense.recentEvents(8) : null;
    const cutoff = Date.now() - popupWindowMs;
    const list = evs && Array.isArray(evs.events) ? evs.events : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      const t = Date.parse((e && e.at) || "") || 0;
      if (t && t < cutoff) break;
      if (/menu_opened|window_created|dialog|popup/i.test(String((e && e.type) || ""))) return true;
    }
  } catch (_) {
    /* events optional */
  }
  return false;
}

async function preActionCheck(opts) {
  const o = opts || {};
  const expected = o.expected || null;
  const session = o.session || "default";
  const popupWindowMs = o.popupWindowMs || 3000;
  if (process.env.YOY_DISABLE_FOCUS_GUARD === "1") {
    return { ok: true, checked: false, skip: "kill-switch" };
  }
  try {
    const sense = o.sense || require("./desktop-sense").sense;
    const st = sense && sense.status ? sense.status() : null;
    const front = st && st.state ? st.state.focusApp : null;

    const popupRisk = _detectPopupRisk(sense, popupWindowMs);

    const wants = Array.isArray(expected) ? expected : expected ? [expected] : null;
    if (!wants) {
      return _remember(session, { ok: true, checked: true, frontmost: front, popupRisk });
    }

    const match =
      front &&
      wants.some(function (w) {
        return String(front).toLowerCase() === String(w).toLowerCase();
      });
    if (match) {
      return _remember(session, {
        ok: true,
        checked: true,
        frontmost: front,
        popupRisk,
        detail: "front match",
      });
    }

    if (!front) {
      return _remember(session, {
        ok: true,
        checked: false,
        popupRisk,
        detail: "no focus telemetry — fail-open",
      });
    }

    let refocused = false;
    try {
      const refocus = o.refocusFn || _openApp;
      refocused = !!(await refocus(wants[0]));
      if (refocused)
        await new Promise(function (r) {
          setTimeout(r, 350);
        });
      const st2 = sense.status();
      const front2 = st2 && st2.state ? st2.state.focusApp : null;
      const match2 =
        front2 &&
        wants.some(function (w) {
          return String(front2).toLowerCase() === String(w).toLowerCase();
        });
      if (match2) {
        return _remember(session, {
          ok: true,
          checked: true,
          refocused: true,
          frontmost: front2,
          popupRisk,
        });
      }
    } catch (_) {
      /* refocus best-effort */
    }

    return _remember(session, {
      ok: false,
      checked: true,
      focusLost: true,
      refocused: refocused,
      frontmost: front,
      popupRisk: popupRisk,
      detail: "FOCUS_LOST: expected " + wants.join("|") + " but frontmost=" + front,
    });
  } catch (e) {
    return { ok: true, checked: false, detail: "guard-error fail-open: " + (e && e.message) };
  }
}

/** refocus helper — DI-able, default `open -a <app>` (no shell). */
// [W1212 popup-hardening] never bring macOS system UI to the front from an automation action.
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
// [2026-11-09 POPUP-CURE Fay] `open -a` LAUNCHES an app that is not running —
// when the anchor recorded Finder (or any background app) as frontmost, every
// refocus attempt opened a NEW window of it ("Finder folder keeps popping up").
// Fix: probe first (AppleScript version ping — authoritative, catches zombies);
// only activate an app that is ALREADY running. Not running → report false with
// reason instead of resurrecting it.
function _openApp(appName) {
  return new Promise(function (resolve) {
    try {
      const cp = require("child_process");
      const name = String(appName);
      // [W1212 popup-hardening 2026-12-12] System UI is never the target of an automation action.
      // These are always "running" on a Mac, so the 2026-11-09 running-probe passed them straight
      // through and `open -a` brought them to the front (Finder windows / System Settings / Spotlight
      // erupting on the user's screen). Refocusing them is never right: skip with a reason.
      if (NEVER_REFOCUS.has(name)) {
        console.debug("[FocusRefocus] skip open -a (system UI, never refocused): " + name);
        resolve(false);
        return;
      }
      // [2026-12-24 STRAY-APP-CURE] `tell application "X" to version` resolves X's bundle
      // WITHOUT launching it and exits 0 (verified 2026-12-24: Calculator returned 12.0 and
      // Stickies 10.3 while neither was running) — so the 2026-11-09 probe never rejected a
      // non-running app and `open -a` launched it anyway (blank Safari favorites:// windows
      // found on the MacBook + mini1, Maps reopened at boot). `application X is running`
      // returns true/false and never launches; only then `open -a`.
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

function lastVerdict(session) {
  return _recent.get(String(session || "default")) || null;
}

module.exports = { preActionCheck, lastVerdict, _openApp };
