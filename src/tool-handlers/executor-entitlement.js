// [AME C497] Entitlement gate family — extracted from tool-executor.js
// (class body -> Object.assign prototype mixin; method bodies verbatim,
//  only comma separators added per C483 idiom).
// Fail-open semantics preserved: every caller can skip when gate is null.
const logger = require("../runtime/logger");

function applyEntitlementMixin(ToolExecutor) {
  Object.assign(ToolExecutor.prototype, {
    /**
     * Lazily build the entitlement gate. Returns null when unavailable so every
     * caller can simply skip the check (fail-open).
     */
    _getEntitlementGate() {
      if (this._entitlementGate !== undefined) return this._entitlementGate;
      try {
        const { EntitlementGate } = require("../account/entitlement-gate.js");
        this._entitlementGate = new EntitlementGate({ accountManager: this.accountManager });
      } catch (e) {
        logger.warn(`[EntitlementGate] unavailable: ${e.message}`);
        this._entitlementGate = null;
      }
      return this._entitlementGate;
    },

    /**
     * Called by the chat layer once per user instruction so that one instruction
     * = one billable Deep Task (follow-ups inside the window are free).
     */
    beginUserTurn(taskKey) {
      try {
        const gate = this._getEntitlementGate();
        if (!gate) return null;
        this._currentTaskKey = gate.beginUserTurn(taskKey);
        return this._currentTaskKey;
      } catch (e) {
        logger.warn(`[EntitlementGate] beginUserTurn failed: ${e.message}`);
        return null;
      }
    },

    /** Meter payload for the renderer ("今日 3/5"). */
    getEntitlementMeter() {
      try {
        const gate = this._getEntitlementGate();
        return gate ? gate.getMeter() : null;
      } catch (e) {
        logger.debug(`[EntitlementGate] meter unavailable: ${e.message}`);
        return null;
      }
    },

    /** Refund the current Deep Task when the failure was ours. */
    refundDeepTask(reason) {
      try {
        const gate = this._getEntitlementGate();
        return gate ? gate.refund(this._currentTaskKey || undefined, reason || "yoy_error") : null;
      } catch (e) {
        logger.warn(`[EntitlementGate] refund failed: ${e.message}`);
        return null;
      }
    },
  });
}

module.exports = { applyEntitlementMixin };
