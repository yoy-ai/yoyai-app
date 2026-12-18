/**
 * anthropic-system-split.js — make the Anthropic SDK-lane cache block STABLE.
 *
 * THE BUG THIS EXISTS TO PREVENT
 * ──────────────────────────────
 * On the SDK lane (agent-run-inner.js → streamText), the whole YOY system
 * prompt was handed to `system:` and a call-level
 * `providerOptions.anthropic.cacheControl = {type:"ephemeral"}` was attached.
 * Anthropic caches the PREFIX up to that breakpoint — so the cache block
 * included the per-turn tail (QUERY-AWARE CONTEXT timestamp, memory recall,
 * filtered knowledge, lesson hints, topic map). That tail changes every single
 * turn, therefore the cached block changed every single turn, therefore
 * Anthropic's prefix cache could NEVER hit: every turn re-paid full input
 * price for the entire system prompt.
 *
 * The raw-HTTP lane (provider-adapters.callAnthropic) already splits correctly
 * via computePromptCacheSplit. The SDK lane never did. Same class of bug as the
 * Gemini systemInstruction one fixed in W7 — the cache marker sat on a block
 * that mutates.
 *
 * THE FIX
 * ───────
 * Pure reordering, zero semantic change:
 *   system:  <byte-stable static head>          ← cached (cache_control target)
 *   messages: history… + <dynamic tail> + <last user turn>
 *
 * The tail travels as a leading system-content block folded into the LAST user
 * turn, so it lands AFTER the cached prefix exactly like the OpenAI-compat lane
 * does. If there is no dynamic heading, the input is returned UNTOUCHED (same
 * array reference) — the zero-regression guarantee.
 */

const { computePromptCacheSplit } = require("../../ai/prompt-cache-split");

/** Prepend `text` to a message content that may be a string or a parts array. */
function prependToContent(content, text) {
  if (typeof content === "string") return text + content;
  if (Array.isArray(content)) {
    return [{ type: "text", text }, ...content];
  }
  if (content == null) return text;
  return text + String(content);
}

/**
 * @param {string} systemPrompt full system prompt (static head + per-turn tail)
 * @param {Array<{role:string, content:any}>} messages conversation messages
 * @returns {{system: string, messages: Array, split: boolean, tailChars: number}}
 *   `system` is what the wire should carry as the cacheable block.
 *   `messages` is the SAME reference when no split happened.
 */
function splitAnthropicSystem(systemPrompt, messages) {
  const sys = typeof systemPrompt === "string" ? systemPrompt : "";
  const msgs = Array.isArray(messages) ? messages : [];

  if (!sys) return { system: sys, messages: msgs, split: false, tailChars: 0 };

  // Strings only: the SDK lane has no structured system blocks in this path.
  const cacheSplit = computePromptCacheSplit(sys);
  if (!cacheSplit || !(cacheSplit.splitAt > 0) || !cacheSplit.tail) {
    return { system: sys, messages: msgs, split: false, tailChars: 0 };
  }

  // No user turn to carry the tail (tool-only step) ⇒ leave everything as-is.
  // Re-ordering into a system message here would move the tail INTO the cached
  // prefix again, defeating the entire point.
  let insertAt = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === "user") {
      insertAt = i;
      break;
    }
  }
  if (insertAt < 0) {
    return { system: sys, messages: msgs, split: false, tailChars: 0 };
  }

  const reordered = msgs.slice();
  reordered[insertAt] = {
    ...reordered[insertAt],
    content: prependToContent(reordered[insertAt].content, cacheSplit.tail),
  };

  return {
    system: cacheSplit.prefix,
    messages: reordered,
    split: true,
    tailChars: cacheSplit.tail.length,
  };
}

module.exports = { splitAnthropicSystem };
