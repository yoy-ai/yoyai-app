/**
 * relay-pm-contextreset.js
 * Context auto-reset gate extracted from _processMessage (row 5.0, CC 73 -> 30).
 *
 * Byte-verbatim zero-dedent migration of relay.js L383..408 @ pin f1a248d91
 * (26 lines): the auto-reset gate that fires at most once per session when the
 * previous turn's ACO utilization (>= 0.95) or the model-aware char proxy
 * exceeds the window, then resets history and broadcasts the notice.
 *
 * State-passing contract: reads this._autoResetFired / this._lastContextPct /
 * this.config inside the mixin (not captured as params) — exactly as the host
 * band did. Seam is (channelName, _requestHistoryRef, _requestTopicId) in,
 * void out. Non-undefined return does NOT short-circuit the caller.
 *
 * Family pattern: applyPmContextResetMethods(proto) mixin, wired in
 * relay-apply-mixins.js after applyPmHistoryMethods.
 */

const logger = require("../runtime/logger");
const { DEFAULT_CONTEXT_WINDOW } = require("../runtime/sdk/context-defaults");

function applyPmContextResetMethods(proto) {
  // [C64] pre-cut relay.js L383..408, byte-verbatim, zero-dedent
  proto._pmContextAutoReset = async function (channelName, _requestHistoryRef, _requestTopicId) {
    if (!this._autoResetFired && _requestHistoryRef.length > 0) {
      const totalChars = _requestHistoryRef.reduce((sum, m) => sum + (m.text || m.content || "").length, 0);
      const msgCount = _requestHistoryRef.length;

      // Primary: real ACO pct from previous turn (0.85 = CORE tier)
      const acoTriggered = this._lastContextPct >= 0.95; // V2.1: Auto-reset only at true emergency (95%)
      // Fallback: model-aware char count threshold (scales with context window)
      // ~2.5 chars/token × context window = full window in chars. Use 90% as threshold.
      const _firstKey = Array.isArray(this.config?.apiKeys) ? this.config.apiKeys.find((k) => k?.key) : null;
      const _resetCtxWindow =
        this._getContextWindowForModel(_firstKey?.provider || "", _firstKey?.model || "") || DEFAULT_CONTEXT_WINDOW;
      const _charThreshold = Math.floor(_resetCtxWindow * 2.5 * 0.9); // 90% of window in chars
      const charTriggered = totalChars > _charThreshold || msgCount > 200;
      if (acoTriggered || charTriggered) {
        logger.debug(
          `[ContextReset] Auto-reset threshold reached: ${msgCount} msgs, ${totalChars} chars, acoCtx=${Math.round(this._lastContextPct * 100)}% (aco=${acoTriggered}, chars=${charTriggered}) — firing reset`,
        );
        const resetNotice = await this._autoContextReset(_requestHistoryRef, _requestTopicId);
        try {
          await this._sendCommandResponse(channelName, resetNotice);
        } catch (_) {
          console.warn("[Relay] Context reset broadcast error:", _?.message || _);
        }
        // History is now clear — current message will be processed fresh
      }
    }
  };
}

module.exports = { applyPmContextResetMethods };
