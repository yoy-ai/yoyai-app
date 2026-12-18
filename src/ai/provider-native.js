/**
 * provider-native.js — per-provider native adapters (2026-10-23 all-provider audit)
 *
 * WHY THIS EXISTS (boss directive: "deep study every provider, customise for
 * each"): before this file Gemini and Cohere were demo-grade fallbacks inside
 * engine.js — they flattened the whole conversation into ONE text blob, never
 * sent tools, history, images or streaming. Any agent turn on Google/Cohere
 * could not call a single tool and only saw the last user message. This module
 * gives each of them a REAL adapter speaking its native wire format, then
 * normalises the response back to the OpenAI `choices` shape so the shared
 * engine tool loop (truncation guard, anti-stall nudge, tool execution,
 * history) handles them UNCHANGED — zero new loops, zero duplication of the
 * hardened m-64380a85 logic.
 *
 * OpenAI-compatible family (DeepSeek/GLM/Groq/Mistral/xAI/Qwen/Moonshot/
 * MiniMax/local) keeps the existing engine.js path: their prompt caches are
 * AUTOMATIC prefix caches (DeepSeek docs: "enabled by default, no code
 * changes"; Groq docs: "works automatically, no code changes"; Z.AI: context
 * caching) and u4's byte-identical pins deliberately forbid reordering their
 * messages — the stable literal prefix buildEngineUserMessageParts already
 * produces is exactly what those caches need.
 *
 * Per-provider customisation matrix (wire facts verified against official
 * docs 2026-10-23: ai.google.dev generateContent/function-calling,
 * platform.claude.com "Thinking", docs.cohere.com v2 chat reference):
 *
 *  google  — native generateContent / streamGenerateContent(alt=sse);
 *            systemInstruction as its own field (keeps the OpenAI-style
 *            messages[0] position so Gemini's implicit context cache sees a
 *            stable literal prefix); inlineData image parts (data: URIs
 *            parsed, http(s) fetched+inlined); functionDeclarations /
 *            functionCall / functionResponse tool loop; thinkingConfig with a
 *            LOW thinkingBudget on tool turns for reasoning-capable models
 *            (mirrors the OpenAI reasoning_effort=medium cap, m-64380a85 P1);
 *            cachedContentTokenCount surfaced as cached_tokens.
 *  cohere  — v2 /v2/chat messages[] protocol (the old engine.js body sent the
 *            deprecated v1 `message`+`preamble` shape to a v1 URL); role:"tool"
 *            results, v2 tool_calls, text+tool_calls assistant parts, SSE
 *            streaming (content-delta / tool-call-* / message-end).
 *  anthropic— thinking/effort caps live in engine-helpers.buildAnthropicThinking
 *            and are wired in engine.js _callAnthropic.
 */

const { resolveProviderTimeout } = require("./engine-helpers");
const logger = require("../runtime/logger.js");

const GOOGLE_BASE = "https://generativelanguage.googleapis.com/v1beta";
const COHERE_V2_URL = "https://api.cohere.com/v2/chat";

// ── registry access (ONLY TRUTH — mirrors the engine-helpers pattern) ──────
function registryEntry(model) {
  if (!model) return null;
  try {
    const loader = require("./registry-loader");
    return typeof loader.findModel === "function" ? loader.findModel(model) : null;
  } catch (e) {
    logger.debug("[provider-native] registry lookup failed for " + model + ": " + e.message);
    return null;
  }
}

function registryMaxOutput(model, fallback) {
  const entry = registryEntry(model);
  const v = entry && Number(entry.maxOutput);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// ── shared schema cleaning (both adapters) ──────────────────────────────────
// Strip JSON-schema keywords Gemini has historically 400-ed on. Cohere tolerates
// them but stripping is free and keeps one code path.
function cleanToolSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(cleanToolSchema);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "$schema" || k === "additionalProperties") continue;
    out[k] = v && typeof v === "object" ? cleanToolSchema(v) : v;
  }
  return out;
}

// Normalise any adapter result into the OpenAI `choices` shape the shared
// engine loop consumes. finish_reason: tool_calls | length | stop.
function toOpenAIShape(text, toolCalls, finishReason, usage, streamComplete) {
  let fr = "stop";
  if (toolCalls && toolCalls.length > 0) fr = "tool_calls";
  else if (finishReason === "MAX_TOKENS") fr = "length";
  const message = { role: "assistant", content: text || "" };
  if (toolCalls && toolCalls.length > 0) message.tool_calls = toolCalls;
  if (streamComplete === false) message.stream_complete = false;
  return {
    choices: [{ message, finish_reason: fr }],
    ...(usage ? { usage } : {}),
  };
}

// ── Gemini family (extracted AME C628, Lane 3 ai+memory) ───────────────────
// Native generateContent adapter now lives in ./provider-native/gemini (split
// verbatim, band L97-354). The seven module-scope values the band referenced
// are injected explicitly below; GOOGLE_BASE stays here so the family file
// carries no endpoint hostname (routing-guard allowlist is host-only).
const geminiFamily = require("./provider-native/gemini");
geminiFamily.__inject({
  logger,
  resolveProviderTimeout,
  GOOGLE_BASE,
  registryEntry,
  registryMaxOutput,
  cleanToolSchema,
  toOpenAIShape,
});
const { callGemini, geminiThinkingConfig } = geminiFamily;

// ── Cohere family (extracted AME C629, Lane 3 ai+memory) ────────────────────
// v2 /v2/chat messages-protocol adapter now lives in ./provider-native/cohere
// (split verbatim, band L114-317). The five module-scope values the band
// referenced are injected explicitly below; COHERE_V2_URL stays here so the
// family file carries no endpoint hostname (routing-guard allowlist is
// host-only).
const cohereFamily = require("./provider-native/cohere");
cohereFamily.__inject({
  logger,
  resolveProviderTimeout,
  COHERE_V2_URL,
  cleanToolSchema,
  toOpenAIShape,
});
const { callCohere } = cohereFamily;

module.exports = {
  callGemini,
  callCohere,




  geminiThinkingConfig,
  cleanToolSchema,
  toOpenAIShape,
};
