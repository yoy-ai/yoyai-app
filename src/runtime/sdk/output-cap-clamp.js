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
function clampOutputCap({ _outCap, contextWindow, effectiveSystemPrompt, allMessages, tools, logger }) {
  try {
    // [2026-12-24 ROOT FIX] flat `chars / 4` under-counted CJK/JSON ~1.8-3.6x:
    // measured live (Brian Dec 24) 1,563,430 chars = 835,655 real tokens but the
    // clamp estimated ~390k → headroom looked like ~600k → no clamp → request
    // carried 393,616 completion on top of 835k input → provider 400
    // context_length_exceeded. Use the ONE CJK-aware estimator + count the tool
    // schemas + message envelope (JSON) instead.
    const { estimateTextTokens } = require("./script-weights");
    const _cw = contextWindow || DEFAULT_CONTEXT_WINDOW;
    let _inTokens = estimateTextTokens(effectiveSystemPrompt || "");
    try {
      _inTokens += estimateTextTokens(JSON.stringify(allMessages || []));
    } catch (_serErr) {
      logger.debug(
        `[SDK:Agent] input sizing fallback (non-serializable messages): ${(_serErr && _serErr.message) || "unknown"}`,
      );
      _inTokens += Math.ceil(JSON.stringify(allMessages || [{ content: "" }]).length / 4);
    }
    // Tool schemas are sent on every call — 75 tools ≈ tens of thousands of tokens.
    try {
      if (tools && typeof tools === "object") {
        const _brief = Object.entries(tools).map(([n, d]) => ({
          n,
          d: d && typeof d === "object" ? d.description : "",
          s: d && typeof d === "object" ? d.inputSchema || d.parameters : null,
        }));
        _inTokens += estimateTextTokens(JSON.stringify(_brief));
      }
    } catch (_toolErr) {
      // tool sizing is best-effort — never break the clamp, but keep a trail
      logger.debug(`[SDK:Agent] tool-size estimate skipped: ${(_toolErr && _toolErr.message) || "unknown"}`);
    }
    const _safety = Math.max(2048, Math.floor(_cw * 0.03));
    const _headroom = _cw - _inTokens - _safety;
    if (_headroom <= 0) {
      // Input alone already fills the window. Sending with a full-size completion
      // guarantees a 400; clamp to the floor and let prompt-budget/ACO trim next.
      logger.warn(
        `[SDK:Agent] ⚠️ Input ≈${_inTokens} tokens exceeds window ${_cw} — output capped to 1024 (request would be rejected otherwise)`,
      );
      return 1024;
    }
    if (_outCap > _headroom) {
      const _clamped = Math.max(1024, _headroom);
      logger.warn(
        `[SDK:Agent] 📐 Output cap clamped ${_outCap} → ${_clamped} tokens (input ≈${_inTokens}, window ${_cw}) — prevents input+output overflow`,
      );
      _outCap = _clamped;
    }
  } catch (_clampErr) {
    logger.debug(`[SDK:Agent] Output cap clamp skipped: ${_clampErr.message}`);
  }
  return _outCap;
}

module.exports = { clampOutputCap };
