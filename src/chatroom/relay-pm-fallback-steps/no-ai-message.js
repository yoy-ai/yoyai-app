/**
 * no-ai-message.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L182-L191.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */

function ensureNoAiMessage(runtimeResult) {
  // [BATCH4-CORE-START verbatim@45c8cce62:L182-L191]
        const _hadError = runtimeResult === null && (this.yar || this._agent);
        runtimeResult = {
          response: _hadError
            ? "⚠️ I couldn't generate a response — both the primary and fallback AI paths failed. This usually means a temporary API issue. Please try again in a moment, or switch models in Settings → API."
            : "⚠️ No AI configured. Add an API key in Settings → API Keys to get started.",
          provider: _hadError ? "error" : "none",
          model: "none",
          toolsUsed: [],
          requiresApproval: false,
        };
  // [BATCH4-CORE-END]
  // [pm-truth 2026-12-12] EPILOGUE (outside the pin range). The core text above
  // blames a "temporary API issue". When the fallback actually RAN and produced
  // nothing, that is false: the provider stalled and our own timers stopped the
  // attempt. Replace the sentence with the truth, and consume the flag so the
  // next turn starts clean.
  if (runtimeResult && runtimeResult.provider === "error") {
    const _ao = require("../attempt-outcome");
    runtimeResult.response = _ao.truthfulFailureText({ missed: _ao.takeFallbackMiss(this) });
  }
  // [pm-truth 2026-12-13] EPILOGUE (outside the pin range). The core above calls
  // an install that carries no yar/_agent handle "No AI configured". That is
  // FALSE when apiKeys ARE configured: the keys exist, this turn simply produced
  // nothing. Measured 12-12: the "+ read-jpg" reply said "No AI configured. Add
  // an API key" while _seed/system/config.json held 6 non-empty keys (zai-coding
  // x4, deepseek, openai). Sending a user who already added a key back to the
  // page they filled in is a false statement that points at a lever they already
  // pulled. Keep the guided sentence ONLY when nothing is configured; otherwise
  // state the outcome (launch policy 2026-12-13: never the diagnosis, never "⚠️").
  if (runtimeResult && runtimeResult.provider === "none" && _hasConfiguredKey(this)) {
    const _ao2 = require("../attempt-outcome");
    runtimeResult.response = _ao2.truthfulFailureText({ missed: _ao2.takeFallbackMiss(this) });
  }
  return runtimeResult;
}

/**
 * True when at least one API key row is actually filled in.
 * Mirrors the product-wide configured signal (`k.key`) used by
 * renderer/js/api-keys.js:197 and renderer/js/enhanced-functions.js:175 — a row
 * the user added but never filled is NOT a configuration, so it must not
 * suppress the honest guided-setup sentence.
 * Defensive by construction: no throw, so no catch (the empty-catch ratchet
 * forbids new silent sites).
 * @param {object} self - relay instance (this)
 * @returns {boolean}
 */
function _hasConfiguredKey(self) {
  const keys = self && self.config && Array.isArray(self.config.apiKeys) ? self.config.apiKeys : [];
  return keys.some((k) => Boolean(k && typeof k.key === "string" && k.key.trim()));
}

module.exports = { ensureNoAiMessage };
