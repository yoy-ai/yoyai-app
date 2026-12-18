/**
 * [AME C520] executor-dynamic-default.js — the dynamic default arm.
 *
 * The FINAL inline block of the _executeToolCore main switch, extracted
 * verbatim from tool-executor.js at df12c5eea [AME C520, 2026-11-01]:
 * external/dynamic tool dispatch —
 *   1. MCP Manager (global.mcpManager, gated by mcpPlugins security flag)
 *   2. dynamic registry AppControl (this._dynamicRegistry, gated by appControl)
 *   3. not-implemented fallback
 *
 * Deps contract (G6, r121 idiom): ZERO module-scope captures, ZERO apply-time
 * deps. Everything resolves live at call time:
 *   - this.checkSecurity  (security-gate mixin, instance method)
 *   - this._dynamicRegistry (instance field, ctor-injected)
 *   - global.mcpManager   (global singleton, optional-chained)
 *   - logger: lazy call-time require, re-based one directory up (the single
 *     documented insertion vs the pre-split arm)
 *
 * ctx in:  toolName (string), args (object)
 * ctx out: delegated result | { success:false, blocked?, error }
 *
 * With this extraction every arm of the main switch is a thin delegator or a
 * guard router — the switch is SEALED (r126 invariant: no case body > 6 lines).
 */
function applyDynamicDefaultFamily(ToolExecutor) {
  ToolExecutor.prototype._caseDynamicDefault = async function (toolName, args) {
    const logger = require("../runtime/logger");
        // ── MCP: check MCP Manager for external tools (gated by mcpPlugins security flag) ──
        if (global.mcpManager?.hasTool(toolName)) {
          if (!this.checkSecurity("mcpPlugins")) {
            logger.debug(`[ToolExecutor] BLOCKED: ${toolName} — MCP plugins disabled in YOY app Security settings`);
            return {
              success: false,
              blocked: true,
              error: "🔒 MCP plugins are disabled. Enable them in YOY app Settings → 🔐 Security.",
            };
          }
          logger.debug(`[ToolExecutor] MCP tool dispatch: ${toolName}`);
          return await global.mcpManager.executeTool(toolName, args);
        }
        // ── AppControl: gated by appControl security flag ─────────────
        if (this._dynamicRegistry?.has(toolName)) {
          if (!this.checkSecurity("appControl")) {
            logger.debug(`[ToolExecutor] BLOCKED: ${toolName} — App Control disabled in YOY app Security settings`);
            return {
              success: false,
              blocked: true,
              error: "🔒 App Control is disabled. Enable it in YOY app Settings → 🔐 Security.",
            };
          }
          logger.debug(`[ToolExecutor] AppControl dispatch (switch default): ${toolName}`);
          return await this._dynamicRegistry.execute(toolName, args);
        }
        return { success: false, error: `Tool not implemented: ${toolName}` };
  };
}

module.exports = { applyDynamicDefaultFamily };
