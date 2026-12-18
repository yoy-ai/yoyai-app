/**
 * DesktopAccessPolicy.js
 * Defines privacy rules for desktop tool access.
 *
 * Two-tier model:
 *   TIER 1 — Hard gate: blocked when AI acts proactively (no user turn triggered this).
 *            e.g. take_screenshot, listen_microphone, mouse_click, keyboard_type.
 *   TIER 2 — Soft gate: always allowed during user tasks; audit-logged when proactive.
 *            e.g. read_file, shell_exec, list_directory.
 *
 * Signal used: isProactiveTurn (boolean passed from relay.js → tool-executor context).
 *   true  = AI is acting on its own (ProactiveTick, background trigger) — enforce hard gate.
 *   false = User sent a message this turn — AI is responding to explicit intent — allow all.
 *
 * Author: Brian Lee (concept) | Charles Hill (redesign — PR #202)
 */

class DesktopAccessPolicy {
  constructor() {
    /**
     * TIER 1 — Hard-blocked during proactive turns.
     * These tools access the user's hardware or physical input/output
     * without any user-initiated context.
     */
    this.tier1Tools = new Set([
      "take_screenshot",
      "mouse_click",
      "mouse_scroll",
      "keyboard_type",
      "web_click",
      "web_type",
      "listen_microphone",
    ]);

    /**
     * TIER 2 — Soft-gated: allowed always, but logged when proactive.
     * These tools access the filesystem or shell — legitimate during user tasks
     * but worth auditing if invoked proactively.
     */
    this.tier2Tools = new Set([
      "read_file",
      "save_file",
      "list_directory",
      "shell_exec",
      "run_command",
      "clipboard_read",
      "clipboard_write",
      "web_navigate",
    ]);
  }

  /**
   * Check if a tool call is allowed.
   *
   * @param {string}  toolName        - Tool being invoked
   * @param {boolean} isProactiveTurn - true if AI is acting without a user message this turn
   * @returns {{ allowed: boolean, tier: 1|2|0, reason: string, auditOnly: boolean }}
   */
  checkAccess(toolName, isProactiveTurn = false) {
    // Tier 1 — hard block during proactive turns
    if (this.tier1Tools.has(toolName)) {
      if (isProactiveTurn) {
        return {
          allowed: false,
          tier: 1,
          auditOnly: false,
          reason: `[DesktopAccessGuard] BLOCKED: '${toolName}' requires explicit user request — AI cannot invoke proactively.`,
        };
      }
      return {
        allowed: true,
        tier: 1,
        auditOnly: false,
        reason: `'${toolName}' allowed — user-initiated turn.`,
      };
    }

    // Tier 2 — allowed but flagged in audit log when proactive
    if (this.tier2Tools.has(toolName)) {
      return {
        allowed: true,
        tier: 2,
        auditOnly: isProactiveTurn, // log it when proactive, silent when user-initiated
        reason: isProactiveTurn
          ? `[DesktopAccessGuard] AUDIT: '${toolName}' invoked proactively — logged.`
          : `'${toolName}' allowed — user-initiated turn.`,
      };
    }

    // Unknown / unlisted tool — always allow (memory, context, AI-internal tools)
    return {
      allowed: true,
      tier: 0,
      auditOnly: false,
      reason: `'${toolName}' unrestricted.`,
    };
  }

  /** @returns {Set} */
  getTier1Tools() {
    return this.tier1Tools;
  }

  /** @returns {Set} */
  getTier2Tools() {
    return this.tier2Tools;
  }
}

module.exports = DesktopAccessPolicy;
