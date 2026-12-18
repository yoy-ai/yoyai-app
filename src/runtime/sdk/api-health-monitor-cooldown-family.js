/**
 * APIHealthMonitor — cooldown/circuit-breaker query family (verbatim extraction, AME C596)
 *
 * Extracted from src/runtime/sdk/api-health-monitor.js (former L418-L450):
 * isCoolingDown / isModelCoolingDown.
 * The host mixes these onto APIHealthMonitor.prototype via Object.assign, so `this`
 * is always the live monitor instance — scope is identical to class-method scope.
 *
 * ctx contract
 *   IN  : `this` must expose this._state (Map keyId->health) and host proto method _keyId.
 *   OUT : pure queries — isCoolingDown is the public circuit-breaker read consumed by
 *         SmartRouter (DEAD/HALF_OPEN with active cooldown, or model-scoped lockout);
 *         isModelCoolingDown is the B2 model-scoped lock query for diagnostics/UI.
 *         Never throw; unknown keys return false so routing behaviour is unchanged.
 *   No module-level state. Deps: STATE from ./api-health-monitor-consts only.
 */

const { STATE } = require("./api-health-monitor-consts");

/**
 * 2026-09-18 (Brian, P1): public circuit-breaker query consumed by SmartRouter.
 * True when this key is unusable RIGHT NOW (DEAD / HALF_OPEN with an active cooldown).
 * Never throws; unknown keys return false so routing behaviour is unchanged.
 */
function isCoolingDown(keyEntry) {
  try {
    const h = this._state.get(this._keyId(keyEntry));
    if (!h) return false;
    // B2: a model-scoped lockout means "unusable right now" — but ONLY while the entry
    // still points at that same model, so correcting the model id clears it instantly.
    const _curModel = (keyEntry && keyEntry.model) || "";
    if (h.modelDeadUntil && h.modelDeadUntil > Date.now()) {
      if (!_curModel || !h.modelDeadName || _curModel === h.modelDeadName) return true;
    }
    if (h.status !== STATE.DEAD && h.status !== STATE.HALF_OPEN) return false;
    return !!(h.cooldownUntil && h.cooldownUntil > Date.now());
  } catch (_) {
    return false;
  }
}

/** B2 (2026-09-18): model-scoped lock query — for diagnostics / UI only. */
function isModelCoolingDown(keyEntry) {
  try {
    const h = this._state.get(this._keyId(keyEntry));
    if (!h || !h.modelDeadUntil || h.modelDeadUntil <= Date.now()) return false;
    const cur = (keyEntry && keyEntry.model) || "";
    return !cur || cur === (h.modelDeadName || "");
  } catch (_) {
    return false;
  }
}

module.exports = { isCoolingDown, isModelCoolingDown };
