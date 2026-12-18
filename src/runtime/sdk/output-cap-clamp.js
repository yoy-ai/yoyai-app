"use strict";

const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults"); /**
 * Output cap clamp — [AME C335] extracted VERBATIM from agent.js.
 * Zero behaviour change: returns the (possibly clamped) output-token cap.
 *
 * ── OUTPUT CAP CLAMP vs CONTEXT WINDOW (ROOT CAUSE FIX 2026-09-19) ────
 * input_tokens + max_output_tokens must fit inside the model window.
 * The registry `maxOutput` is the model's MAXIMUM POSSIBLE output — not
 * how much room is left this turn. If a large input (long history or a
 * pasted blob) is paired with a full-size output request, the provider
 * rejects the WHOLE request with HTTP 400 (context/token overflow) and
 * the turn dies with no reply — the "paste long content → no response"
 * failure. Clamp the output request to the space actually left.
 */

/**
 * Clamp the requested output-token cap so input + output fit the model window.
 * Returns `_outCap` unchanged when clamping does not apply (or on error).
 *
 * @param {Object} o
 * @param {number} o._outCap requested output cap (registry value or FALLBACK)
 * @param {?number} o.contextWindow model context window (falsy -> 1M)
 * @param {?string} o.effectiveSystemPrompt system prompt text
 * @param {Array} o.allMessages full message array being sent
 * @param {Object} o.logger logger with .warn() / .debug()
 * @returns {number} output-token cap to use
 */
function clampOutputCap({ _outCap, contextWindow, effectiveSystemPrompt, allMessages, logger }) {
  try {
    const _cw = contextWindow || DEFAULT_CONTEXT_WINDOW;
    let _inChars = (effectiveSystemPrompt || "").length;
    for (const _m of allMessages) {
      const _c = _m && _m.content;
      _inChars += typeof _c === "string" ? _c.length : Array.isArray(_c) ? 2000 : 0;
    }
    const _inTokens = Math.ceil(_inChars / 4); // ~4 chars/token
    const _safety = Math.max(2048, Math.floor(_cw * 0.05)); // headroom for the reply itself
    const _headroom = _cw - _inTokens - _safety;
    if (_headroom > 0 && _outCap > _headroom) {
      const _clamped = Math.max(1024, _headroom);
      logger.warn(
        `[SDK:Agent] 📐 Output cap clamped ${_outCap} → ${_clamped} tokens (input ≈${_inTokens}, window ${_cw}) — prevents input+output overflow`,
      );
      _outCap = _clamped;
    } else if (_headroom <= 0) {
      // Input alone already fills the window — surface it rather than
      // sending a guaranteed-to-fail request.
      logger.warn(
        `[SDK:Agent] ⚠️ Input ≈${_inTokens} tokens exceeds window ${_cw} — request likely to be rejected (ACO should have trimmed; oversize guard applies to the current message)`,
      );
    }
  } catch (_clampErr) {
    logger.debug(`[SDK:Agent] Output cap clamp skipped: ${_clampErr.message}`);
  }
  return _outCap;
}

module.exports = { clampOutputCap };
