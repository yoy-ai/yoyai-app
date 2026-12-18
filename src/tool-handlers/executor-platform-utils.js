/**
 * [AME C500] Platform-utils family — extracted verbatim from src/tool-executor.js
 * (C490/C499 mixin pattern). Host was 71,505B/1,648L pre-cut; band ~2.7KB/72L.
 * Methods:
 *   - _getRoutineAgent — routine-agent lazy init + scheduler executionFn wiring
 *   - _getApiKeyForProvider — config apiKeys/enhancements priority read (P2 FIX)
 *   - _execPS — PowerShell execFile argv wrapper (port 9a4889016, no shell)
 * All `this.*` deps (dataDir, loadConfig, _executeScheduledTask) resolve at call
 * time on the ToolExecutor instance. Mixin-local requires only.
 */
const { execFile } = require("child_process");

function applyPlatformUtilsMixin(ToolExecutor) {
  Object.assign(ToolExecutor.prototype, {
  _getRoutineAgent() {
    const { routineAgent } = require("../runtime/routine-agent");
    // Ensure routineAgent is init'd with dataDir + executionFn if not already
    if (!routineAgent._ready && this.dataDir) {
      try {
        const executionFn = async (task) => {
          return this._executeScheduledTask(task);
        };
        routineAgent.init({ dataDir: this.dataDir, executionFn });
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    // Also wire executionFn if scheduler exists but executionFn is missing
    if (routineAgent._ready && routineAgent._scheduler && !routineAgent._scheduler._executionFn) {
      const executionFn = async (task) => {
        return this._executeScheduledTask(task);
      };
      routineAgent._scheduler.setExecutionFn(executionFn);
    }
    return routineAgent;
  },

  /**
   * [P2 FIX] Get the user's saved API key for a specific provider.
   * Reads from YOY config in priority order.
   * @param {string} provider - 'openai', 'anthropic', 'google', etc.
   * @returns {{ key: string, provider: string } | null}
   */
  _getApiKeyForProvider(provider) {
    try {
      const config = this.loadConfig ? this.loadConfig() : {};
      // 1. Check general apiKeys array (user's configured order)
      if (config.apiKeys && Array.isArray(config.apiKeys)) {
        for (const entry of config.apiKeys) {
          if (entry?.key && entry.provider === provider) {
            return { key: entry.key, provider: entry.provider };
          }
        }
      }
      // 2. Check provider-specific enhancement sections
      if (config.enhancements) {
        for (const [key, val] of Object.entries(config.enhancements)) {
          if (val?.apiKey && val.provider === provider) {
            return { key: val.apiKey, provider: val.provider };
          }
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  },

  // ============================================
  // HELPER — PowerShell exec wrapper
  // ============================================
  _execPS(ps, successMsg, customParser) {
    return new Promise((resolve) => {
      // BATCH135 FIX (2026-10-31, ported from ame/v3-drain): PS 5.1 pipes stdout
      // through the legacy OEM codepage (CP437/CP950) unless [Console]::OutputEncoding
      // is set FIRST. Without it every CJK text crossing this shared transport was
      // destroyed to literal ? while the tool still returned success:true -
      // _clipboardRead (Get-Clipboard) fed mojibake straight to the agent, silent,
      // no error anywhere (same class as batch132 get_windows on desktop-tools).
      // Prefix is pure ASCII (no double quotes) so win-clipboard-paste /
      // win-modal-guard script-content rules hold.
      // argv, no shell — payload quotes survive (port 9a4889016)
      execFile(
        "powershell",
        ["-NoProfile", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + String(ps)],
        { timeout: 10000, windowsHide: true },
        (err, stdout) => {
          if (err) resolve({ success: false, error: err.message });
          else if (customParser) resolve(customParser(stdout));
          else resolve({ success: true, message: successMsg || stdout.trim() });
        },
      );
    });
  }
  });
}

module.exports = { applyPlatformUtilsMixin };
