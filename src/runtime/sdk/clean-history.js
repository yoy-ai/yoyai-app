/**
 * clean-history.js — strip __YOY_THINK__ reasoning prefix from user messages.
 * [AME C278] Extracted verbatim from agent.js _runInner (zero behaviour change).
 * Prevents reasoning-leak: LLM-written thinking prefixes are removed before
 * the history is fed back into message construction / compression.
 */
"use strict";

function stripThinkPrefix(history) {
  return (history || []).map((m) =>
    m.role === "user" && typeof m.content === "string" && m.content.startsWith("__YOY_THINK__")
      ? { ...m, content: m.content.replace(/^__YOY_THINK__\s*/, "") }
      : m,
  );
}

module.exports = { stripThinkPrefix };
