// [AME C641] generateTextWithFallback - extracted byte-verbatim from providers.js L758-836
// Dep (selectModel) injected via _wire() by providers.js - no circular require.
// logger required directly (same dir-depth as providers.js, stateless).
const logger = require("../logger.js");

let selectModel = null;

function _wire(deps) {
  selectModel = deps.selectModel;
}

/**
 * Generate text with automatic key fallback.
 * Tries keys in order: primary → skip failed → next available.
 * Used by specialists, autoConsolidate, research — all LLM calls
 * outside the main agent loop (which has its own cascade).
 *
 * Mirrors OpenClaw's auth-profile rotation:
 *   1. Try primary key
 *   2. On retryable error → skip that key, try next
 *   3. Repeat until success or all keys exhausted
 *
 * @param {object} config — YOY config (apiKeys, routing)
 * @param {object} params — generateText params (prompt, maxTokens, etc.)
 * @param {number} [maxAttempts=3] — max keys to try
 * @returns {Promise<object>} generateText result
 */
async function generateTextWithFallback(config, params, maxAttempts = 3) {
  const { generateText } = require("ai");
  const skipped = new Set();
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // [FIX DEEP-182] selectModel THROWS "No AI provider configured" once every key
    // is in skipEntries (the loop falls through to the generic throw). That escaped
    // generateTextWithFallback and REPLACED the real failure (quota / rate-limit /
    // model-not-found) with a misleading "add an API key" error. Catch it so the
    // genuine lastError below is surfaced instead.
    let selected;
    try {
      selected = selectModel(config, "", { skipEntries: skipped });
    } catch (e) {
      if (lastError) break; // real cause wins over the generic no-provider throw
      throw e;
    }
    if (!selected?.model) {
      logger.debug(`[generateTextWithFallback] No more keys available (attempt ${attempt + 1})`);
      break;
    }
    try {
      const result = await generateText({
        model: selected.model,
        ...params,
      });
      if (attempt > 0) {
        logger.debug(`[generateTextWithFallback] ✅ Succeeded on attempt ${attempt + 1}: ${selected.label}`);
      }
      return result;
    } catch (e) {
      lastError = e;
      const msg = String(e?.message || "").toLowerCase();
      const status = e?.statusCode || e?.status || 0;
      // Only skip if retryable (quota, rate limit, server error)
      const isRetryable =
        status === 429 ||
        status === 402 ||
        status === 503 ||
        status === 502 ||
        status === 404 ||
        /quota|rate.limit|insufficient|billing|payment|limit.exhaust|overload|capacity|temporarily/i.test(msg) ||
        // [FIX 2026-09-14] model-not-found is retryable — the next key carries its
        // own model, so a bad fallback model must not end the retry loop.
        /model.not.found|does.not.exist|not.supported|unsupported.model|model.*deprecated|do(es)? not have access to|no such model|not._?found|模型不存在/i.test(
          msg,
        );
      if (isRetryable && selected.selectedEntry) {
        skipped.add(selected.selectedEntry);
        logger.debug(
          `[generateTextWithFallback] ⚡ Key failed (${selected.label}): ${msg.slice(0, 60)} → trying next (attempt ${attempt + 1}/${maxAttempts})`,
        );
      } else {
        // Non-retryable error — don't try other keys (same problem would occur)
        logger.debug(`[generateTextWithFallback] Non-retryable error: ${msg.slice(0, 80)}`);
        throw e;
      }
    }
  }
  // All attempts exhausted
  throw lastError || new Error("All keys exhausted");
}

module.exports = { generateTextWithFallback, _wire };
