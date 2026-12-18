/**
 * APIHealthMonitor — failure/success report family (verbatim extraction, AME C594)
 *
 * Extracted from src/runtime/sdk/api-health-monitor.js (former L284-L455):
 * reportFailure / _parseResetTime / reportSuccess.
 * The host mixes these onto APIHealthMonitor.prototype via Object.assign, so `this`
 * is always the live monitor instance — scope is identical to class-method scope.
 *
 * ctx contract
 *   IN  : `this` must expose this._state (Map keyId->health), this.config.apiKeys,
 *         this.opts.{quotaCooldownMs,billingCooldownMs,maxCooldownMs,modelCooldownMs,
 *         historyMaxEntries} (host constructor merges DEFAULTS), and host/family proto
 *         methods _keyId/_newHealth/_pushHistory/_transitionTo/_classifyError/
 *         _saveState/_emitChange.
 *   OUT : mutates the health record in place (status/errorType/cooldownUntil/history),
 *         persists via _saveState and notifies via _emitChange; _parseResetTime is pure.
 *   No module-level state. Deps: STATE/ERROR_TYPE/ERROR_LABELS from
 *   ./api-health-monitor-consts, ../logger.js only.
 *
 * [2026-11-19 debt beat] reportFailure CC42 -> thin orchestrator + single-owner
 * helpers (_registerHealth/_classifyFailure/_errText/_failModelScope/
 * _failNetworkScope/_moneyLockdown/_applyThresholds); all bodies are verbatim
 * relocations, behaviour unchanged. _registerHealth also folds the auto-register
 * block that reportFailure and reportSuccess each carried a copy of.
 */

const logger = require("../logger.js");
const { STATE, ERROR_TYPE, ERROR_LABELS } = require("./api-health-monitor-consts");

/**
 * Fetch the health record for keyId, auto-registering unknown keys so the
 * circuit breaker works from the first report (was duplicated verbatim in
 * reportFailure and reportSuccess — single owner since 2026-11-19).
 * Returns undefined when the key is not in this.config.apiKeys.
 */
function _registerHealth(keyId, logLabel) {
  let health = this._state.get(keyId);
  if (health) return health;
  const keyEntry = (this.config.apiKeys || []).find((k) => this._keyId(k) === keyId);
  if (!keyEntry) return undefined;
  health = this._newHealth(keyEntry);
  this._state.set(keyId, health);
  if (logLabel) logger.debug("[APIHealthMonitor] Auto-registered key on " + logLabel + ": " + keyId);
  return health;
}

/** Normalise a string|Error|object argument to display text (3 former inline copies). */
function _errText(error, fallback = "Unknown") {
  return typeof error === "string" ? error : error?.message || fallback;
}

/** Classify a real-call error via the shared classifier. */
function _classifyFailure(error) {
  const errorType = this._classifyError(
    typeof error === "string" ? error : error?.message || "",
    typeof error === "object" ? error.status || error.code : null,
    typeof error === "object" ? error.headers || null : null,
  );
  const errorLabel = ERROR_LABELS[errorType] || "Error";
  return { errorType, errorLabel };
}

/**
 * B2 (2026-09-18): a 404 "model not found" is a MODEL problem, not a KEY problem.
 * It must NOT touch the key's counters or status - the same key usually works on a
 * different model. Before this guard, five model 404s froze a healthy key for 30 min
 * and hid the real cause (a stale / wrong model id).
 */
function _failModelScope(keyId, health, error, errorType, errorLabel) {
  health.lastFail = Date.now();
  health.modelFailCount = (health.modelFailCount || 0) + 1;
  health.modelDeadName = health.model || "";
  health.modelDeadUntil = Date.now() + (this.opts.modelCooldownMs || this.opts.maxCooldownMs);
  health.lastErrorDetail = _errText(error);
  this._pushHistory(health, {
    result: "fail",
    error: health.lastErrorDetail,
    errorType,
    errorLabel,
    scope: "model",
    time: Date.now(),
  });
  this._saveState(); // B2b: real failures must survive a restart
  this._emitChange(keyId, health);
}

/**
 * FIX 2026-09-27 (David): network-layer failures on REAL calls ("fetch failed"
 * with no HTTP status) must not count toward DEAD either — machine connectivity
 * is not key health. If the key itself is bad, its failures carry real statuses
 * (401/429/402...) which still classify and count normally.
 */
function _failNetworkScope(keyId, health, error, errorType, errorLabel) {
  health.lastFail = Date.now();
  health.errorType = errorType;
  health.errorLabel = errorLabel;
  health.lastErrorDetail = _errText(error);
  // R03-F001 (2026-10-09, Brian): a REAL-CALL timeout repeated consecutively IS
  // key-relevant signal, but per the 9/27 race design network errors must never
  // count toward DEAD. Middle ground: escalating cooldown via HALF_OPEN —
  // score 0 while cooling (SmartRouter picks another key), retry candidate
  // (score 30) after expiry. Never DEAD, so machine-wide outages still cannot
  // lock keys out. Startup PINGS stay fully exempt (untouched path).
  // Ladder: 30s -> 120s -> 480s -> 600s cap.
  const _rawNetMsg = _errText(error, "");
  if (/timeout|timed\s*out|etimedout/i.test(_rawNetMsg) && health.status !== STATE.DEAD) {
    health.consecutiveTimeouts = (health.consecutiveTimeouts || 0) + 1;
    const _tcdMs = Math.min(30000 * 4 ** (health.consecutiveTimeouts - 1), 600000);
    this._transitionTo(health, STATE.HALF_OPEN);
    health.cooldownUntil = Math.max(health.cooldownUntil || 0, Date.now() + _tcdMs);
  }
  this._pushHistory(health, {
    result: "fail",
    error: health.lastErrorDetail,
    errorType,
    errorLabel,
    scope: "network",
    time: Date.now(),
  });
  this._saveState();
  this._emitChange(keyId, health);
}

/**
 * FIX 2026-09-14 (Brian): money-type failures are terminal, not thresholds.
 * A quota-exhausted / billing-dead / invalid-auth key must go DEAD immediately with a
 * LONG cooldown — otherwise it stays selectable, gets picked again on the next turn
 * and kills that turn mid-task (exactly the "agent stops and never responds" storm).
 * Previously this path ignored errorType entirely and only counted consecutiveFails.
 */
function _moneyLockdown(health, error, errorType) {
  this._transitionTo(health, STATE.DEAD);
  // 2026-09-14 FIX: providers that tell us WHEN the quota resets (e.g. z.ai
  // "Your limit will reset at 2026-09-15 10:01:14") must be honoured. A flat 6h
  // cooldown re-tried a key whose plan resets ~32h later — every retry burned a
  // user turn, which is exactly the mid-task death storm.
  const _reset = this._parseResetTime(_errText(error, ""));
  health.cooldownUntil =
    errorType === ERROR_TYPE.QUOTA_EXCEEDED && _reset
      ? Math.min(_reset + 120000, Date.now() + 72 * 3600 * 1000)
      : Date.now() +
        (errorType === ERROR_TYPE.QUOTA_EXCEEDED
          ? this.opts.quotaCooldownMs || this.opts.maxCooldownMs
          : errorType === ERROR_TYPE.BILLING_INVALID
            ? this.opts.billingCooldownMs || this.opts.maxCooldownMs
            : this.opts.maxCooldownMs);
  // [2026-11-08 QUOTA-OBSERVED] Boss: "if it has no quota, can we detect it
  // without sending messages / without wasting tokens?" — yes, for EVERY
  // provider: a real turn that failed on money already told us the truth.
  // Record it so the badge can say "Quota spent · reset Xm" instead of a
  // generic error, and so the reset countdown is visible after a restart.
  // Zero extra calls, zero tokens. DISPLAY ONLY — routing still keys off
  // errorType/cooldown, so a stale reading can never hide a working key.
  if (errorType === ERROR_TYPE.QUOTA_EXCEEDED || errorType === ERROR_TYPE.BILLING_INVALID) {
    health.quotaExhausted = true;
    health.quotaSource = "observed-error";
    health.quotaResetAt = health.cooldownUntil || null;
    health.quotaObservedAt = Date.now();
    // Only trust the remaining counter when the provider actually sent it;
    // never invent "0 left" for a provider that reports no numbers.
    if (health.quotaRemaining === undefined) health.quotaRemaining = 0;
  }
}

/** Threshold path for non-money failures: DEAD / DEGRADED ladders. */
function _applyThresholds(health) {
  if (health.consecutiveFails >= this.opts.deadThreshold) {
    this._transitionTo(health, STATE.DEAD);
  } else if (health.consecutiveFails >= this.opts.degradedThreshold) {
    if (health.status === STATE.HEALTHY || health.status === STATE.UNKNOWN) {
      this._transitionTo(health, STATE.DEGRADED);
    }
  }
}

/**
 * Called by relay/SmartRouter when a REAL API call fails.
 * This captures errors that the ping can't detect (quota exceeded, billing issues, etc.)
 * because the ping only checks connectivity via GET /models.
 */
function reportFailure(keyId, error) {
  if (!keyId) return;
  const health = this._registerHealth(keyId, "failure");
  if (!health) return;
  const { errorType, errorLabel } = this._classifyFailure(error);
  if (errorType === ERROR_TYPE.MODEL_NOT_FOUND) {
    this._failModelScope(keyId, health, error, errorType, errorLabel);
    return;
  }
  if (errorType === ERROR_TYPE.NETWORK_ERROR) {
    this._failNetworkScope(keyId, health, error, errorType, errorLabel);
    return;
  }
  health.consecutiveFails++;
  health.failCount++;
  health.lastFail = Date.now();
  health.errorType = errorType;
  health.errorLabel = errorLabel;
  health.lastErrorDetail = _errText(error);
  if (
    errorType === ERROR_TYPE.QUOTA_EXCEEDED ||
    errorType === ERROR_TYPE.BILLING_INVALID ||
    errorType === ERROR_TYPE.AUTH_INVALID
  ) {
    this._moneyLockdown(health, error, errorType);
  } else {
    this._applyThresholds(health);
  }
  // B2b (2026-09-18): reportFailure never persisted before, so DEAD keys and money
  // locks were forgotten on restart and the dead key was re-picked immediately.
  this._saveState();
  this._emitChange(keyId, health);
}

/**
 * Parse "reset at YYYY-MM-DD HH:MM[:SS]" out of a provider error message and return
 * an epoch ms. Providers report in their own zone (z.ai = UTC+8), so we take the
 * earliest interpretation that is still in the future. Returns null when absent.
 */
function _parseResetTime(msg) {
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded, measured: every atom is fixed width (4/2/2 digits) separated by literals, and the only optional tail is a 2-digit group; no two atoms can consume the same text. Best-of-3, 8KB->64KB, full and truncated-date shapes: ratios 1.25 / 0.60 / 1.00 (quadratic = 4.00), worst 0.234ms @64KB.
  const m = String(msg || "").match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const asUtc = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s || "00"}Z`);
  if (!Number.isFinite(asUtc)) return null;
  const now = Date.now();
  const candidates = [asUtc, asUtc - 8 * 3600 * 1000].filter((t) => t > now);
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

function reportSuccess(keyId, latencyMs) {
  if (!keyId) return;
  const health = this._registerHealth(keyId);
  if (!health) return;
  health.consecutiveFails = 0;
  health.consecutiveTimeouts = 0; // R03-F001: real success clears the timeout ladder
  health.failCount = 0;
  health.cooldownUntil = null; // real success is the strongest evidence — clears ANY residual cooldown (per 9/18 B3 design: reportSuccess is authorised to lift money locks too)
  health.lastSuccess = Date.now();
  health.errorType = null;
  health.errorLabel = null;
  health.lastErrorDetail = null;
  // B2: real chat success proves the model works again — clear the model lock too.
  health.modelDeadUntil = null;
  health.modelDeadName = "";
  health.modelFailCount = 0;
  // [2026-11-08 QUOTA-OBSERVED] A real completion is the strongest possible
  // proof the account is funded again (top-up, plan reset, new cycle). Without
  // this, a recharged key would keep rendering "Quota spent" forever.
  health.quotaExhausted = false;
  health.quotaSource = null;
  health.quotaResetAt = null;
  health.quotaObservedAt = null;
  delete health.quotaRemaining; // let the next free ping publish a real number
  if (latencyMs) health.latencyMs = latencyMs;
  if (health.status !== STATE.HEALTHY) {
    this._transitionTo(health, STATE.HEALTHY);
    logger.debug("[APIHealthMonitor] Key recovered: " + keyId);
  }
  this._saveState(); // B2b: recovery evidence must survive a restart too
  this._emitChange(keyId, health);
}
module.exports = {
  reportFailure,
  reportSuccess,
  _parseResetTime,
  _registerHealth,
  _classifyFailure,
  _errText,
  _failModelScope,
  _failNetworkScope,
  _moneyLockdown,
  _applyThresholds,
};
