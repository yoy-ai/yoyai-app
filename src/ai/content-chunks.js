"use strict";

/**
 * content-chunks.js — ContentChunk[] response normalizer [W5d m-579173a6].
 *
 * Mistral's official ChatCompletionRequest supports `reasoning_effort`
 * (docs.mistral.ai reasoning guide, retrieved 2026-10-23: officially
 * recommended `"high"` for agentic and code use cases on mistral-medium-3-5;
 * also supported on mistral-small-latest and mistral-large-4-0). The catch
 * is on the RESPONSE side: with reasoning surfaced, `message.content` (and
 * `delta.content` in streams) is an ARRAY of ContentChunk objects instead of
 * a plain string —
 *
 *   ThinkChunk { type:"thinking", thinking:[ TextChunk... ] }  // CoT
 *   TextChunk  { type:"text",     text: string }              // answer
 *
 * (official openapi.yaml AssistantMessage.content:
 *  anyOf [string, null, array<ContentChunk>]; DeltaMessage.content the same.
 *  The Mistral-hosted zai-glm-5-3 shares this chunk-list shape — content is
 *  ALWAYS a chunk list there regardless of effort.)
 *
 * YOY's engine assumes string content in three parse sites and streaming.js
 * accumulates delta.content through the markup stripper — an array would
 * stringify to "[object Object]"/corrupt history. This module translates the
 * array shape ONCE, generically (no provider check — an array content is
 * unambiguous), routing:
 *   · TextChunk.text      → content (safe for history/fullText)
 *   · ThinkChunk.thinking → reasoning (CoT — NEVER fed back; same contract
 *     as DeepSeek reasoning_content / GLM thinking streams [W5a/W5b])
 * Unknown/forward chunk types are ignored, never stringified.
 */

/**
 * Normalize a provider message/delta content into string parts.
 *
 * @param {string|Array|null|undefined} content raw content field
 * @returns {{ content: string, reasoning: string }} string content + CoT
 */
function normalizeContentChunks(content) {
  if (typeof content === "string") return { content, reasoning: "" };
  if (!Array.isArray(content)) return { content: "", reasoning: "" };
  let text = "";
  let reasoning = "";
  for (const chunk of content) {
    if (!chunk || typeof chunk !== "object") continue;
    if (chunk.type === "thinking" && Array.isArray(chunk.thinking)) {
      for (const inner of chunk.thinking) {
        if (inner && typeof inner === "object" && inner.type !== "thinking" && typeof inner.text === "string") {
          reasoning += inner.text;
        }
      }
    } else if (chunk.type === "text" && typeof chunk.text === "string") {
      text += chunk.text;
    }
    // Unknown chunk types (ToolReferenceChunk, ReferenceChunk, forward
    // additions): deliberately ignored — never stringify an object.
  }
  return { content: text, reasoning };
}

module.exports = { normalizeContentChunks };
