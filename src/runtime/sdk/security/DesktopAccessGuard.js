/**
 * DesktopAccessGuard.js
 * Enforces DesktopAccessPolicy before every tool call.
 *
 * Usage (in tool-executor.js before executeTool):
 *   const guard = new DesktopAccessGuard();
 *   const { allowed, reason, auditOnly } = guard.checkAccess(toolName, isProactiveTurn);
 *   if (!allowed) return { success: false, error: reason };
 *   if (auditOnly) logger.debug(reason);   // soft-log Tier 2 proactive calls
 *
 * Author: Brian Lee (concept) | Charles Hill (redesign — PR #202)
 */

const DesktopAccessPolicy = require("./DesktopAccessPolicy");

class DesktopAccessGuard {
  constructor() {
    this.policy = new DesktopAccessPolicy();
    this.accessLog = []; // in-memory ring buffer — last 1 000 entries
  }

  /**
   * Check whether a tool call is permitted.
   *
   * @param {string}  toolName        - Tool being invoked
   * @param {boolean} isProactiveTurn - true = AI acting without a user message this turn
   * @returns {{ allowed: boolean, tier: number, auditOnly: boolean, reason: string }}
   */
  checkAccess(toolName, isProactiveTurn = false) {
    const result = this.policy.checkAccess(toolName, isProactiveTurn);
    this._log(toolName, isProactiveTurn, result);
    return result;
  }

  /**
   * Internal audit logger.
   * @private
   */
  _log(toolName, isProactiveTurn, result) {
    this.accessLog.push({
      ts: new Date().toISOString(),
      tool: toolName,
      proactive: isProactiveTurn,
      allowed: result.allowed,
      tier: result.tier,
      reason: result.reason,
    });
    if (this.accessLog.length > 1000) this.accessLog = this.accessLog.slice(-1000);
  }

  /**
   * Returns the last N audit entries (default 50).
   * @param {number} n
   * @returns {Array}
   */
  getLog(n = 50) {
    return this.accessLog.slice(-n);
  }

  /**
   * Returns only the blocked entries from the log.
   * @returns {Array}
   */
  getBlockedAttempts() {
    return this.accessLog.filter((e) => !e.allowed);
  }
}

module.exports = DesktopAccessGuard;
