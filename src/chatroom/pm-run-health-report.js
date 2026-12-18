/**
 * PM run Z2 — stream-death + cascade-failover health reporting block.
 * Extracted verbatim from relay-pm-run.js (AME C462 knife-6).
 * Documented transforms (this -> relay ×20): config / healthMonitor /
 * smartRouter / _notifyDesktop. Pure side-effect reporting (health monitor +
 * smart router records + desktop failover banner); zero write-backs to zone
 * locals. Params mirror the zone's live bindings.
 * 2026-11-18 (debt row, Fay3): CC34→30 — split into three single-owner
 * helpers (_reportStreamDeath / _reportCascadeFailover /
 * _reportFinalRouteStatus); bodies moved verbatim.
 */

const logger = require("../runtime/logger");
const { _resolvePrimaryProvider } = require("./relay-config-helpers");

// Z2a — mid-task stream death: report the dead key so it stops being re-picked.
function _reportStreamDeath({ relay, yarResult, _activeRouteKey, _deriveFailureStatus }) {
  // FIX 2026-09-14 (Brian): a stream that died mid-task never threw, so the dead
  // key was never reported to the health monitor and got re-picked every turn
  // (quota/billing storms -> "agent stops mid-task" for the user).
  // 2026-09-14 FIX: fall back to the active key when _activeRouteKey is
  // null (smart-router pre-sort skipped) — otherwise a dead key was never
  // reported and got re-picked on every following turn.
  const _deadRouteKey =
    _activeRouteKey ||
    (relay.healthMonitor &&
    typeof relay.healthMonitor._keyId === "function" &&
    Array.isArray(relay.config?.apiKeys) &&
    relay.config.apiKeys[0]
      ? relay.healthMonitor._keyId(relay.config.apiKeys[0])
      : null);
  if (
    !yarResult.cascadeFailover &&
    yarResult.streamErrorRetryable &&
    _deadRouteKey &&
    relay.healthMonitor &&
    typeof relay.healthMonitor.reportFailure === "function"
  ) {
    try {
      const _se = new Error(String(yarResult.streamError || "stream error").slice(0, 300));
      // B1: truthful status -- never fabricate 429 (see _deriveFailureStatus).
      // Only stamp a status when the message actually identifies one; otherwise
      // let the monitor's message-based classifier decide.
      const _seStatus = _deriveFailureStatus(_se.message);
      if (_seStatus !== null) {
        _se.status = _seStatus;
        _se.code = _seStatus;
      }
      relay.healthMonitor.reportFailure(_deadRouteKey, _se);
      console.warn(
        `[SmartRouter] Mid-task stream death reported for ${_deadRouteKey} — cooling down (${String(yarResult.streamError || "").slice(0, 120)})`,
      );
    } catch (_se) {
      logger.debug("[SmartRouter] health report for stream death failed: " + ((_se && _se.message) || String(_se)));
    }
  }
}

// Z2b — cascade failover: record route failure + desktop failover banner.
function _reportCascadeFailover({ relay, yarResult, _activeRouteKey, _deriveFailureStatus }) {
  // SmartRouter: record success/failure based on whether cascade failover occurred.
  // Cascade failover means the original route FAILED — record it so future messages skip it; the alternate route succeeded — don't touch it.
  if (yarResult.cascadeFailover && _activeRouteKey && relay.smartRouter) {
    relay.smartRouter.recordFailure(_activeRouteKey);
    if (relay.healthMonitor) {
      // Pass a proper error object so the classifier can decode it
      const _cascErr = new Error(
        "cascade_failover: " +
          (yarResult.cascadeFailover.from || "unknown") +
          " → " +
          (yarResult.cascadeFailover.to || "unknown"),
      );
      // B1: prefer the REAL underlying cause carried on the cascade event,
      // then derive a truthful status from it. Never fabricate 429.
      const _cascCause = (yarResult.cascadeFailover && yarResult.cascadeFailover.error) || "";
      if (_cascCause) {
        _cascErr.message = _cascErr.message + " | cause: " + String(_cascCause).slice(0, 200);
      }
      const _cascStatus =
        yarResult.cascadeFailover && Number.isFinite(Number(yarResult.cascadeFailover.status))
          ? Number(yarResult.cascadeFailover.status)
          : _deriveFailureStatus(_cascErr.message);
      if (_cascStatus !== null) {
        _cascErr.status = _cascStatus;
        _cascErr.code = _cascStatus;
      }
      relay.healthMonitor.reportFailure(_activeRouteKey, _cascErr);
    }
    logger.debug(
      `[SmartRouter] Cascade failover recorded — degrading ${_activeRouteKey} → ${yarResult.cascadeFailover.to}`,
    );
    // Notify desktop UI — same event the Engine uses for its failover banner
    // Fixed (badge incident): probe lives in relay-config-helpers (single owner).
    const _primaryProvider = _resolvePrimaryProvider(relay);
    const _targetProv = String(yarResult.cascadeFailover.to || "").toLowerCase();
    const _isPrimaryTarget = !!(_primaryProvider && _targetProv === String(_primaryProvider).toLowerCase());
    if (!_isPrimaryTarget) {
      relay._notifyDesktop("failover", {
        from: yarResult.cascadeFailover.from,
        to: yarResult.cascadeFailover.to,
        error: "quota/limit",
      });
    } else {
      logger.debug(`[SmartRouter] Cascade landed on user's primary (${_primaryProvider}) — no failover badge`);
    }
  }
}

// Z2c — all-providers-failed banner, else record route success.
function _reportFinalRouteStatus({ relay, yarResult, _activeRouteKey }) {
  // Check if ALL providers failed (no provider in result)
  if (!yarResult.provider && !yarResult.cascadeFailover) {
    relay._notifyDesktop("failover", {
      from: _activeRouteKey || "all providers",
      to: "all-failed",
      error: yarResult.error || "All providers exhausted",
    });
  } else if (_activeRouteKey && relay.smartRouter) {
    relay.smartRouter.recordSuccess(_activeRouteKey);
    if (relay.healthMonitor) relay.healthMonitor.reportSuccess(_activeRouteKey);
  }
}

function reportRunHealth({ relay, yarResult, _activeRouteKey, _deriveFailureStatus }) {
  _reportStreamDeath({ relay, yarResult, _activeRouteKey, _deriveFailureStatus });
  _reportCascadeFailover({ relay, yarResult, _activeRouteKey, _deriveFailureStatus });
  _reportFinalRouteStatus({ relay, yarResult, _activeRouteKey });
}

module.exports = { reportRunHealth };
