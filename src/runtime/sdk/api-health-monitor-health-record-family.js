/**
 * APIHealthMonitor — health-state record family (verbatim extraction, AME C593)
 *
 * Extracted byte-for-byte from src/runtime/sdk/api-health-monitor.js (former L583-L832):
 * _newHealth / _getOrCreateHealth / _isMoneyLocked / _recordCheckSuccess /
 * _recordCheckFailure / _transitionTo / _classifyError / _pushHistory.
 * The host mixes these onto APIHealthMonitor.prototype via Object.assign, so `this`
 * is always the live monitor instance — scope is identical to class-method scope.
 *
 * ctx contract
 *   IN  : `this` must expose opts.{degradedThreshold,deadThreshold,halfOpenCooldownMs,
 *         recoveryCooldownMs,maxCooldownMs,quotaCooldownMs,billingCooldownMs,historyMaxEntries}
 *         (host constructor merges DEFAULTS), this._state (Map keyId->health),
 *         and host proto method _keyId.
 *   OUT : mutates the health record in place (status/errorType/errorLabel/cooldownUntil/
 *         history); _classifyError is pure and returns an ERROR_TYPE key.
 *   No module-level state. Deps: STATE/ERROR_TYPE from ./api-health-monitor-consts,
 *   ../logger.js only.
 */

const logger = require("../logger.js");
const { STATE, ERROR_TYPE, ERROR_LABELS } = require("./api-health-monitor-consts");

// ── Health state management ─────────────────────────────────────

function _newHealth(keyEntry) {
  return {
    keyId: this._keyId(keyEntry),
    provider: keyEntry.provider,
    model: keyEntry.model || "",
    status: STATE.UNKNOWN,
    failCount: 0,
    consecutiveFails: 0,
    consecutiveTimeouts: 0, // R03-F001: real-call timeout ladder
    lastFail: null,
    lastSuccess: null,
    lastCheck: null,
    cooldownUntil: null,
    errorType: null,
    errorLabel: null,
    lastErrorDetail: null,
    latencyMs: null,
    // B2 (2026-09-18): model-scoped lockout. A dead MODEL is not a dead KEY.
    modelDeadUntil: null,
    modelDeadName: "",
    modelFailCount: 0,
    history: [],
  };
}

function _getOrCreateHealth(keyEntry) {
  const keyId = this._keyId(keyEntry);
  if (!this._state.has(keyId)) this._state.set(keyId, this._newHealth(keyEntry));
  return this._state.get(keyId);
}

/**
 * 2026-09-18 (Brian, B3): true while a key is locked out by a money/identity
 * problem whose cooldown has NOT expired. Quota / billing / auth failures are
 * invisible to the free GET /models ping, so a ping pass must never clear them.
 */
function _isMoneyLocked(health, now = Date.now()) {
  if (!health) return false;
  if (health.status !== STATE.DEAD && health.status !== STATE.HALF_OPEN) return false;
  const t = health.errorType;
  if (t !== ERROR_TYPE.QUOTA_EXCEEDED && t !== ERROR_TYPE.BILLING_INVALID && t !== ERROR_TYPE.AUTH_INVALID)
    return false;
  return !!(health.cooldownUntil && health.cooldownUntil > now);
}

function _recordCheckSuccess(health, latencyMs, viaPing, headers) {
  // [2026-11-04] The ping path measured latencyMs and then dropped it on the
  // floor — only reportSuccess() ever wrote health.latencyMs, so the API tab
  // showed "Healthy" with NO milliseconds for every key that had only been
  // pinged (GLM / DeepSeek), while OpenAI keys that had a real call showed ms.
  // Record it here too: one field, both paths, UI stops lying by omission.
  if (latencyMs) health.latencyMs = latencyMs;

  // [2026-11-08 QUOTA-VISIBILITY] Zero-token quota signal. Every provider ping
  // uses GET /models (no tokens burned), and that response carries rate-limit
  // headers — but the success path dropped them, so a key with an exhausted
  // credit balance still rendered "Healthy" in the API tab. Persist what the
  // provider told us so the badge can show "0 left" instead of lying.
  // DISPLAY ONLY: these fields never influence key selection — SmartRouter still
  // routes on real-call failures, so a misleading header can never stall a turn.
  if (headers) {
    const _rem = headers["x-ratelimit-remaining"];
    if (_rem !== undefined && _rem !== null) {
      health.quotaRemaining = _rem;
      health.quotaExhausted = _rem === "0" || _rem === 0;
    }
    const _reset = headers["x-ratelimit-reset"];
    if (_reset !== undefined && _reset !== null) {
      const _n = Number(_reset);
      // Some providers send epoch seconds, others delta-seconds.
      health.quotaResetAt = Number.isFinite(_n) && _n > 1e9 ? _n * 1000 : Date.now() + _n * 1000;
    }
    const _retry = headers["retry-after"];
    if (_retry !== undefined && _retry !== null) {
      const _n = Number(_retry);
      if (Number.isFinite(_n)) health.retryAfterAt = Date.now() + _n * 1000;
    }
  }
  // 2026-09-18 (Brian, B3): never let a passive connectivity ping lift a
  // money/identity lockdown. Only reportSuccess (a real chat call that actually
  // worked) or an explicit forced test may do that.
  if (viaPing && this._isMoneyLocked(health, Date.now())) {
    this._pushHistory(health, { result: "skip", reason: "money-lockdown", latencyMs, time: Date.now() });
    logger.debug("[APIHealthMonitor] " + health.keyId + ": ping pass ignored - money/identity lockdown still active");
    return;
  }
  health.consecutiveFails = 0;
  health.failCount = 0;
  health.lastSuccess = Date.now();
  health.errorType = null;
  health.errorLabel = null;
  health.lastErrorDetail = null;
  health.netErrorAt = null;
  health.netErrorDetail = null;
  if (health.status !== STATE.HEALTHY) this._transitionTo(health, STATE.HEALTHY);
  this._pushHistory(health, { result: "pass", latencyMs, time: Date.now() });
}

function _recordCheckFailure(health, errorType, errorMsg, errorLabel) {
  // FIX 2026-09-27 (David): network-layer errors are machine connectivity issues,
  // NOT key health. They must never accumulate toward DEAD — a startup race (network
  // stack not ready) marked every key dead simultaneously and passive recovery never
  // lifted it, freezing the user's preference 1 & 2. Record + surface, never count.
  if (errorType === ERROR_TYPE.NETWORK_ERROR) {
    health.lastFail = Date.now();
    // FIX 2026-12-10 (A6 kill-restart-offline-quota, ledger row 95): the machine being offline is
    // not evidence about the KEY. Overwriting errorType here erased a quota/billing/auth lock, and
    // because both revival gates only admit those three types the key was then never re-probed —
    // a key that drained once stayed dead until the user edited it. Keep the lock; record the
    // outage beside it (the history entry below still carries it, scope "network").
    const _lockedType =
      health.errorType === ERROR_TYPE.QUOTA_EXCEEDED ||
      health.errorType === ERROR_TYPE.BILLING_INVALID ||
      health.errorType === ERROR_TYPE.AUTH_INVALID;
    if (!_lockedType) {
      health.errorType = errorType;
      health.errorLabel = errorLabel || ERROR_LABELS[errorType] || "Error";
      health.lastErrorDetail = (errorMsg || "").substring(0, 200);
    }
    health.netErrorAt = Date.now();
    health.netErrorDetail = (errorMsg || "").substring(0, 200);
    this._pushHistory(health, {
      result: "fail",
      error: health.lastErrorDetail,
      errorType,
      errorLabel: health.errorLabel,
      scope: "network",
      time: Date.now(),
    });
    return;
  }
  health.consecutiveFails++;
  health.failCount++;
  health.lastFail = Date.now();
  health.errorType = errorType;
  health.errorLabel = errorLabel || ERROR_LABELS[errorType] || "Error";
  health.lastErrorDetail = (errorMsg || "").substring(0, 200);

  if (errorType === ERROR_TYPE.AUTH_INVALID) {
    this._transitionTo(health, STATE.DEAD);
    health.cooldownUntil = Date.now() + this.opts.maxCooldownMs;
  } else if (errorType === ERROR_TYPE.BILLING_INVALID) {
    this._transitionTo(health, STATE.DEAD);
    health.cooldownUntil = Date.now() + (this.opts.billingCooldownMs || this.opts.maxCooldownMs);
  } else if (errorType === ERROR_TYPE.QUOTA_EXCEEDED) {
    // FIX 2026-09-14 (Brian): immediate DEAD + 6h cooldown. Previously quota fell to the
    // generic exponential path (needs several failures, caps at 30 min) so an exhausted
    // key kept being handed to the next turn, which then died mid-task.
    // [2026-12-05 Hugo] 6h is still too short when the provider STATES its reset ("…after 2026-12-07 20:51:27"):
    // the key came back inside the same exhausted window, the turn died mid-task again, and a degraded completion
    // arrived as gibberish. Park until the stated time (bounded), so routing moves to a provider that works.
    this._transitionTo(health, STATE.DEAD);
    const _baseQuota = Date.now() + (this.opts.quotaCooldownMs || this.opts.maxCooldownMs);
    let _statedReset = 0;
    try {
      const { parseQuotaResetMs } = require("./quota-reset-parse");
      _statedReset = parseQuotaResetMs(errorMsg);
    } catch (e) {
      // best-effort: parser is pure and total, so this is unreachable in practice; the fixed window still applies and
      // the failure stays counted + visible (census: an accounting call, not an empty catch).
      this._statedResetParseFailed = (this._statedResetParseFailed || 0) + 1;
      // direct debug call (the counter above is the accounting; this is the trace)
      require("../logger").debug(
        "[APIHealth] quota-reset parse failed, keeping the fixed cooldown: " + ((e && e.message) || e),
      );
    }
    health.cooldownUntil = Math.max(_baseQuota, _statedReset || 0);
  } else if (health.consecutiveFails >= this.opts.deadThreshold) {
    this._transitionTo(health, STATE.DEAD);
    health.cooldownUntil =
      Date.now() +
      Math.min(
        this.opts.halfOpenCooldownMs * 2 ** (health.consecutiveFails - this.opts.deadThreshold),
        this.opts.maxCooldownMs,
      );
  } else if (health.consecutiveFails >= this.opts.degradedThreshold) {
    if (health.status === STATE.HEALTHY || health.status === STATE.UNKNOWN) this._transitionTo(health, STATE.DEGRADED);
  }

  this._pushHistory(health, {
    result: "fail",
    error: health.lastErrorDetail,
    errorType,
    errorLabel: health.errorLabel,
    time: Date.now(),
  });
}

function _transitionTo(health, newStatus) {
  if (health.status === newStatus) return;
  logger.debug("[APIHealthMonitor] " + health.keyId + ": " + health.status + " -> " + newStatus);
  health.status = newStatus;
  if (newStatus === STATE.DEAD && !health.cooldownUntil)
    health.cooldownUntil = Date.now() + this.opts.recoveryCooldownMs;
}

/**
 * Rich error classification — reads HTTP status, error message, and rate-limit headers.
 * Catches: quota, auth, billing, model-not-found, rate-limit, server, network errors.
 * Single-owner chain (debt row 219): _classifyByStatus owns every HTTP-status family,
 * _isNetworkFailure owns the no-status network gate (incl. undici NaN), _classifyByMessage
 * owns the message-only fallback ladder; _classifyError only sequences them and owns the
 * two cross-cutting wins (quota markers over generic 429, x-ratelimit-remaining: 0).
 */
function _classifyByStatus(code, msg) {
  // 429: Too Many Requests
  if (code === 429) {
    // "rate limit" is more specific than "exceeded" — check it first
    if (msg.includes("rate limit") || msg.includes("too many")) return ERROR_TYPE.RATE_LIMITED;
    if (
      msg.includes("quota") ||
      msg.includes("insufficient") ||
      msg.includes("credit") ||
      msg.includes("balance") ||
      msg.includes("billing") ||
      msg.includes("exhaust")
    )
      return ERROR_TYPE.QUOTA_EXCEEDED;
    return ERROR_TYPE.RATE_LIMITED;
  }

  // 401/403: Auth failures
  if (code === 401) {
    if (msg.includes("billing") || msg.includes("payment") || msg.includes("card")) return ERROR_TYPE.BILLING_INVALID;
    return ERROR_TYPE.AUTH_INVALID;
  }
  if (code === 403) {
    if (msg.includes("billing") || msg.includes("payment") || msg.includes("suspended"))
      return ERROR_TYPE.BILLING_INVALID;
    return ERROR_TYPE.AUTH_INVALID;
  }

  // 404: Model not found
  if (code === 404) {
    if (msg.includes("model")) return ERROR_TYPE.MODEL_NOT_FOUND;
    return ERROR_TYPE.AUTH_INVALID; // Could be wrong endpoint
  }

  // 400: Bad request — might indicate deprecated model, invalid params, or auth issue
  if (code === 400) {
    if (msg.includes("model") || msg.includes("does not exist")) return ERROR_TYPE.MODEL_NOT_FOUND;
    if (msg.includes("api key") || msg.includes("invalid argument") || msg.includes("not valid"))
      return ERROR_TYPE.AUTH_INVALID;
    return ERROR_TYPE.INVALID_REQUEST;
  }

  // 402: Payment required — check message for quota vs billing
  if (code === 402) {
    if (msg.includes("quota") || msg.includes("insufficient") || msg.includes("limit"))
      return ERROR_TYPE.QUOTA_EXCEEDED;
    return ERROR_TYPE.BILLING_INVALID;
  }

  // 5xx: Server errors
  if (code >= 500) return ERROR_TYPE.SERVER_ERROR;

  return null;
}

function _isNetworkFailure(code, msg) {
  // Network errors — only when message clearly indicates network issue or explicit status 0 with no recognisable error type
  // FIX 2026-09-27 (David): undici "fetch failed" arrives with NO status code
  // (Number(undefined)=NaN), so `code === 0` never matched and real network errors
  // fell through to UNKNOWN — 5 UNKNOWNs then marked healthy keys DEAD (the startup
  // network race killed every zai-coding key at once). NaN now enters the gate too.
  return (
    (code === 0 || Number.isNaN(code)) &&
    (msg.includes("timeout") ||
      msg.includes("abort") ||
      msg.includes("econnrefused") ||
      msg.includes("enotfound") ||
      msg.includes("dns") ||
      msg.includes("socket") ||
      msg.includes("network") ||
      msg.includes("fetch failed"))
  );
}

function _classifyByMessage(msg) {
  // Message-based fallback classification (order matters — more specific first)
  if (msg.includes("rate limit") || msg.includes("too many")) return ERROR_TYPE.RATE_LIMITED;
  if (
    msg.includes("quota") ||
    msg.includes("insufficient") ||
    msg.includes("exceeded") ||
    msg.includes("exhaust") ||
    msg.includes("monthly limit") ||
    msg.includes("weekly limit")
  )
    return ERROR_TYPE.QUOTA_EXCEEDED;
  if (msg.includes("invalid api key") || msg.includes("authentication") || msg.includes("unauthorized"))
    return ERROR_TYPE.AUTH_INVALID;
  if (msg.includes("billing") || msg.includes("payment") || msg.includes("suspended"))
    return ERROR_TYPE.BILLING_INVALID;
  if (msg.includes("model") && (msg.includes("not found") || msg.includes("does not exist")))
    return ERROR_TYPE.MODEL_NOT_FOUND;
  if (msg.includes("server error") || msg.includes("bad gateway") || msg.includes("internal server"))
    return ERROR_TYPE.SERVER_ERROR;

  return null;
}

function _classifyError(errorMsg, statusCode, headers) {
  const msg = (errorMsg || "").toLowerCase();
  const code = Number(statusCode);

  // FIX 2026-09-14 (Brian): OpenAI reports quota exhaustion as HTTP 429 with
  // insufficient_quota / credit_balance_exhausted. These markers must win over the
  // generic 429 mapping — otherwise an exhausted account is mistaken for a transient
  // rate limit, gets re-selected after 30 min, and kills user turns mid-task.
  if (/credit_balance_exhausted|insufficient_quota|no credits remaining|exceeded your current quota/.test(msg))
    return ERROR_TYPE.QUOTA_EXCEEDED;

  // Rate limit headers: x-ratelimit-remaining: 0
  if (headers?.["x-ratelimit-remaining"] === "0") return ERROR_TYPE.RATE_LIMITED;

  const statusHit = _classifyByStatus(code, msg);
  if (statusHit) return statusHit;
  if (_isNetworkFailure(code, msg)) return ERROR_TYPE.NETWORK_ERROR;
  return _classifyByMessage(msg) || ERROR_TYPE.UNKNOWN;
}

function _pushHistory(health, entry) {
  health.history.push(entry);
  if (health.history.length > this.opts.historyMaxEntries)
    health.history = health.history.slice(-this.opts.historyMaxEntries);
}

module.exports = {
  _newHealth,
  _getOrCreateHealth,
  _isMoneyLocked,
  _recordCheckSuccess,
  _recordCheckFailure,
  _transitionTo,
  _classifyError,
  _pushHistory,
};
