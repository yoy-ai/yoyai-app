"use strict";

/**
 * provider-tuning.js — registry-driven per-provider request-body tuning
 * (W5a m-579173a6; facts refreshed 2026-10-23 after the official
 * create-chat-completion + parameter_settings pages rendered successfully —
 * the initial W5a commit relied on 2024-era audit figures and is corrected
 * here; see the evidence log below.)
 *
 * The generic OpenAI-compatible body in engine._callOpenAICompatible sends
 * only { model, messages, stream, tools?, tool_choice? }. Every provider has
 * documented, provider-specific knobs the generic path never sets. This
 * module is the single home for those knobs — filled in provider by provider
 * across the W5a–W5l units, ALWAYS backed by official wire documentation,
 * and ALWAYS absent-by-default: a provider without an entry gets {} and its
 * wire stays byte-identical (the u4/W3 zero-regression guarantee).
 *
 * NOTE: deliberately a CODE registry, not an ai-model-registry.json field —
 * REGISTRY-SCHEMA.md v1 is LOCKED ("Status: LOCKED"); vocabulary changes
 * require a SCHEMA_VERSION bump and would collide with the weekly
 * registry-auto-updater pipeline. Same design decision as W3's
 * provider-cache-profiles.js.
 *
 * Evidence log (retrieved 2026-10-23, api-docs.deepseek.com):
 *   create-chat-completion (CURRENT schema, model ids deepseek-flash /
 *   deepseek-v4-pro):
 *     · max_tokens: "The value must be between 1 and 384K (393216). When not
 *       set, the default is 8K in non-thinking mode, 64K in thinking mode
 *       (128K with reasoning_effort set to max)." → the earlier 8192 pin was
 *       a 2024-era figure AND actively LOWERED the thinking-mode 64K default;
 *       now the registry-declared maxOutput is sent, clamped to 384K.
 *     · reasoning_effort: TOP-LEVEL param (confirmed in the official curl/
 *       python/node examples), values none|low|high|max, DEFAULT high;
 *       "medium" is accepted but MAPPED TO high server-side, so a "medium"
 *       cap would be a silent no-op. Tool turns pin "low" — the real
 *       decisive-loop step (mirrors the OpenAI reasoning_effort=medium cap
 *       m-64380a85 and the Anthropic 2048 thinking budget).
 *   parameter_settings (official table):
 *     · temperature: Coding / Math → 0.0 (Data Analysis 1.0, Translation
 *       1.3, General 1.3). YOY's agent turns are coding/analysis → 0.0.
 *       (The earlier 1.0 pin equalled the server default — a no-op that
 *       contradicted the official coding recommendation.)
 *   guides/function_calling + kv_cache:
 *     · reasoning_content (stream delta / flat message) is the reasoner CoT
 *       and the API REJECTS requests that feed it back — streaming.js
 *       surfaces it as result.reasoningText, never into fullText/history.
 *     · Context caching: automatic on-disk prefix cache, free — handled by
 *       W3 provider-cache-profiles.js ("auto" mode) with the u4 split;
 *       pinned by w3 + w5a tests.
 *   Z.AI GLM — docs.z.ai (registry audit v5.8.2 2026-09-16 "coding-plan
 *   support per docs.z.ai" + v5.9.1 "official Z.AI audit for GLM-5.3/
 *   Flash/FlashX", retrieved 2026-10-23) [W5b]:
 *     · GLM-4.5 and later (4.5/4.6/4.7 + GLM-5 gen incl. v/flash/flashx/
 *       turbo) are HYBRID reasoning models: CoT ON by default, official
 *       switch body.thinking = {type:"enabled"|"disabled"} (NOT OpenAI
 *       reasoning_effort — that is DeepSeek's top-level param). Agent TOOL
 *       turns pin {type:"enabled"} explicitly; chat turns stay absent
 *       (provider decides when to think for prose; byte-identical wire).
 *     · Legacy GLM-4-series (glm-4/-plus/-air/-flash/-long/32b/4v) and z1
 *       dedicated reasoners are NOT hybrid — `thinking` there is out of
 *       contract; the gate matches glm-4.5+/glm-5+ ids only.
 *     · Thinking streams as delta.reasoning_content — captured provider-
 *       generically by W5a into result.reasoningText; CoT never enters
 *       fullText/history (GLM shares the never-feed-back contract).
 *     · max_tokens: NOT pinned — no wire evidence of a truncating server
 *       default (unlike DeepSeek's 8K unset default); registry maxOutput
 *       (128K/131072 on 4.5+/5.x) is the documented ceiling.
 *     · Context caching: W3 routes zai/zai-coding through the auto prefix-
 *       cache split; pinned by w3 + w5b tests.
 *   xAI Grok — docs.x.ai (openapi.json ChatRequest schema + function-calling
 *   + reasoning guides, retrieved 2026-10-23; docs now branded SpaceXSI)
 *   [W5c]:
 *     · parallel_tool_calls DEFAULTS TRUE on /v1/chat/completions (official
 *       schema: "If set to false, the model can perform maximum one tool
 *       call") — the OPPOSITE of OpenAI. Absent = optimal; there is no
 *       enable flag → engine.js shouldUseParallelToolCalls stays openai-only
 *       and must never fire for x-ai. (Also: Grok 4 / 4.1 retired from the
 *       API 2026-05-15; current gen is 4.5/4.6/4.7.)
 *     · reasoning_effort IS contract on /v1/chat/completions (official
 *       ChatRequest schema — NOT a Responses-only field) for grok-4.5/4.6/
 *       4.7; default "high", reasoning cannot be disabled. Official effort
 *       table: "low" = "Latency-sensitive agentic use and simple tool
 *       calling" — exactly YOY's decisive loop. Tool turns pin "low".
 *       "xhigh" exists on grok-4.6+ (never sent). Legacy grok-3/grok-2 and
 *       non-reasoning variants are out of contract — gate
 *       grokReasoningEffortModel().
 *     · Live Search: search_parameters / web_search_options are null by
 *       default in the schema (opt-in). YOY keeps them OFF — web search is
 *       YOY's tool-loop decision, not a hidden server-side billed one.
 *     · max_tokens is officially DEPRECATED in favour of
 *       max_completion_tokens, and there is no truncating server default →
 *       YOY sends NEITHER; registry maxOutput (16K–131072 across grok-3..
 *       4.7) is the documented ceiling.
 *     · Chat Completions has NO field for reasoning ciphertext (Responses
 *       API only; "Chat Completions is unaffected — it has no field for the
 *       ciphertext"); usage.reasoning_tokens is the only reasoning signal —
 *       nothing extra to capture/withhold beyond W5a's generic path.
 *     · Context caching: automatic prefix cache (W3 "auto" mode split, zero
 *       params). NOTE: the schema now also exposes prompt_cache_key (sticky
 *       routing plumbed to x-grok-conv-id) with NO retention param — logged
 *       for the W6 matrix audit, not wired here (auto mode already optimal).
 *   Alibaba Qwen — Model Studio OpenAI compatible-mode (alibabacloud.com/
 *   help/en/model-studio, retrieved 2026-10-23) [W5e]:
 *     · enable_thinking is a TOP-LEVEL body param in compatible mode
 *       (extra_body={"enable_thinking": ...} in OpenAI SDK terms — the
 *       official docs spell this out for every thinking example). The
 *       OFFICIAL Function Calling guide's tool-loop example pins
 *       extra_body={"enable_thinking": False} — decisive tool calling is
 *       officially recommended WITHOUT thinking. YOY mirrors that pin on
 *       agent tool turns.
 *     · Hybrid-default matrix (official "Deep thinking" page, updated
 *       2026-10-19): qwen3.8-max/flash/27b, qwen3.7-max/plus/flash,
 *       qwen3.6-plus/flash, qwen3.5-plus/flash, qwen-plus/flash (2025-04-28+
 *       snapshots) are hybrid with thinking ON by default — the
 *       enable_thinking:false tool-turn pin is a REAL behavioural override
 *       there. qwen3-* OSS ids (qwen3-235b-a22b, qwen3-32b, ...) are hybrid
 *       with thinking OFF by default — the pin is a no-op stabiliser
 *       (protects the loop if Alibaba flips the default; official batch
 *       docs already mandate explicit enable_thinking on hybrid models).
 *     · Thinking-ONLY models (registry: qwq-32b; family: qvq-*) can never
 *       disable thinking — enable_thinking is out of contract there; gate
 *       rejects them. qwen-4-coder has NO official contract page yet
 *       (Qwen 4 confirmed in training 2026-09-22, unreleased) — gated out
 *       until the docs land (W6 revisit).
 *     · Thinking output streams as delta.reasoning_content / flat
 *       message.reasoning_content — already captured provider-generically
 *       by W5a (result.reasoningText, never fed back; Alibaba's own tool
 *       examples drop reasoning before resubmitting).
 *     · stream_options: {"include_usage": true} — the official streaming
 *       examples set this so the FINAL SSE chunk carries token usage
 *       ({"choices":[],"usage":{...}}). streaming.js already parses that
 *       shape (D06-F001) but nothing ever ASKED for it: qwen streamed turns
 *       recorded 0 tokens. Pin it on streamed calls.
 *     · max_tokens / temperature / top_p: NOT pinned — no compatible-mode
 *       truncating default is documented (registry maxOutput is the
 *       ceiling), and thinking-mode sampling-param rules vary per family
 *       (safer absent; the enable_thinking:false tool turn avoids the
 *       thinking-mode sampling restrictions entirely).
 *     · tool_choice "auto" + parallel function calling: standard
 *       OpenAI-compat shape (guide uses plain tools lists, no special
 *       flags). GLM-on-Bailian needs tool_stream, Qwen does not — YOY's
 *       generic body is already optimal.
 *     · Context caching: implicit and free (DashScope context cache) — W3
 *       "auto" mode split, zero params; pinned by w5e tests.
 *   Mistral La Plateforme (docs.mistral.ai) — [W5d]:
 *     · (see the mistral entry below; evidence retrieved 2026-10-23 from
 *       openapi.yaml + the official reasoning guide.)
 *   Moonshot Kimi — platform.kimi.ai official docs (Model Parameter
 *   Reference + Thinking Models + Reasoning Effort + K3 Tool Calling Best
 *   Practices, retrieved 2026-10-23) [W5f]:
 *     · Sampling is FIXED platform-wide: kimi-k3 temperature 1.0 / top_p
 *       0.95 / n 1 / penalties 0; kimi-k2.6 1.0 thinking / 0.6 non-thinking;
 *       kimi-k2.7-code 1.0. "Fixed" means "passing any other value returns
 *       an error, so do not pass it explicitly" → YOY pins NONE of them
 *       (opposite of DeepSeek temperature 0.0; a wrong pin would hard-400).
 *     · reasoning_effort: kimi-k3-ONLY top-level field, low|high|max,
 *       DEFAULT "max" (over-deliberates the decisive agent loop → pin "low").
 *       Model Parameter Reference (api/models-overview): "切换档位会破坏前缀缓存命中，建议在会话开始前确定
 *       effort 档位，避免中途切换" — switching tiers breaks prefix-cache
 *       hits; decide before the session starts → pinned on EVERY turn, NOT hasTools-
 *       scoped (unlike W5a/W5c/W5d — those providers keep cache validity
 *       because their param scopes don't affect the cached prefix; Kimi's
 *       explicitly does). kimi-k2.6 / kimi-k2.7-code: "Not supported".
 *     · Preserved Thinking (kimi-k3 always-on; kimi-k2.7-code incl.
 *       -highspeed always-on): the API REQUIRES the complete assistant
 *       message passed back to messages AS-IS, INCLUDING reasoning_content
 *       ("you must keep the reasoning_content of every historical assistant
 *       message in messages as-is") — the EXACT OPPOSITE of the DeepSeek/GLM
 *       never-feed-back contract. Engine history sites are provider-gated.
 *       kimi-k2.6 does not require it (thinking.keep defaults null → drop).
 *     · tool_choice: k3 supports auto/none/required; k2.6/k2.7-code reject
 *       "required" (400). YOY sends "auto" only — already safe.
 *     · K3 Tool Calling Best Practices (official): search_tools-style dynamic
 *       loading, tool_choice:"required" first turn then "auto" ("Changing
 *       tool_choice does not invalidate the prefix cache"), reasoning effort
 *       decided before the conversation starts. Logged for the W6 matrix —
 *       YOY's static prompt + auto tool_choice already satisfies the cache
 *       invariants.
 *     · Context caching (context-caching guide, verified in take-over pass):
 *       prefix cache is automatic — zero OpenAI-style params — BUT only
 *       kimi-k3 supports Cache Write (k2.7/k2.6 cannot, official FAQ);
 *       omitted prompt_cache_options defaults 5m TTL; official guidance for
 *       >5m request intervals is ttl 1h (hit price 1/10 of miss, free
 *       renewal on hit, 2+ hits repay the write fee). YOY session cadence
 *       exceeds 5m → pin {mode:"implicit",ttl:"1h"} on k3 (mode: implicit
 *       only). Streaming: usage + cache detail ONLY in the final SSE chunk,
 *       needs stream_options.include_usage=true (W5e Qwen parity).
 */

const _registryLoader = (() => {
  try {
    return require("./registry-loader");
  } catch (_) {
    return null;
  }
})();

/** Registry-declared maxOutput for a model, or null when unavailable. */
function _registryMaxOutput(model) {
  if (!_registryLoader || !model) return null;
  try {
    const entry = typeof _registryLoader.findModel === "function" ? _registryLoader.findModel(model) : null;
    if (entry && Number.isFinite(entry.maxOutput) && entry.maxOutput > 0) return entry.maxOutput;
  } catch (_) {
    /* registry unavailable */
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
  return null;
}

const { PROVIDER_TUNING } = require("./provider-tuning-registry.js");

// [AME C568] Reasoning + preserved-thinking gate family lifted out to
// ./provider-reasoning-family.js (verbatim, was L611-822 here). The band's only
// external dep — the PROVIDER_TUNING registry declared above — is injected as the
// factory parameter: explicit ctx contract, zero closure capture. Public names and
// signatures are unchanged (this module re-exports all 16 below).
const { buildReasoningFamily } = require("./provider-reasoning-family.js");

const {
  zaiHybridThinkingModel,
  zaiReasoningEffortModel,
  grokReasoningEffortModel,
  mistralReasoningEffortModel,
  qwenEnableThinkingModel,
  moonshotReasoningEffortModel,
  moonshotPreservedThinkingModel,
  moonshotPreservedThinking,
  minimaxReasoningEffortModel,
  minimaxPreservedThinkingModel,
  groqReasoningEffortModel,
  cerebrasReasoningEffortModel,
  requiresThinkReplay,
  assistantReplayContent,
  deepseekPreservedThinkingModel,
  requiresPreservedThinking,
} = buildReasoningFamily(PROVIDER_TUNING);

/** Deep-cloned tuning entry for a provider, or null when absent. */
function getProviderTuning(provider) {
  const entry = PROVIDER_TUNING[provider];
  return entry ? { ...entry } : null;
}

/**
 * Request-body params for a provider/model. Providers without a registry
 * entry return {} — their wire stays byte-identical.
 *
 * @param {string} provider provider id from the model registry
 * @param {string} model wire model id (registry maxOutput lookup + reserved
 *   for model-specific knobs in later W5 units, e.g. Qwen enable_thinking)
 * @param {boolean} hasTools true on agent tool-call turns
 * @param {boolean} [isStreaming] true when the request streams (engine
 *   onStream set) — enables stream-scoped knobs (Qwen include_usage)
 * @returns {object} params to Object.assign onto the request body
 */
// Single owner for the `max_tokens` wire field: registry lookup capped by the
// per-provider ceiling for registry-tuned families, explicit number otherwise.
function _applyMaxTokens(params, t, model) {
  if (t.maxTokens === "registry") {
    const base = _registryMaxOutput(model) || t.fallbackMaxTokens || 0;
    if (base > 0) params.max_tokens = Math.min(base, t.maxTokensCeiling || 384 * 1024);
  } else if (Number.isFinite(t.maxTokens) && t.maxTokens > 0) {
    params.max_tokens = t.maxTokens;
  }
}

// Single owner for the hasTools-scoped reasoning_effort contract pins.
// Order is load-bearing: the x-ai gate SETS the field first, then the four
// out-of-contract guards DELETE it back off the wire.
function _applyToolTurnReasoningEffort(params, t, provider, model, hasTools) {
  if (hasTools && t.toolTurnReasoningEffort) {
    // [W5c] xAI Grok: reasoning_effort is contract on chat/completions only
    // for grok-4.5/4.6/4.7 — never send it to grok-3/2 or the non-reasoning
    // variants (unknown-param 400 risk). DeepSeek has no such split (whole
    // platform accepts the param), so the gate is x-ai-only.
    if (provider !== "x-ai" || grokReasoningEffortModel(model)) {
      params.reasoning_effort = t.toolTurnReasoningEffort;
    }
    // [W5d] Mistral: same param, different contract set — only
    // mistral-small-latest / medium-3-5 / large-4-0+ (official reasoning
    // guide); large-3/small-2503/nemo/ministral/codestral/devstral/pixtral
    // and the deprecated magistral reasoners are out of contract.
    if (provider === "mistral" && !mistralReasoningEffortModel(model)) {
      delete params.reasoning_effort;
    }
    // [W5g] MiniMax: reasoning_effort is real ONLY on MiniMax-M3.1-Flash
    // (official chat-completions page: other models IGNORE the field). The
    // M2.x series is retired; MiniMax-M3 plain ignores it too — the gate
    // keeps it off every non-M3.1 wire (both endpoints, minimax + minimax-cn).
    if ((provider === "minimax" || provider === "minimax-cn") && !minimaxReasoningEffortModel(model)) {
      delete params.reasoning_effort;
    }
    // [W5h] Groq: reasoning_effort is documented ONLY for the openai/gpt-oss
    // duo (console.groq.com/docs/reasoning) — every other registry model
    // (llama-*, qwq, r1-distill, mixtral, gemma2) is out of contract →
    // keep the field off their wire.
    if (provider === "groq" && !groqReasoningEffortModel(model)) {
      delete params.reasoning_effort;
    }
    // [W5h] Cerebras: gpt-oss-120b/20b (default medium) + qwen-3.8-27b
    // (default high = Qwen-native xhigh) are the documented effort surface;
    // llama3.1-8b / qwen-3-235b are non-reasoning → no field.
    if (provider === "cerebras" && !cerebrasReasoningEffortModel(model)) {
      delete params.reasoning_effort;
    }
  }
}

// Single owner for the ALL-turns reasoning_effort pin (W5f Kimi k3) — NOT
// hasTools-scoped, because Kimi's param scope changes the cached prefix.
function _applyAllTurnReasoningEffort(params, t, model) {
  // [W5f] Moonshot Kimi k3: reasoning_effort is an ALL-turns top-level field
  // (default "max"). The official reasoning-effort page pins it BEFORE the
  // conversation starts because "switching levels invalidates prefix-cache
  // hits" — so it is NOT hasTools-scoped like the W5a/c/d pins above (those
  // providers' param scopes don't affect the cached prefix; Kimi's does).
  // kimi-k2.6 / kimi-k2.7-code do not support the field (parameter
  // reference) — moonshotReasoningEffortModel() keeps it off their wire.
  if (t.reasoningEffort && moonshotReasoningEffortModel(model)) {
    params.reasoning_effort = t.reasoningEffort;
  }
}

// Single owner for the remaining hasTools-scoped switches (W5b GLM thinking,
// W6 Z.AI effort, W5e Qwen enable_thinking).
function _applyToolTurnFlags(params, t, model, hasTools) {
  // [W5b] Z.AI GLM hybrid-reasoning switch — GLM-4.5+/5.x only; tool turns
  // pin {type:"enabled"}; every other case stays absent (provider default,
  // byte-identical wire; legacy GLM-4/z1 are out of contract for the field).
  if (hasTools && t.thinking?.toolTurns && zaiHybridThinkingModel(model)) {
    params.thinking = { type: t.thinking.toolTurns };
  }
  // [W6] Z.AI reasoning_effort tool-turn pin (default "max" → pin "high").
  if (hasTools && t.reasoningEffort?.toolTurns && zaiReasoningEffortModel(model)) {
    params.reasoning_effort = t.reasoningEffort.toolTurns;
  }
  // [W5e] Qwen compatible-mode: the official Function Calling tool-loop
  // example pins enable_thinking:false — decisive tool calls without hidden
  // CoT latency. Chat turns stay absent (provider decides for prose).
  // Thinking-only qwq/qvq + unshipped qwen-4-* are gated out above.
  if (hasTools && t.enableThinking?.toolTurns === false && qwenEnableThinkingModel(model)) {
    params.enable_thinking = false;
  }
}

// Single owner for stream-only wire knobs (W5e usage chunk, W5f Kimi cache TTL).
function _applyStreamKnobs(params, t, model, isStreaming) {
  // [W5e] Qwen compatible-mode: official streaming examples require
  // stream_options.include_usage so the FINAL chunk carries usage —
  // without it qwen streamed turns record 0 tokens. streaming.js has
  // parsed that chunk shape since D06-F001; this is the request side.
  if (isStreaming && t.streamOptionsIncludeUsage) {
    params.stream_options = { include_usage: true };
  }
  // [W5f] Kimi context-cache TTL: the cache itself is automatic (W3 auto
  // mode, zero OpenAI-style params) — prompt_cache_options only selects the
  // TTL tier, and the omitted default is 5m. YOY session cadence exceeds
  // 5m, so the official context-caching guide prescribes 1h (hit price
  // 1/10, free renewal on hit, 2+ hits repay the write fee; TTL locks at
  // first write so it must be constant across the session). kimi-k3 ONLY
  // — k2.7/k2.6 cannot cache-write; gate = the k3 model set (forward-open
  // for k3.* snapshots).
  if (t.promptCacheTtl && moonshotReasoningEffortModel(model)) {
    params.prompt_cache_options = { mode: "implicit", ttl: t.promptCacheTtl };
  }
}

function buildTuningParams(provider, model, hasTools, isStreaming = false) {
  const t = PROVIDER_TUNING[provider];
  if (!t) return {};
  const params = {};
  _applyMaxTokens(params, t, model);
  if (Number.isFinite(t.temperature)) params.temperature = t.temperature;
  _applyToolTurnReasoningEffort(params, t, provider, model, hasTools);
  _applyAllTurnReasoningEffort(params, t, model);
  _applyToolTurnFlags(params, t, model, hasTools);
  _applyStreamKnobs(params, t, model, isStreaming);
  return params;
}

module.exports = {
  PROVIDER_TUNING,
  getProviderTuning,
  buildTuningParams,
  zaiHybridThinkingModel,
  zaiReasoningEffortModel,
  grokReasoningEffortModel,
  mistralReasoningEffortModel,
  qwenEnableThinkingModel,
  moonshotReasoningEffortModel,
  moonshotPreservedThinkingModel,
  moonshotPreservedThinking,
  minimaxReasoningEffortModel,
  minimaxPreservedThinkingModel,
  groqReasoningEffortModel,
  cerebrasReasoningEffortModel,
  requiresPreservedThinking,
  deepseekPreservedThinkingModel,
  requiresThinkReplay,
  assistantReplayContent,
};
