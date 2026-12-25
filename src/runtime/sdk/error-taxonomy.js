"use strict";
/**
 * error-taxonomy.js — ONE ERROR TAXONOMY + ONE RENDERER (launch-blocker, score 24.0, 2026-11-21).
 *
 * Evidence (3-week log mine, 187,318 error lines / 2,857 signatures):
 *   1,394x `statusCode: 429`; 430x "Rate limit reached for requests";
 *   340x "Insufficient balance or no resource package"; 156x "7-day usage limit reached";
 *   8x a persisted assistant message reading `⚠️ AI error: <internal exception>`.
 *
 * All five used to reach the user as the same generic "AI error" (or worse, the raw
 * exception text). This module is the SINGLE owner of classification and rendering:
 *   - classifyError(raw) → transient | auth | billing | config | internal
 *   - renderForUser(cls) → exactly ONE user string per class, each with exactly ONE
 *     affordance (retry / next-key / add-credit / wait / report).
 *
 * HARD RULE: an error is user guidance, never a raw internal exception string.
 * Raw provider/exception text must never reach the user or be persisted into chat
 * history as an assistant message (the 8x log-mine defect).
 *
 * Consumers: agent-helpers.js `_friendlyError` generic fallback (the one seam every
 * delivery path already routes through — s1-stream-delivery, s3-partial-delivery,
 * stream-error-normalizer, run-inner-exhausted-error).
 */

const CLASSES = Object.freeze({
  TRANSIENT: "transient", // busy / rate-limited / network — retrying or retryable
  AUTH: "auth", // key rejected — switch key
  BILLING: "billing", // credit / usage cap exhausted — top up or wait for reset
  CONFIG: "config", // wrong model / endpoint — change selection
  CONTEXT: "context", // request larger than the model window — trim / new chat
  INTERNAL: "internal", // unexpected app fault — report, never echo raw text
});

// Ordered: first match wins. Rate-limit/quota strings must classify BEFORE generic
// network patterns; internal is the fall-through for anything unrecognised.
const RULES = Object.freeze([
  [
    CLASSES.TRANSIENT,
    /statusCode:\s*429|\b429\b|rate.limit|too many requests|overloaded|temporarily|service unavailable|try again/i,
  ],
  [
    // [2026-12-24] measured live: DeepSeek 400 `context_length_exceeded … requested
    // 1,229,271 tokens (835,655 in the messages, 393,616 in the completion)` used to
    // fall through to INTERNAL → the user saw "I stopped part-way…" with no reason.
    CLASSES.CONTEXT,
    /context[_ ]length[_ ]exceeded|maximum\s+context\s+length|context\s+window|prompt\s+is\s+too\s+long|reduce\s+the\s+length\s+of\s+the\s+messages|too\s+many\s+tokens/i,
  ],
  [
    CLASSES.BILLING,
    /insufficient\s+balance|no\s+resource\s+package|usage\s+limit\s+reached|7-day\s+usage|quota|billing|payment\s+required|\b402\b|exhausted|arrears|out\s+of\s+credit/i,
  ],
  [
    CLASSES.AUTH,
    /invalid[.\s]api[.\s]key|api[.\s]key[.\s]not[.\s]valid|incorrect\s+api\s+key|unauthorized|authentication|\b401\b/i,
  ],
  [
    CLASSES.CONFIG,
    /model[.\s]not[.\s]found|does[.\s]not[.\s]exist|not[.\s]supported|no\s+such\s+model|deprecat|\b404\b/i,
  ],
  [
    CLASSES.TRANSIENT,
    /econnreset|econnrefused|econnaborted|etimedout|enotfound|socket\s+hang\s+up|network\s+error|connection\s+(reset|refused|closed)|fetch\.failed|timed?\s?out/i,
  ],
]);

function classifyError(raw) {
  const s = String(raw == null ? "" : raw);
  if (!s.trim()) return CLASSES.INTERNAL;
  for (const [cls, re] of RULES) {
    if (re.test(s)) return cls;
  }
  return CLASSES.INTERNAL;
}

// ONE renderer: exactly one string per class, one affordance each, zero raw text.
const RENDER = Object.freeze({
  [CLASSES.TRANSIENT]: () =>
    "Error: ⚠️ **The AI provider is busy or rate-limited.** YOY is retrying with your next key automatically.\n\n💡 **What's happening:**\n→ This is temporary — your request was not lost\n→ If every key is busy, wait a moment and resend",
  [CLASSES.BILLING]: () =>
    "Error: ⚠️ **This key is out of credit or over its usage cap.** YOY keeps trying your remaining keys automatically.\n\n💡 **Quick fix:**\n→ Top up or add a new key in **Settings → API Keys**\n→ Usage caps reset automatically when the window rolls over",
  [CLASSES.AUTH]: () =>
    "Error: ⚠️ **API key rejected** — this key is invalid or expired.\n\n💡 **Quick fix:**\n→ Use `/nextkey` to switch to your next key\n→ Or check your key in **Settings → API Keys**",
  [CLASSES.CONFIG]: () =>
    "Error: ⚠️ **Model unavailable** — this model was not found or has been deprecated.\n\n💡 **Quick fix:**\n→ Use `/nextkey` to switch to a different key\n→ Or change the model in **Settings → API Keys**",
  [CLASSES.INTERNAL]: () =>
    "Error: ⚠️ **YOY hit an unexpected internal error and stopped this reply safely.**\n\n💡 **What to do:**\n→ Resend your message — nothing was lost\n→ If it repeats, report it: **Settings → Diagnostics → Send report**",
});

function renderForUser(cls /* , raw deliberately unused: raw text never renders */) {
  // Launch policy 2026-12-13: the user sees the outcome, never the diagnosis.
  // Classification still decides WHICH line; user-facing-failure.js owns the
  // words. The RENDER table above is kept for classification provenance only
  // and is never returned to a caller.
  const U = require("./user-facing-failure");
  switch (cls) {
    case CLASSES.BILLING:
      return U.BILLING;
    case CLASSES.AUTH:
      return U.AUTH;
    case CLASSES.CONFIG:
      return U.CONFIG;
    case CLASSES.CONTEXT:
      return U.TOO_LONG;
    case CLASSES.TRANSIENT:
      return U.RETRY;
    default:
      return U.INCOMPLETE;
  }
}

module.exports = { CLASSES, classifyError, renderForUser };
