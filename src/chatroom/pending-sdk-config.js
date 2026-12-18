"use strict";
/**
 * pending-sdk-config.js — single owner for "key saved before relay.yar existed".
 *
 * [Debt 31.1 / 2026-11-22] save-api-keys hot-reloaded the SDK agent behind TWO
 * silent guards — `if (getRelay())` and `if (getRelay().yar ...)` in
 * src/ipc/personality-handlers.js. chatroomRelay is a module-load singleton
 * (src/chatroom/relay.js:638) so the first guard is nearly always true, but
 * `relay.yar` only exists after the async init wiring finishes
 * (relay-init-wiring.js:246) and is set to null PERMANENTLY when YAR
 * construction throws ("Init error (non-fatal)"). In that window the key was
 * persisted to config.json and NOTHING told the SDK layer — the very next turn
 * failed with `[SDK:Providers] No API key or trial token configured` until
 * restart, with zero user-visible signal (measured on UAT 9280).
 *
 * This module is the ONE owner for that gap:
 *   producer — save-api-keys: relay exists but yar absent → setPendingSdkConfig
 *   consumer — relay-init-wiring: right after a live YAR exists → take + apply
 *
 * Bounded: only the LAST pending config is kept (a key save replaces the whole
 * set; queueing a history of them has no meaning and risks applying stale
 * routing). Never throws — apply failures are returned to the caller, which
 * owns the bounded warn (this module stays logger-free and electron-free so
 * unit tests run plain node). A call with no live agent does NOT consume the
 * pending config — only a successful or attempted apply consumes it.
 */

let _pending = null;

function setPendingSdkConfig(config, why) {
  _pending = {
    config,
    why: String(why || "relay.yar not ready at save time"),
    at: new Date().toISOString(),
  };
}

function hasPendingSdkConfig() {
  return _pending !== null;
}

/**
 * Take (consume) the pending config and apply it to a live SDK agent via its
 * public updateConfig seam. Returns { applied, error } — error is a string
 * when the apply threw or no live agent was given; null otherwise.
 */
function takeAndApplyPendingSdkConfig(agent) {
  if (!agent || typeof agent.updateConfig !== "function") {
    return { applied: false, error: "no live SDK agent to apply pending config to" };
  }
  const pending = _pending;
  _pending = null;
  if (!pending) return { applied: false, error: null };
  try {
    agent.updateConfig(pending.config);
    return { applied: true, error: null, why: pending.why };
  } catch (e) {
    return { applied: false, error: e && e.message ? e.message : String(e) };
  }
}

/** Test seam only — never call from production code. */
function _resetPendingSdkConfig() {
  _pending = null;
}

module.exports = {
  setPendingSdkConfig,
  hasPendingSdkConfig,
  takeAndApplyPendingSdkConfig,
  _resetPendingSdkConfig,
};
