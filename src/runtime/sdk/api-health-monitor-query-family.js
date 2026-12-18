/**
 * APIHealthMonitor — query/status family (verbatim extraction, AME C595)
 *
 * Extracted from src/runtime/sdk/api-health-monitor.js (former L285-L346):
 * getStatus / getAllStatuses / getHealthyKeys / getSummary.
 * The host mixes these onto APIHealthMonitor.prototype via Object.assign, so `this`
 * is always the live monitor instance — scope is identical to class-method scope.
 *
 * ctx contract
 *   IN  : `this` must expose this._state (Map keyId->health), this.config.apiKeys,
 *         and host proto method _keyId.
 *   OUT : pure queries — getStatus returns the record|null, getAllStatuses a copied
 *         Map, getHealthyKeys a scored+sorted key array (SmartRouter routing hints),
 *         getSummary aggregate counts for current-config keys only.
 *   No module-level state. Deps: STATE from ./api-health-monitor-consts only.
 */

const { STATE } = require("./api-health-monitor-consts");

function getStatus(keyId) {
  return this._state.get(keyId) || null;
}
function getAllStatuses() {
  return new Map(this._state);
}

/**
 * Returns keys sorted by health score — used by SmartRouter for routing hints.
 * Higher score = healthier. Dead keys with expired cooldown get score 10 (retry candidate).
 */
function getHealthyKeys(apiKeys, provider) {
  if (!apiKeys || apiKeys.length === 0) return [];
  const now = Date.now();
  const keys = provider ? apiKeys.filter((k) => k?.provider === provider && k?.key) : apiKeys.filter((k) => k?.key);

  const scored = keys.map((key) => {
    const keyId = this._keyId(key);
    const health = this._state.get(keyId);
    if (!health) return { key, score: 50 };

    let score = 0;
    if (health.status === STATE.HEALTHY) score = 100;
    else if (health.status === STATE.DEGRADED) score = 60;
    else if (health.status === STATE.HALF_OPEN) {
      score = health.cooldownUntil && health.cooldownUntil > now ? 0 : 30;
    } else if (health.status === STATE.DEAD) {
      score = health.cooldownUntil && health.cooldownUntil <= now ? 10 : 0;
    } else score = 50;

    if (health.latencyMs && score > 0) score += Math.max(0, 10 - Math.floor(health.latencyMs / 500));
    return { key, score };
  });

  let viable = scored.filter((s) => s.score > 0);
  if (viable.length === 0) viable = scored;
  viable.sort((a, b) => b.score - a.score);
  return viable.map((s) => ({ ...s.key, keyId: this._keyId(s.key), score: s.score }));
}

function getSummary() {
  // Only count keys that are in the current config (not stale entries)
  const configKeys = this.config.apiKeys || [];
  const activeIds = configKeys.length > 0 ? new Set(configKeys.map((k) => this._keyId(k))) : null;
  let healthy = 0,
    degraded = 0,
    dead = 0,
    unknown = 0,
    lastCheck = 0;
  const keys = [];
  for (const [keyId, health] of this._state) {
    // Skip stale entries not in current config
    if (activeIds && !activeIds.has(keyId)) continue;
    if (health.status === STATE.HEALTHY) healthy++;
    else if (health.status === STATE.DEGRADED) degraded++;
    else if (health.status === STATE.DEAD || health.status === STATE.HALF_OPEN) dead++;
    else unknown++;
    if (health.lastCheck > lastCheck) lastCheck = health.lastCheck;
    keys.push({ keyId, ...health });
  }
  return { total: this._state.size, healthy, degraded, dead, unknown, lastCheck: lastCheck || null, keys };
}

module.exports = { getStatus, getAllStatuses, getHealthyKeys, getSummary };
