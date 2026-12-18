"use strict";
/**
 * All-keys-exhausted honest summary -- extracted VERBATIM from agent.js L2277-2299.
 *
 * [AME C351] zero behaviour change. Prior fix this carries, unchanged:
 *   [FIX 2026-09-12] Mid-task stall root cause: when the cascade exhausts every
 *   key, selectModel throws "No AI provider configured" -- but the user HAS keys
 *   (they all just failed this turn: quota/rejected). The old message told users
 *   to "Add an API key" when they already had 3 -- confusing and looked like a
 *   silent stall. Return an honest summary instead.
 *
 * Returns the exact response object the inline block returned, or null when the
 * condition does not apply. `apiKeys` is injected by the caller
 * (agent.js passes `this.config?.apiKeys`) so config ownership stays in agent.js.
 */

function buildAllKeysExhaustedResponse({ e, provider, modelName, toolsUsed, thinkText, apiKeys }) {
  const _msg = String(e.message || "");
  if (
    /No AI provider configured/i.test(_msg) &&
    Array.isArray(apiKeys) &&
    apiKeys.filter((k) => k && k.key).length > 0 &&
    // [MS-CERT 10.1.2.10 2026-10-27] ...unless providers.js said the keys were
    // never routable. Then "quota exhausted" is a lie and the setup card, which
    // quotes the real reason, must answer instead. (Intent of a758d92a2, moved
    // here because this logic now lives in this module, not in agent.js.)
    !/could not be used/i.test(_msg)
  ) {
    const _n = apiKeys.filter((k) => k && k.key).length;
    const _lastErr = (e._lastCascadeError ? String(e._lastCascadeError) : _msg).slice(0, 120);

    // ROW 256 [A6/BOOT-OFFLINE-TOTAL-SILENCE]: a connection failure is NOT a
    // quota/key problem. On a boot-offline turn this summary is the ONLY terminal
    // text the user ever sees, so the guidance has to name the real cause instead
    // of sending them to Settings -> API Keys for a key that is fine.
    const _connFail = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|socket hang up|fetch failed|network error/i.test(_lastErr);
    const _guidance = _connFail
      ? `\u{1F4A1} **Cause: the AI provider could not be reached** \u2014 the connection failed before any reply arrived.\n` +
        `\u2192 Check your internet connection, and that the provider endpoint / baseURL is correct (Settings \u2192 API)\n`
      : `\u{1F4A1} **Likely causes:** quota exhausted (resets at midnight) or an invalid key.\n` +
        `\u2192 Check **Settings \u2192 API Keys** for the key status badges\n`;
    return {
      content:
        `> ⚠️ **All ${_n} API keys failed this turn** — I couldn't complete the task.\n\n` +
        `Last error: ${_lastErr}\n\n` +
        `${_guidance}` +
        `→ Your partial work above is preserved — send "continue" once a key recovers`,
      provider: provider || "exhausted",
      model: modelName,
      toolsUsed,
      thinking: thinkText,
      attachments: [],
      allKeysExhausted: true,
    };
  }
  return null;
}

module.exports = { buildAllKeysExhaustedResponse };
