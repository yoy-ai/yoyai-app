/**
 * PROVIDER_TUNING registry — provider/model tuning constants.
 * [AME C731-x] verbatim extraction from provider-tuning.js L211-609
 * (40960B red-line campaign; zero behaviour change).
 * Consumed by provider-tuning.js via require() seam.
 */

const PROVIDER_TUNING = {
  // [W5l m-579173a6] amazon (Bedrock via official OpenAI-compatible endpoint).
  // Evidence: live wire probe 2026-10-23 — /openai/v1/chat/completions speaks
  // OpenAI error shapes (401 permission_denied_error); AWS docs curl-blocked
  // (2KB shells) so parameter claims stay unpinned per mission evidence bar.
  // documented-absence: no reasoning_effort / thinking / temperature pins.
  // Auth: registry "bearer" = Bedrock API keys; SigV4 NOT needed on this layer.
  amazon: {
    transport: "openai-compatible",
    defaultsVerified: {
      endpoint: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions",
      auth: "bearer (Bedrock API key)",
      toolLoop: true,
    },
    evidenceLog: [
      "wire-probe 2026-10-23: 401 OpenAI-shaped error on /openai/v1/chat/completions",
      "wire-probe 2026-10-23: native /invoke 403 Authorization header missing (SigV4 path, unused)",
    ],
  },
  // ── DeepSeek (api.deepseek.com / api-deepseek.com share the platform) ──
  deepseek: {
    // "registry" → send the registry-declared maxOutput (v4.1-flash 393216 =
    // the 384K API ceiling; legacy v4-pro 65536), hard-clamped to 384K.
    // Unset server default is only 8K non-thinking / 64K thinking.
    maxTokens: "registry",
    fallbackMaxTokens: 65536, // registry unavailable → v4-pro-era safe value
    maxTokensCeiling: 384 * 1024, // 393216, documented hard ceiling
    temperature: 0, // official parameter_settings: Coding/Math 0.0
    toolTurnReasoningEffort: "low", // none|low|high|max; default high; medium maps to high
    // [P3-34 2026-10-27] V4 thinking mode REVERSED the old "never feed CoT
    // back" contract. Official guide (api-docs.deepseek.com/guides/
    // thinking_mode, retrieved 2026-10-27): "If the request carries the tools
    // parameter: the reasoning_content of all previous turns should be passed
    // back to the API and will be concatenated into the context." YOY always
    // sends tools, so dropping it 400s the whole turn ("The reasoning_content
    // in the thinking mode must be passed back to the API") — that red banner
    // the Boss kept seeing after a few turns. Gated to V4 thinking models by
    // deepseekPreservedThinkingModel(): deepseek-reasoner / V3-era chat still
    // reject a fed-back CoT, so the old strip contract stays for them.
    preservedThinking: true,
  },
  "deepseek-cn": {
    // Same platform, CN endpoint — identical wire contract.
    maxTokens: "registry",
    fallbackMaxTokens: 65536,
    maxTokensCeiling: 384 * 1024,
    temperature: 0,
    toolTurnReasoningEffort: "low",
    preservedThinking: true, // same platform, same V4 replay contract [P3-34]
  },

  // ── Z.AI GLM family (docs.z.ai) — [W5b] ──
  zai: {
    // Hybrid-reasoning switch, GLM-4.5+/5.x models only (gate below).
    // Tool turns pin thinking ON explicitly; chat turns stay absent.
    thinking: { toolTurns: "enabled" },
    // [W6 m-579173a6] Default effort is "max" (deep inference). Official
    // docs (docs.z.ai/guides/capabilities/thinking, retrieved 2026-10-23):
    // "reasoning_effort ... only supported by GLM-5.2 and above. Available
    // values: max (default and recommended, deep inference), high (enhanced
    // inference), low (mild inference, only supported by GLM-5.3 and
    // GLM-5.3-FLASH)". Tool turns pin "high": every agent round-trip
    // otherwise deep-infers at the TOP effort tier (latency + tokens);
    // GLM-5.2 maps low/medium→high and xhigh→max, so "high" is contract-
    // safe across 5.2/5.3/5.3-flash.
    reasoningEffort: { toolTurns: "high" },
  },
  "zai-coding": {
    // Coding Plan endpoint (api.z.ai/api/coding/paas/v4) — same wire
    // contract, sold on reasoning quality for agentic coding. Same switch.
    thinking: { toolTurns: "enabled" },
    // [W6] Same reasoning_effort contract; 5.3 family maps none/minimal/low
    // →low and xhigh/max→max, "high" stays native "enhanced inference".
    reasoningEffort: { toolTurns: "high" },
  },

  // ── xAI Grok family (docs.x.ai, now branded SpaceXSI) — [W5c] ──
  "x-ai": {
    // Officially-defaulted-optimal knobs, live-verified 2026-10-23 against
    // the official openapi.json ChatRequest schema: parallel function
    // calling defaults TRUE (absent = optimal — the opposite of OpenAI),
    // Live Search (search_parameters / web_search_options) defaults OFF,
    // and max_tokens is DEPRECATED with no truncating server default (send
    // neither it nor max_completion_tokens). defaultsVerified pins those
    // absences against a future "helpful" param injection — this entry
    // adds no params for them by design.
    defaultsVerified: {
      parallelToolCalls: "enabled", // schema default true — absent = optimal
      liveSearch: "disabled", // search_parameters / web_search_options null
    },
    // grok-4.5/4.6/4.7 support reasoning_effort on chat/completions
    // (official schema + reasoning guide); default "high" over-deliberates
    // the decisive agent loop — the official effort table maps "low" to
    // "latency-sensitive agentic use and simple tool calling".
    toolTurnReasoningEffort: "low", // gated by grokReasoningEffortModel()
  },

  // ── Alibaba Qwen / Model Studio compatible-mode — [W5e] ──
  qwen: {
    // Official Function Calling guide (updated 2026-10-19, retrieved
    // 2026-10-23): the tool-loop example pins extra_body=
    // {"enable_thinking": False} — decisive tool calling WITHOUT thinking
    // is the officially shown configuration. Hybrid-default-ON families
    // (qwen3.8/3.7/3.6/3.5/max/plus/flash commercial) get a real override;
    // hybrid-default-OFF families (qwen3-* OSS) get a no-op stabiliser.
    // Thinking-only qwq/qvq + unshipped qwen-4-coder are gated out.
    enableThinking: { toolTurns: false },
    // Official streaming examples set stream_options={"include_usage":true}
    // so the FINAL SSE chunk carries usage — without it streamed turns
    // record 0 tokens (streaming.js parses the shape since D06-F001; this
    // is the missing request side).
    streamOptionsIncludeUsage: true,
  },

  // ── Mistral La Plateforme (docs.mistral.ai) — [W5d] ──
  mistral: {
    // Official schema facts (openapi.yaml ChatCompletionRequest, retrieved
    // 2026-10-23): parallel_tool_calls defaults TRUE (absent = optimal, same
    // as xAI — shouldUseParallelToolCalls stays openai-only), prompt_cache_key
    // exists but W3 keeps mistral in "auto" mode (server-side prefix cache;
    // pinned by w5d tests), max_tokens has no documented truncating default
    // (registry maxOutput is the ceiling, not a pin), and the request body is
    // additionalProperties:false — unknown params hard-400, so every absence
    // below is a deliberate pin.
    defaultsVerified: {
      parallelToolCalls: "enabled", // schema default: true
      promptCacheKey: "w3-auto-mode", // param exists; W3 profile keeps it off
    },
    // Official reasoning guide (retrieved 2026-10-23): reasoning_effort="high"
    // recommended for agentic and code use cases on mistral-medium-3-5 (also
    // mistral-small-latest, mistral-large-4-0). With effort="high" the
    // response content becomes a ContentChunk[] — normalized by
    // content-chunks.js [W5d]. NOTE: values differ per platform — Mistral
    // enum none/minimal/low/medium/high (NOT DeepSeek's none/low/high/max).
    toolTurnReasoningEffort: "high", // gated by mistralReasoningEffortModel()
  },

  // ── Moonshot Kimi family (platform.kimi.ai docs; api.moonshot.ai / .cn) [W5f] ──
  moonshot: {
    // Sampling FIXED platform-wide (temperature 1.0 / top_p 0.95 / n 1 /
    // penalties 0 on k3; 1.0-thinking/0.6-non-thinking on k2.6) — passing
    // any other value ERRORS. defaultsVerified pins those absences against
    // a future "helpful" param injection (a wrong temperature pin 400s).
    defaultsVerified: {
      sampling: "fixed", // temperature / top_p / n / presence_penalty / frequency_penalty
    },
    // kimi-k3-only top-level field (k2.6 / k2.7-code: "Not supported").
    // Default "max" over-deliberates the agent loop → "low". Pinned on ALL
    // turns (official page: switching levels mid-session invalidates
    // prefix-cache hits — the opposite trade-off of W5a/c/d tool-scoped pins).
    reasoningEffort: "low", // low|high|max; gated by moonshotReasoningEffortModel()
    // Preserved Thinking marker (kimi-k3 + kimi-k2.7-code): reasoning_content
    // MUST be passed back in messages as-is. Consumed by engine.js history
    // sites via moonshotPreservedThinking() — NEVER emitted onto the wire.
    preservedThinking: true,
    // [Take-over fact refresh, context-caching guide] Cache TTL: omitted
    // default 5m; official >5m-interval guidance is 1h (hit 1/10 of miss,
    // free renewal, 2+ hits repay the write fee — same TTL reasoning as W4
    // Anthropic). kimi-k3 ONLY (k2.7/k2.6 cannot cache-write).
    promptCacheTtl: "1h", // → prompt_cache_options={mode:"implicit",ttl:"1h"}
    // Usage + cache detail live ONLY in the final SSE chunk — streamed
    // calls need include_usage (W5e parity; streaming.js parses the shape).
    streamOptionsIncludeUsage: true,
  },
  "moonshot-cn": {
    // Same platform, CN endpoint (api.moonshot.cn) — identical wire contract.
    defaultsVerified: { sampling: "fixed" },
    reasoningEffort: "low",
    preservedThinking: true,
    promptCacheTtl: "1h",
    streamOptionsIncludeUsage: true,
  },

  // ── MiniMax family (platform.minimaxi.com / .io; api.minimax.io + .cn) [W5g] ──
  minimax: {
    // Official chat-completions contract (retrieved 2026-10-23): temperature
    // and top_p are "暂不支持指定，传入的值不会生效" (fixed 1 / 0.95) — pins
    // them as verified absences. max_completion_tokens (NOT max_tokens —
    // that field is not in the current contract) is documented with a
    // RECOMMENDED value (131072 for M3.x / 65536 for M2.x) but no truncating
    // absent-default → deliberately NOT pinned (same evidence bar as W5b
    // GLM; registry maxOutput stays the ceiling). tool_choice and
    // parallel_tool_calls are absent from the current parameter table
    // (generic path decisions — logged for the W6 sweep). inter_tool_context
    // (M2-era guide param) is GONE from the M3 contract — never send it.
    defaultsVerified: {
      sampling: "fixed", // temperature 1 / top_p 0.95 — passed values are ignored
      maxTokensField: "max_completion_tokens", // current-contract field name
      interToolContext: "removed", // M2-era param, absent from M3 contract
      toolChoice: "undocumented", // not in the current param table (W6 sweep)
    },
    // reasoning_effort: low|medium|high|xhigh|max, and ONLY MiniMax-M3.1-Flash
    // supports real effort adjustment ("其他模型会忽略该字段" — others IGNORE
    // it). Thinking is FORCED on for M3.1-Flash (thinking.type "disabled" →
    // HTTP 400) and the omitted default effort is "max" — over-deliberation
    // for the decisive agent loop → "low" on tool turns (chat turns keep the
    // default: passive auto-cache has no documented effort coupling, unlike
    // Kimi's all-turns pin).
    toolTurnReasoningEffort: "low", // gated by minimaxReasoningEffortModel()
    // Interleaved Thinking contract (official tool-use guide): the COMPLETE
    // assistant message incl. reasoning_content MUST be replayed in history
    // ("都需要完整回传模型返回的消息") — same Preserved-Thinking family as
    // kimi-k3, OPPOSITE of the DeepSeek/GLM never-feed-back contract.
    // Documented for M3.1-Flash (the Agentic Model); M3 plain / M2.x are
    // gated out (no contract statement — W6 revisits if MiniMax publishes).
    preservedThinking: true, // gated by minimaxPreservedThinkingModel()
    // stream_options.include_usage IS contract (default false) — the final
    // SSE chunk carries full usage incl. prompt_tokens_details.cached_tokens
    // (auto-cache telemetry; D06-F001 parses the chunk, this is the request
    // side — W5e/W5f parity).
    streamOptionsIncludeUsage: true,
  },
  "minimax-cn": {
    // Same platform, CN endpoint (api.minimaxi.com per cache guide env
    // table) — identical wire contract.
    defaultsVerified: {
      sampling: "fixed",
      maxTokensField: "max_completion_tokens",
      interToolContext: "removed",
      toolChoice: "undocumented",
    },
    toolTurnReasoningEffort: "low",
    preservedThinking: true,
    streamOptionsIncludeUsage: true,
  },

  // ── CN crowd [W5i]: doubao / ernie / hunyuan / stepfun-plan ──
  // 2026-10-23 evidence pass: all four official docs (volcengine Ark,
  // qianfan v2, tencent cloud 111007, stepfun platform) are SPA-shelled —
  // params tables NOT machine-readable. Per the mission evidence bar
  // (w5b/w5g precedent): NOTHING is pinned without a primary source.
  // These entries document the verified transport facts + explicit
  // absence-pins so the next agent (or a browser-enabled pass) can upgrade
  // them without re-deriving scope.
  doubao: {
    // Ark /api/v3 is OpenAI-compatible (Ark guide). Endpoint + tool-loop
    // wired in engine-helpers [W5i]. Params: UNVERIFIED (SPA) — no pins.
    defaultsVerified: { paramsTable: "SPA-unreadable", toolLoop: "openai-compat" },
  },
  ernie: {
    // qianfan v2 domain-migration notice (Apr 2025) confirms /v2 is the
    // current OpenAI-compat surface. ERNIE 5.1 (May 2026) agent-focused.
    // Params: UNVERIFIED (SPA) — no pins.
    defaultsVerified: { paramsTable: "SPA-unreadable", toolLoop: "openai-compat" },
  },
  hunyuan: {
    // Official OpenAI-compat doc 111007 (Apr 2026): "直接使用 OpenAI 官方
    // SDK... base_url + api_key". Params: UNVERIFIED (SPA shell on curl) —
    // no pins.
    defaultsVerified: { paramsTable: "SPA-unreadable", toolLoop: "openai-compat" },
  },
  "stepfun-plan": {
    // Step Plan sibling endpoint api.stepfun.ai/step_plan/v1 (OpenAI SDK).
    // Endpoint was MISSING from ENDPOINTS map (dead-wire bug, fixed in
    // engine-helpers [W5i]). Params: UNVERIFIED (SPA) — no pins.
    defaultsVerified: { paramsTable: "SPA-unreadable", toolLoop: "openai-compat" },
  },

  // ── Turbo crowd [W5h]: groq / cerebras / together (official docs read
  // 2026-10-23: console.groq.com/docs/reasoning, inference-docs.cerebras.ai
  // /capabilities/reasoning + /parameters, docs.together.ai /parameters +
  // /reasoning pages) ──
  groq: {
    // reasoning_effort low|medium|high is documented ONLY for the
    // openai/gpt-oss duo (the registry's only VISIBLE groq models today);
    // every other registry model (llama-*, qwen-qwq-32b, r1-distill,
    // mixtral, gemma2 — all hidden) is out of contract → gate keeps it off.
    toolTurnReasoningEffort: "low", // gated by groqReasoningEffortModel()
    defaultsVerified: {
      // "Must be set to either parsed or hidden when using tool calling or
      // JSON mode" + raw-with-tools is a HARD 400. The tool-mode default
      // already flips to parsed → NEVER send reasoning_format (also avoids
      // the engine message.reasoning capture gap entirely).
      reasoningFormat: "never-send",
      // include_reasoning is mutually exclusive with reasoning_format —
      // never combine.
      includeReasoning: "exclusive",
      // n=1 only (400 on other values) — engine never sends n; pinned as a
      // verified absence against future param injection.
      samplingN: "1-only",
    },
    // No max_tokens pin (no truncating absent-default documented; registry
    // maxOutput 16384 is the gpt-oss ceiling) and no temperature/top_p pins
    // (no platform-locked values). W3 auto-mode passive cache (≥512 tokens)
    // stays untouched — zero explicit cache params.
  },
  cerebras: {
    // gpt-oss-120b/20b: effort low|medium|high, DEFAULT medium, cannot
    // disable. qwen-3.8-27b: DEFAULT high ("high" maps to Qwen-native
    // xhigh) — over-deliberates the decisive agent tool loop → "low".
    toolTurnReasoningEffort: "low", // gated by cerebrasReasoningEffortModel()
    defaultsVerified: {
      // OFFICIAL BAN: "Do not send Qwen-native parameters such as
      // disable_reasoning, enable_thinking, preserve_thinking, or
      // thinking_budget. Use reasoning_effort and clear_thinking instead."
      // Cerebras must NEVER inherit the W5e Alibaba enable_thinking pin —
      // per-provider tuning isolation is load-bearing here.
      nativeQwenParams: "banned",
      // Default response format is already separated/parsed per model —
      // nothing to pin.
      reasoningFormat: "never-send",
      // clear_thinking false/omitted PRESERVES historical assistant
      // reasoning (the default) — true strips it. Omit = keep default.
      clearThinking: "default-preserve",
    },
    // Reasoning tokens count toward max_completion_tokens + usage (billing
    // note) — no truncating absent-default documented, registry maxOutput
    // stays the ceiling. No sampling pins. W3 auto-mode cache untouched.
  },
  // ── Ollama (local) [W5k]: docs.ollama.com/api/openai-compatibility.md +
  // ollama/ollama docs/api.md (both read live 2026-10-23) ──
  ollama: {
    // ▸ TRANSPORT: /v1/chat/completions is an OpenAI-COMPATIBLE SUBSET.
    //   Officially SUPPORTED request fields: model, messages (text + Array of
    //   content parts), frequency_penalty, presence_penalty, response_format,
    //   seed, stop, stream, stream_options.include_usage, temperature, top_p,
    //   max_tokens, tools, reasoning_effort, reasoning.effort.
    // ▸ OFFICIALLY UNSUPPORTED (must stay OFF our wire): tool_choice,
    //   logit_bias, user, n, logprobs. Image content accepts BASE64 ONLY —
    //   "Image URL" is explicitly unchecked in the field matrix.
    // ▸ NATIVE-ONLY KNOBS: keep_alive (default 5m) and options.num_ctx exist
    //   on /api/chat but NOT on the /v1 compat surface → never sent here.
    //   W6 FLAG: registry advertises up to 128K contextWindow but Ollama
    //   serves its own loaded num_ctx (server default, typically 4096) while
    //   the request carries no num_ctx → real truncation risk vs the registry
    //   number. Fixing it needs the native transport, out of scope here.
    // ▸ THINKING: reasoning_effort / reasoning.effort are honoured and are
    //   MODEL-DEFINED (discover via /api/show). Compatibility aliases:
    //   "minimal"→"low", "xhigh"/"ultra"→"max"; GPT-OSS keeps the OpenAI
    //   conversion ("minimal"→"low", "xhigh"/"ultra"→"high", "none" off).
    //   With no registry reasoning model present, nothing is pinned.
    suppressToolChoice: true, // official [ ] tool_choice — never ride this wire
    defaultsVerified: {
      toolChoice: "unsupported", // [ ] in the official supported-request-fields matrix
      imageInput: "base64-only", // "Image URL" explicitly unchecked
      n: "unsupported", // [ ] — never pin
      logitBias: "unsupported", // [ ] — never pin
      user: "unsupported", // [ ] — never pin
      reasoningEffort: "model-defined", // /api/show is the only truth; no registry reasoner → no pin
      maxTokens: "implicit-4096-registry", // engine generic body never pins for this provider; registry maxOutput stays informational
      contextWindow: "server-num-ctx", // num_ctx is native-only → W6 flag vs registry 128K
      keepAlive: "native-only", // default 5m on /api/chat; not on /v1
      cache: "auto-prefix", // W3 CACHE_AUTO — server-side KV reuse on identical prefixes
    },
  },
  // ── Perplexity [W5j]: docs.perplexity.ai llms.txt + agent-api/models.md +
  // migrate-from-sonar/overview + api-reference/gateway-chat-completions-post
  // (all read live 2026-10-23) ──
  perplexity: {
    // ▸ REGISTRY ROT (W6 flag): 5 of 6 registry models are GONE from the
    //   official catalog. Agent API catalog carries ONLY `perplexity/sonar`
    //   (agent-api/models.md pricing table). sonar-pro / sonar-reasoning /
    //   sonar-reasoning-pro / sonar-deep-research / r1-1776 = ZERO hits in
    //   agent-api/models.md AND router/models.md. Same rot class as W5h
    //   cerebras/together — registry must be reconciled in W6, not here.
    // ▸ SONAR CHAT COMPLETIONS SUNSET: official migrate page — "Sonar Chat
    //   Completions support ended on September 27, 2026. Synchronous and
    //   streaming requests keep working: they are being reformulated as
    //   Agent API requests, rolling out gradually by model. Asynchronous
    //   Sonar requests are not reformulated and are no longer supported."
    //   → our sync+stream transport still holds; NO async path may be added.
    // ▸ 400-GUARD (OpenAI-schema surface, /orchestrator/v1/chat/completions):
    //   "Requests using an unsupported parameter fail with a 400 naming the
    //   parameter." REJECTED: seed, logit_bias, top_logprobs, functions,
    //   function_call, modalities, audio, prediction, web_search_options,
    //   moderation, verbosity, stream_options.include_obfuscation=true, plus
    //   ANY unrecognized top-level field. Accepted only AT DEFAULT: n(1),
    //   logprobs(false), store(false), presence_penalty(0),
    //   frequency_penalty(0). → none of these may ever be pinned here
    //   (documented-absence entry, W5f precedent).
    // ▸ TOOL LOOP: registry marks toolCalling:false on all 6 models and the
    //   catalog surface needs a `description` on every function tool — stay
    //   OUT of TOOL_PROVIDERS_OPENAI (keyless fallback path) until a live
    //   key proves the contract. W6 decision item.
    defaultsVerified: {
      reasoningEffort: "provider-default", // "When reasoning_effort is omitted, the provider's default applies; defaults vary by provider and model" → never pin
      maxTokens: "compat-rename", // gateway honors max_tokens AND max_completion_tokens; Agent API renames to max_output_tokens → absence pin (registry maxOutput 4096/8192 informational only)
      webSearch: "built-in-grounded", // Sonar grounds natively; web_search_options is a hard 400 on the OpenAI-schema surface and filters move into the web_search tool
      n: "1-only",
      cache: "no-cache-params-legacy", // W3 CACHE_NONE held: gateway exposes prompt_cache_key/prompt_cache_options/prompt_cache_retention, but that surface needs an endpoint migration → W6 upgrade path, never pinned blind
      tools: "not-a-tool-provider", // toolCalling:false across registry; function tools require description
    },
  },
  together: {
    // Registry today holds ONLY non-reasoning instruct models (Llama-3.3/
    // Llama-4 Turbo, Qwen3-235B/Qwen2.5-*, DeepSeek-V3, Nemotron) + flux
    // image models. The hybrid switch body.reasoning={enabled} and the
    // gpt-oss-120b-only reasoning_effort have NO registry models to ride
    // on → documented-absence entry (W5f precedent) guards the wire against
    // future param injection. DeepSeek-R1 reasons via <think> tags INSIDE
    // content — streaming.js _stripper already handles it (W5d path).
    defaultsVerified: {
      hybridSwitch: "absent-from-registry", // body.reasoning={enabled} — no hybrid models sold today
      reasoningEffort: "absent-from-registry", // gpt-oss-120b-only; not in registry
      maxTokens: "unset-default", // "Typical default: unset" — no truncating default, never pin (W5b/W5g bar)
      deepseekR1: "think-tags-in-content", // no separate reasoning field; W5d stripper path
    },
  },
};

module.exports = { PROVIDER_TUNING };
