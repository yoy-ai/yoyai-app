/**
 * stop-control.js — the SINGLE owner of #stop-btn's visual state.
 *
 * Row: renderer:stop-control-single-owner (2026-11-25, build 4180e08bb)
 *
 * Why this file exists
 * --------------------
 * Six places used to write the Stop control directly, each getting the
 * transition slightly different:
 *
 *   src/renderer/index.html:494            shipped `display:flex` (visible at first paint)
 *   src/renderer/js/ui-utilities.js:270    show "⏹ Stop"        (turn starts)
 *   src/renderer/js/index-inline-stream-done.js:159  hide       (stream finished)
 *   src/renderer/js/index-tail.js:278      hide                (turn failed)
 *   src/renderer/js/index-tail.js:553      "✓ Stopped" → 1.5s → "⏹ Stop"  (user abort)
 *   src/renderer/js/boot-selfcheck.js:238  hide                (idle at boot)
 *
 * That is the signature of a missing owner: four patches in two days
 * (#4647, #4668, #4669 + the boot hack) each repaired one path. Callers now
 * name a PHASE and this module is the only code that writes
 * `el.style.display` / `el.textContent` on #stop-btn.
 *
 *   idle      → off screen (`display:none`, no label)
 *   running   → visible, "⏹ Stop"
 *   stopping  → visible, "✓ Stopped"; auto-retires to idle after holdMs
 *   stopped   → off screen (terminal)
 *
 * Fail-safe direction: every phase except `running` ends hidden, so a missed
 * transition can only ever cost a MISSING button — never a dead red one that
 * invites the user to press Stop on a turn that is already over.
 *
 * Phase bookkeeping lives in WeakMaps (not on the element) so the owner works
 * with any element-like object — a real DOM node, or a fake {style,textContent}
 * in unit tests — and never leaks state onto the DOM.
 */
(function (root) {
  "use strict";

  var LABEL_RUNNING = "\u23f9 Stop";
  var LABEL_STOPPING = "\u2713 Stopped";
  var DEFAULT_HOLD_MS = 1500;

  var PHASES = {
    idle: { display: "none", label: "" },
    running: { display: "flex", label: LABEL_RUNNING },
    stopping: { display: "flex", label: LABEL_STOPPING },
    stopped: { display: "none", label: "" },
  };

  var phaseOf = new WeakMap();
  var timers = new WeakMap();

  function cancelPending(el) {
    var t = timers.get(el);
    if (!t) return;
    clearTimeout(t);
    timers.delete(el);
  }

  /**
   * applyStopState(el, { phase, holdMs })
   * The only function in the renderer allowed to touch #stop-btn's style/text.
   * Returns the applied phase, or null when the element/phase is unusable
   * (never guesses a visual state).
   */
  function applyStopState(el, opts) {
    if (!el || !el.style) return null;

    var o = opts || {};
    var phase = o.phase;
    if (typeof phase !== "string" || !Object.prototype.hasOwnProperty.call(PHASES, phase)) {
      if (root.console && root.console.warn) {
        root.console.warn("[stop-control] unknown phase:", phase);
      }
      return null;
    }

    cancelPending(el);

    var spec = PHASES[phase];
    el.style.display = spec.display;
    el.textContent = spec.label;
    phaseOf.set(el, phase);

    if (phase === "stopping") {
      var hold = typeof o.holdMs === "number" ? o.holdMs : DEFAULT_HOLD_MS;
      if (hold > 0 && typeof root.setTimeout === "function") {
        var t = root.setTimeout(function () {
          timers.delete(el);
          // Only retire to idle if nothing re-armed the control meanwhile: a turn
          // that starts inside the acknowledgement window must stay `running`.
          if (phaseOf.get(el) === "stopping") applyStopState(el, { phase: "idle" });
        }, hold);
        if (t && typeof t.unref === "function") t.unref();
        timers.set(el, t);
      }
    }

    return phase;
  }

  function getStopState(el) {
    if (!el) return null;
    return phaseOf.get(el) || null;
  }

  var api = {
    applyStopState: applyStopState,
    getStopState: getStopState,
    PHASES: PHASES,
    LABEL_RUNNING: LABEL_RUNNING,
    LABEL_STOPPING: LABEL_STOPPING,
  };

  root.StopControl = api;
  root.applyStopState = applyStopState;
})(typeof window !== "undefined" ? window : globalThis);
