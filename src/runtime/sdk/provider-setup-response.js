"use strict";
/**
 * [MS-CERT 10.1.2.10 2026-10-27] Keyless first-run response.
 *
 * Microsoft Store reviewers installed the app, added no key (or added one that did
 * not survive), and hit a bare one-line error: "No AI provider configured."
 * `_friendlyError()` has no branch for that string, so it was rendered raw — a
 * dead-end with no instruction. Six rejections under policy 10.1.2.10 followed.
 *
 * `trial.yoyai.io` is NXDOMAIN (proven 2026-10-27), so a keyless install genuinely
 * has zero working providers. We cannot fake a model, but we CAN replace the
 * dead-end with an explicit, actionable setup card that states what the app needs
 * and exactly where to put it. That is what "functionality" review looks for:
 * the reviewer must be able to reach a working state without guessing.
 *
 * Complementary to ./all-keys-exhausted-response.js:
 *   - keys EXIST but all failed this turn -> all-keys-exhausted (honest summary)
 *   - keys do NOT exist at all           -> this module (setup instructions)
 * Both match the same upstream error string, so the usable-key count is the
 * discriminator. Returns null when the condition does not apply.
 */

const NO_PROVIDER_RE = /No AI provider configured/i;

function countUsableKeys(apiKeys) {
  if (!Array.isArray(apiKeys)) return 0;
  return apiKeys.filter((k) => k && typeof k.key === "string" && k.key.trim().length > 0).length;
}

function buildProviderSetupResponse({ e, apiKeys, provider, modelName, toolsUsed, thinkText }) {
  const _msg = String((e && e.message) || e || "");
  if (!NO_PROVIDER_RE.test(_msg)) return null;

  // Carry through the diagnostic suffix when providers.js supplied one, so a
  // half-saved key is not silently presented as "you never added a key".
  const _diagIdx = _msg.indexOf("could not be used");
  const _diag = _diagIdx > -1 ? _msg.slice(_msg.indexOf("—") + 1).trim() : "";

  // [MS-CERT 10.1.2.10 2026-10-27] A saved key is NOT a usable key.
  // providers.js throws "N saved key(s) could not be used" when the reviewer did
  // paste a key but it was never routable (unrecognised/misspelt provider, useFor
  // excluding chat, truncated paste). countUsableKeys() only looks at the string,
  // so every one of those cases used to be deferred to the "all keys failed —
  // quota exhausted" answer: a false diagnosis of the 22 Oct rejection, where the
  // reviewer HAD added a key. If providers.js says none were routable, say that.
  if (countUsableKeys(apiKeys) > 0 && !_diag) return null; // let all-keys-exhausted answer

  const content =
    `> ⚙️ **YOY needs an AI provider before it can chat.**\n\n` +
    `This is a first-run setup step, not a crash — no AI model is bundled with the app, ` +
    `so YOY connects to the provider account **you** choose.\n\n` +
    `**To start (about 2 minutes):**\n` +
    `→ Open **Settings → API Keys**\n` +
    `→ Paste a key from OpenAI, Google Gemini, Anthropic, ZAI or OpenRouter\n` +
    `→ Press **Test** next to the key, then send a message\n\n` +
    `**Where to get a key:** OpenAI \`platform.openai.com/api-keys\` · ` +
    `Google \`aistudio.google.com/apikey\` · Anthropic \`console.anthropic.com\`` +
    (_diag ? `\n\n**Why your last key was rejected:** ${_diag.slice(0, 200)}` : "");

  return {
    content,
    provider: provider || "setup-required",
    model: modelName,
    toolsUsed,
    thinking: thinkText,
    attachments: [],
    providerSetupRequired: true,
    setupAction: "open-api-keys",
  };
}

module.exports = { buildProviderSetupResponse, countUsableKeys, NO_PROVIDER_RE };
