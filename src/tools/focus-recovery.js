"use strict";
/**
 * focus-recovery.js — W-E/P2-4b: verify-gated FOCUS_LOST recovery ladder.
 *
 * Counterpart of cdp-render-recovery.js (P2-4) for the DESKTOP side: when the
 * focus-guard (P1-5/#1252) reports focusLost, agents used to have exactly one
 * move — blindly re-click and hope. This module replaces hope with a bounded,
 * verified ladder:
 *
 *   Rung 1 REFOCUS — `open -a <expected>` (DI-able), wait, then VERIFY the
 *                    frontmost actually matches before calling it a win.
 *   Rung 2 SETTLE  — popup/dialog storms keep stealing focus back; wait for
 *                    the event storm to pass, then verify again.
 *
 * Every rung is verify-gated: an action only counts when the frontmost app
 * observably matches afterwards. No verify data -> honest `unverified`
 * (fail-open). Both rungs fail -> `exhausted` with an explicit anti-blind-retry
 * hint (handle the popup / re-perceive / switch app) — blind retrying is
 * structurally impossible to recommend.
 *
 * Kill switch: YOY_DISABLE_FOCUS_RECOVERY=1.
 */
const REFOCUS_WAIT_MS = 350; // matches focus-guard's post-refocus settle
const SETTLE_WAIT_MS = 800;

function _wantsList(expected) {
  return Array.isArray(expected) ? expected : expected ? [expected] : null;
}

function _matches(front, wants) {
  return !!front && wants.some((w) => String(front).toLowerCase() === String(w).toLowerCase());
}

async function _defaultWait(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

/** Read frontmost + popupRisk from a sense-like object (DI-able). */
function _readState(sense, popupWindowMs) {
  const st = sense && sense.status ? sense.status() : null;
  const front = st && st.state ? st.state.focusApp : null;
  let popupRisk = false;
  try {
    const evs = sense && sense.recentEvents ? sense.recentEvents(8) : null;
    const cutoff = Date.now() - (popupWindowMs || 3000);
    const list = evs && Array.isArray(evs.events) ? evs.events : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      const t = Date.parse((e && e.at) || "") || 0;
      if (t && t < cutoff) break;
      if (/menu_opened|window_created|dialog|popup/i.test(String((e && e.type) || ""))) {
        popupRisk = true;
        break;
      }
    }
  } catch (_) {
    /* events optional */
  }
  return { front, popupRisk };
}

/**
 * recoverFocus(opts) -> { ok, state, rungs, frontmost, popupRisk, refocused, hint }
 *  opts: { expected, sense?, refocusFn?, waitFn?, popupWindowMs? }
 */
async function recoverFocus(opts) {
  const o = opts || {};
  if (process.env.YOY_DISABLE_FOCUS_RECOVERY === "1") {
    return { ok: true, state: "skipped", skip: "kill-switch", rungs: [] };
  }
  const wants = _wantsList(o.expected);
  if (!wants || wants.length === 0) {
    return {
      ok: false,
      state: "invalid",
      rungs: [],
      hint: "focus_recover requires `expected` — the app you were operating before focus was lost.",
    };
  }

  const sense = o.sense || require("./desktop-sense").sense;
  const refocus = o.refocusFn || null; // resolved lazily so DI tests never touch `open`
  const wait = o.waitFn || _defaultWait;
  const rungs = [];

  const s0 = _readState(sense, o.popupWindowMs);
  if (_matches(s0.front, wants)) {
    // Already fine — guard verdict was stale.
    return {
      ok: true,
      state: "recovered",
      rungs,
      frontmost: s0.front,
      popupRisk: s0.popupRisk,
      refocused: false,
      hint: "Frontmost already matches expected — safe to retry the action.",
    };
  }

  // Rung 1 — REFOCUS then verify.
  let refocused = false;
  try {
    const fn = refocus || require("./focus-guard")._openApp;
    refocused = !!(await fn(wants[0]));
    if (refocused) await wait(REFOCUS_WAIT_MS);
  } catch (_) {
    /* best-effort */
  }
  const s1 = _readState(sense, o.popupWindowMs);
  rungs.push({ rung: "refocus", acted: refocused, front: s1.front, verified: _matches(s1.front, wants) });
  if (_matches(s1.front, wants)) {
    return {
      ok: true,
      state: "recovered",
      rungs,
      frontmost: s1.front,
      popupRisk: s1.popupRisk,
      refocused,
      hint: "Frontmost verified matching after refocus — re-perceive once if coordinates may have shifted, then retry.",
    };
  }

  // Rung 2 — SETTLE (let a popup/dialog storm pass) then verify.
  try {
    await wait(SETTLE_WAIT_MS);
  } catch (_) {
    /* best-effort */
  }
  const s2 = _readState(sense, o.popupWindowMs);
  rungs.push({ rung: "settle", acted: true, front: s2.front, verified: _matches(s2.front, wants) });
  if (_matches(s2.front, wants)) {
    return {
      ok: true,
      state: "recovered",
      rungs,
      frontmost: s2.front,
      popupRisk: s2.popupRisk,
      refocused,
      hint: "Focus settled back to expected — popup storm likely passed. Re-perceive, then retry.",
    };
  }

  // Both rungs failed — honest exhausted verdict, never recommend blind retry.
  if (!s2.front) {
    return {
      ok: true,
      state: "unverified",
      rungs,
      frontmost: null,
      popupRisk: s2.popupRisk,
      refocused,
      hint: "No focus telemetry available — cannot verify. Re-perceive before any click.",
    };
  }
  return {
    ok: false,
    state: "exhausted",
    rungs,
    frontmost: s2.front,
    popupRisk: s2.popupRisk,
    refocused,
    hint: s2.popupRisk
      ? "DO NOT blindly retry. A popup/dialog is stealing focus — perceive, handle its dismiss/OK button first, then re-run focus_recover."
      : "DO NOT blindly retry. Frontmost is " + s2.front + " — re-perceive to locate your target in THIS app or explicitly switch apps first.",
  };
}

module.exports = { recoverFocus, _readState, _matches, _wantsList };
