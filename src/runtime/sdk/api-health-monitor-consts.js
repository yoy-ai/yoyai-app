/**
 * APIHealthMonitor — shared circuit-breaker consts (AME C593, p3-162 dual-const pattern)
 *
 * Verbatim lift from src/runtime/sdk/api-health-monitor.js so the host and the
 * extracted health-record family reference the SAME object identities.
 * Host re-exports STATE unchanged: module.exports = { APIHealthMonitor, STATE }.
 */

// ── Circuit breaker states ─────────────────────────────────────────
const STATE = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  DEAD: "dead",
  HALF_OPEN: "half_open",
  UNKNOWN: "unknown",
};

// ── Error classification (rich — surfaces to UI) ──────────────────
const ERROR_TYPE = {
  QUOTA_EXCEEDED: "quota_exceeded",
  AUTH_INVALID: "auth_invalid",
  BILLING_INVALID: "billing_invalid",
  MODEL_NOT_FOUND: "model_not_found",
  SERVER_ERROR: "server_error",
  NETWORK_ERROR: "network_error",
  RATE_LIMITED: "rate_limited",
  INVALID_REQUEST: "invalid_request",
  UNKNOWN: "unknown",
};

// ── Human-readable error labels for UI ────────────────────────────
const ERROR_LABELS = {
  [ERROR_TYPE.QUOTA_EXCEEDED]: "Quota Exceeded",
  [ERROR_TYPE.AUTH_INVALID]: "Invalid API Key",
  [ERROR_TYPE.BILLING_INVALID]: "Billing Issue",
  [ERROR_TYPE.MODEL_NOT_FOUND]: "Model Not Found",
  [ERROR_TYPE.SERVER_ERROR]: "Server Error",
  [ERROR_TYPE.NETWORK_ERROR]: "Network Error",
  [ERROR_TYPE.RATE_LIMITED]: "Rate Limited",
  [ERROR_TYPE.INVALID_REQUEST]: "Invalid Request",
  [ERROR_TYPE.UNKNOWN]: "Unknown Error",
};

module.exports = { STATE, ERROR_TYPE, ERROR_LABELS };
