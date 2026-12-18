"use strict";
/**
 * executor-focus-guard.js — W2/P1-5 wiring + W-E/P2-4b recovery pointer.
 *
 * Phase A (W2/P1-5): the guard runs on a11y_click (highest-value vision-targeted
 * surface) and records the verdict into the tool result (`focusGuard` field)
 * WITHOUT blocking. Evidence-first rollout.
 *
 * Phase B (P1-5B): PERCEPTION ANCHOR. Every perception action
 * (take_screenshot / perceive / a11y_snapshot / get_windows / focus_window /
 * a11y_click) stamps the frontmost app. Every input action (mouse_click /
 * mouse_drag / move_mouse / keyboard_type / press_key) then validates that the
 * screen still matches the stamp BEFORE acting:
 *   - focus intact      -> proceed silently (annotated only when interesting)
 *   - focus moved away  -> one `open -a` restore attempt; if restored, proceed
 *                          (`recovered:true`) so a popup never costs an LLM turn
 *   - restore failed    -> BLOCK with FOCUS_STOLEN + re-perceive hint, so the
 *                          agent can no longer blind-click stale coordinates and
 *                          spiral into new-tab retries
 *
 * P2-4b (#1267): when the verdict is focusLost, the annotation carries a
 * recoveryHint pointing at the verify-gated ladder (desktop_sense
 * {action:"focus_recover", expected:"<app>"}); the ladder itself stays an
 * explicit agent call behind desktop_sense — never auto-run here.
 * Kill switches: YOY_DISABLE_FOCUS_GUARD=1 (Phase A), YOY_DISABLE_FOCUS_ANCHOR=1
 * (Phase B off), YOY_FOCUS_ANCHOR_MODE=annotate (Phase B observe-only),
 * YOY_DISABLE_FOCUS_RECOVERY=1 (P2-4b ladder).
 *
 * Fail-open everywhere: a guard error never blocks automation.
 */
const guard = require("../tools/focus-guard");

// Phase B anchor module — required lazily/defensively so a contract change in
// focus-anchor cannot break ToolExecutor boot (lesson from W347: direct-require
// destructuring of a named export broke 66 red files when the export shape moved).
let anchor = null;
try {
  anchor = require("../tools/focus-anchor");
} catch (e) {
  anchor = null;
  logError("require focus-anchor", e);
}

const SESSION = "tool-executor";

/** Fail-open must be observable, else a broken guard is indistinguishable from a
 *  healthy one. Off unless YOY_FOCUS_ANCHOR_DEBUG=1. */
function logError(where, e) {
  if (process.env.YOY_FOCUS_ANCHOR_DEBUG !== "1") return;
  try {
    console.warn("[focus-guard] " + where + " failed open: " + ((e && e.message) || e));
  } catch (_) {
    return;
  }
}

function applyFocusGuardMixin(ToolExecutor) {
  ToolExecutor.prototype._focusGuard = async function (expected, session) {
    try {
      return await guard.preActionCheck({
        expected: expected || null,
        session: session || SESSION,
        popupWindowMs: 3000,
      });
    } catch (_) {
      return { ok: true, checked: false };
    }
  };

  /** Stamp the anchor from the CURRENT frontmost app (post-perception). */
  const _stamp = function (source) {
    try {
      if (!anchor || typeof anchor.stamp !== "function") return;
      anchor.stamp(SESSION, { source: source });
    } catch (e) {
      logError("stamp(" + source + ")", e);
    }
  };

  /** Wrap a prototype method so it stamps the anchor after it resolves. */
  const _wrapPerception = function (methodName, source) {
    const orig = ToolExecutor.prototype[methodName];
    if (typeof orig !== "function") return;
    ToolExecutor.prototype[methodName] = async function (/* ...args */) {
      const result = await orig.apply(this, arguments);
      _stamp(source);
      return result;
    };
  };

  /**
   * Wrap an input method with the anchor check.
   * coordinate=true -> block semantics (stale coords are meaningless)
   * coordinate=false -> same semantics (keystrokes land in frontmost app), but
   *                    the caller may set opts.block=false for annotate-only.
   */
  const _wrapInput = function (methodName, label) {
    const orig = ToolExecutor.prototype[methodName];
    if (typeof orig !== "function") return;
    ToolExecutor.prototype[methodName] = async function () {
      let verdict = null;
      try {
        if (anchor && typeof anchor.check === "function") {
          verdict = await anchor.check(SESSION, { popupWindowMs: 3000 });
        }
      } catch (e) {
        verdict = null;
        logError("anchor.check", e);
      }
      if (verdict && verdict.ok === false) {
        return {
          success: false,
          blocked: true,
          focusStolen: true,
          tool: label,
          error: verdict.detail || "FOCUS_STOLEN: focus changed since last perception.",
          hint: verdict.hint || "Re-perceive, then recompute the target.",
          focusAnchor: {
            frontAtAnchor: verdict.frontAtAnchor || null,
            frontNow: verdict.frontNow || null,
            popupRisk: !!verdict.popupRisk,
            refocusAttempted: !!verdict.refocusAttempted,
          },
        };
      }
      const result = await orig.apply(this, arguments);
      try {
        const ann = anchor && typeof anchor.annotate === "function" ? anchor.annotate(verdict) : null;
        if (ann && result && typeof result === "object" && !Array.isArray(result)) {
          result.focusAnchor = ann;
          if (ann.stale && !ann.recovered) {
            result.focusWarning =
              "Focus moved away from the app you last perceived (now: " +
              (ann.frontNow || "unknown") +
              "). Verify the result on screen before repeating this input.";
          }
        }
      } catch (e) {
        logError("annotate", e);
        return result;
      }
      return result;
    };
  };

  // ── Phase A: a11y_click observation (kept verbatim, now ALSO stamps).
  // P2-4b integration: focusLost verdicts additionally carry recoveryHint
  // pointing at the verify-gated ladder (desktop_sense focus_recover).
  const _origA11yClick = ToolExecutor.prototype._a11yClick;
  if (typeof _origA11yClick === "function") {
    ToolExecutor.prototype._a11yClick = async function (args) {
      const expected = args && args.app ? args.app : null;
      let verdict = null;
      try {
        verdict = await this._focusGuard(expected, "a11y-click");
      } catch (e) {
        verdict = null;
        logError("a11y_click guard", e);
      }
      const result = await _origA11yClick.call(this, args);
      try {
        if (verdict && verdict.checked) {
          result.focusGuard = {
            frontmost: verdict.frontmost || null,
            popupRisk: !!verdict.popupRisk,
            focusLost: !!verdict.focusLost,
            refocused: !!verdict.refocused,
            blocked: false,
          };
          if (verdict.focusLost) {
            result.focusGuard.recoveryHint =
              "FOCUS_LOST — do NOT blindly re-click. Run desktop_sense {action:'focus_recover', expected:'" +
              String(expected || "your target app") +
              "'} for the verify-gated recovery ladder, then re-perceive.";
          }
        }
      } catch (_) {
        /* annotation best-effort */
      }
      _stamp("a11y_click");
      return result;
    };
  }

  // ── Phase B: perception stamping ──
  _wrapPerception("_takeScreenshot", "take_screenshot");
  _wrapPerception("_perceive", "perceive");
  _wrapPerception("_a11ySnapshot", "a11y_snapshot");
  _wrapPerception("_getWindows", "get_windows");
  _wrapPerception("_focusWindow", "focus_window");

  // ── Phase B: input validation ──
  _wrapInput("_mouseClick", "mouse_click");
  _wrapInput("_mouseDrag", "mouse_drag");
  _wrapInput("_moveMouse", "move_mouse");
  _wrapInput("_typeText", "keyboard_type");
  _wrapInput("_pressKey", "press_key");
}

module.exports = { applyFocusGuardMixin };
