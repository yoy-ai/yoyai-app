/**
 * YOY Stall Sentinel — PC Automation Fusion P3 (spec 2026-10-19, built C77)
 * ──────────────────────────────────────────────────────────────────────────
 * 現狀 (spec): automation 中途靜咗冇人知 — a mouse_click can hang on an
 * unexpected modal, keyboard_type can block on a frozen app, and the user
 * sees NOTHING until the whole turn dies minutes later.
 *
 * 方案 (spec P3): 45s heartbeat on desktop-automation tool calls.
 * Same action silent past the window → auto screenshot + report to user.
 *
 * Design notes (repeat-guard lineage: zero deps, never throws, observational):
 *  • PURELY OBSERVATIONAL — never rejects/aborts the wrapped call. The Stop
 *    chain (AutoLoop.abortAll + killActivePids, audited 2026-10-20) owns
 *    killing; the sentinel only makes silence VISIBLE.
 *  • One fire per call — a tripped sentinel disarms itself (no alert storm).
 *  • Evidence screenshot is best-effort with its own timeout-race — a hung
 *    desktop must not hang the watcher too.
 *  • Watch-list = real dispatch family (grep of tool-executor.js cases,
 *    2026-10-20) MINUS a11y_record: user-driven recording is legitimately
 *    minutes-long; toasting it every 45s would train users to ignore the
 *    sentinel (alarm-fatigue false positive beats silence, but noise beats
 *    nothing only once).
 *  • Injectable deps (takeScreenshot/notify/setTimeoutFn/now) → r79 tests
 *    run deterministic without a real display.
 */

let _logger;
try {
  _logger = require("../runtime/logger");
} catch (_e) {
  _logger = { warn: (...a) => console.warn("[StallSentinel]", ...a) };
}

const DEFAULTS = {
  stallAfterMs: 45_000, // spec P3: 45s heartbeat
  screenshotTimeoutMs: 8_000, // hung desktop must not hang the watcher
  maxConcurrent: 3, // sanity cap — beyond this it's a wiring bug, not stalls
};

// Real desktop-automation dispatch family (tool-executor.js, 2026-10-20).
const DEFAULT_WATCH = new Set([
  "a11y_click",
  "a11y_find",
  "a11y_replay",
  "a11y_snapshot",
  "desktop_agent",
  "desktop_verify",
  "keyboard_type",
  "mouse_click",
  "mouse_drag",
  "mouse_scroll",
  "perceive",
  "press_key",
  "take_screenshot",
]);

function createStallSentinel(opts = {}) {
  const cfg = Object.assign({}, DEFAULTS, opts);
  const watch = cfg.watch || DEFAULT_WATCH;
  const takeScreenshot = typeof cfg.takeScreenshot === "function" ? cfg.takeScreenshot : null;
  const notify = typeof cfg.notify === "function" ? cfg.notify : null; // live channel: yoy-learning-event
  const now = typeof cfg.now === "function" ? cfg.now : () => Date.now();
  const setTimer = cfg.setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = cfg.clearTimeoutFn || ((t) => clearTimeout(t));

  let inFlight = 0;
  let trippedTotal = 0;

  /**
   * Wrap ONE tool call. Pass-through: returns the original promise untouched,
   * resolution/rejection unaffected. Non-watched tools never arm a timer.
   */
  function observe(toolName, promise, args) {
    if (!watch.has(toolName) || !promise || typeof promise.then !== "function") {
      return promise;
    }
    if (inFlight >= cfg.maxConcurrent) return promise; // stay out of the way of wiring bugs
    inFlight++;
    const startedAt = now();
    const timer = setTimer(() => {
      try {
        trippedTotal++;
        _report(toolName, startedAt, args); // fire-and-forget, self-guarded
      } catch (_) {
        /* non-fatal by design — evidence report must never crash the host; safe to ignore */
      }
    }, cfg.stallAfterMs);
    const settle = () => {
      clearTimer(timer);
      inFlight = Math.max(0, inFlight - 1);
    };
    promise.then(settle, settle); // both paths disarm — never alters the promise
    return promise;
  }

  async function _report(toolName, startedAt, args) {
    const waitedMs = now() - startedAt;
    _logger.warn(`[StallSentinel] ${toolName} silent for ${waitedMs}ms — capturing evidence + reporting`);
    let shot = null;
    if (takeScreenshot) {
      let raceTimer = null;
      try {
        shot = await Promise.race([
          Promise.resolve()
            .then(() => takeScreenshot())
            .catch(() => null),
          new Promise((resolve) => {
            raceTimer = setTimer(() => resolve(null), cfg.screenshotTimeoutMs);
          }),
        ]);
      } catch (_) {
        // expected — screenshot helper failed; shot=null keeps the report text-only; safe to ignore
        shot = null;
      } finally {
        if (raceTimer !== null) clearTimer(raceTimer);
      }
    }
    let argHint = "";
    try {
      if (args && typeof args === "object") {
        argHint = ["x", "y", "text", "selector", "name", "query", "app", "action"]
          .filter((k) => args[k] !== undefined)
          .map((k) => `${k}=${JSON.stringify(args[k]).slice(0, 40)}`)
          .join(" ");
      }
    } catch (_) {
      /* argHint is cosmetic — best-effort cleanup; safe to ignore */
    }
    const payload = {
      type: "stall-sentinel",
      tool: toolName,
      stalledMs: waitedMs,
      screenshot:
        shot && typeof shot === "object" && shot.path ? String(shot.path) : shot ? String(shot).slice(0, 300) : null,
      argHint,
      timestamp: now(),
    };
    if (notify) {
      try {
        notify(payload);
      } catch (_) {
        /* notify channel down ≠ sentinel error — non-fatal, expected; safe to ignore */
      }
    }
  }

  return {
    observe,
    get state() {
      return {
        inFlight,
        trippedTotal,
        stallAfterMs: cfg.stallAfterMs,
        watchCount: watch.size,
      };
    },
  };
}

// Shared instance — executor constructor injects real screenshot + notify.
let _shared = null;
function sharedStallSentinel(deps) {
  if (!_shared) _shared = createStallSentinel(deps || {});
  return _shared;
}

module.exports = {
  createStallSentinel,
  sharedStallSentinel,
  DEFAULT_WATCH,
  DEFAULTS,
};
