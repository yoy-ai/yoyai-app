/**
 * provider-cache-profiles.js — registry-driven prompt-cache capability matrix
 *
 * [W3 m-579173a6 2026-10-23] Unblocks u4's hard gate: the static/dynamic
 * system-prompt split was provider==="openai" only, so the 17 OpenAI-compatible
 * tool providers (DeepSeek/GLM/Groq/Mistral/xAI/Qwen/Moonshot/MiniMax/...)
 * kept a per-turn-mutating system prompt and their AUTOMATIC prefix caches
 * could never hit.
 *
 * Three modes, decided per provider by WIRE EVIDENCE (official docs), never
 * by assumption:
 *
 *   "explicit" — provider speaks OpenAI's cache params (prompt_cache_key /
 *                prompt_cache_retention). Split + params. (OpenAI only today.)
 *   "auto"     — provider caches the literal request prefix AUTOMATICALLY.
 *                Split (so the prefix is byte-stable) but NO extra params:
 *                injecting OpenAI-only params into a compat endpoint risks
 *                a 400 (u4 caught exactly that pre-gate).
 *   "none"     — no published automatic prefix-cache evidence (yet). Wire
 *                stays byte-identical — the u4 zero-regression guarantee,
 *                preserved until the matching w5 unit wire-verifies it.
 *
 * Evidence log (retrieved 2026-10-23):
 *   DeepSeek  — api-docs.deepseek.com/guides/kv_cache: "enabled by default for
 *               all users ... without needing to modify their code". Disk
 *               cache; hits need a FULL match of a persisted prefix unit.
 *   DashScope — alibabacloud context-cache: implicit cache free, automatic,
 *               min 256 tokens (therouter.ai cross-provider comparison).
 *   Groq      — docs: works automatically, no code changes.
 *   Z.AI/GLM  — docs: context caching automatic (audit W1/W2).
 *   Mistral / xAI / Moonshot / MiniMax / local (Ollama/LM Studio) —
 *               automatic prefix caches (audit W1/W2 family finding).
 *   Cerebras  — automatic prompt caching, no code changes (fireworks review).
 *   OpenAI    — developers.openai.com prompt-caching: prompt_cache_key routes
 *               shards; extended retention prompt_cache_retention up to 24h.
 */

const CACHE_EXPLICIT = "explicit";
const CACHE_AUTO = "auto";
// [W5h m-579173a6 2026-10-23] Keyed-auto: automatic prefix caching PLUS a
// schema-contract prompt_cache_key routing hint (no retention param on the
// platform — sending OpenAI's prompt_cache_retention there would be an
// unknown-param 400 risk, the exact failure mode u4 was built to prevent).
const CACHE_KEYED_AUTO = "keyed-auto";
const CACHE_NONE = "none";

const PROVIDER_CACHE_PROFILES = {
  // ── explicit cache params (OpenAI-only params allowed on the wire) ──
  openai: CACHE_EXPLICIT,

  // ── keyed-auto: automatic prefix caching + schema-contract prompt_cache_key
  //    routing hint (key ONLY — the platform has no retention param) ──
  cerebras: CACHE_KEYED_AUTO, // [W5h] apiref chat-completions schema (retrieved
  // 2026-10-23): prompt_cache_key "optional routing hint... available for all
  // models", "Prompt caching works automatically when this field is omitted"
  // — auto cache + key hint, but prompt_cache_retention is NOT in the schema
  // (0 hits) so it must never be sent here.

  // ── automatic prefix caching — split applies, zero extra params ──
  deepseek: CACHE_AUTO, // official kv_cache doc
  "deepseek-cn": CACHE_AUTO, // same api.deepseek.com endpoint
  groq: CACHE_AUTO, // "works automatically, no code changes"
  zai: CACHE_AUTO, // Z.AI context caching
  "zai-coding": CACHE_AUTO, // coding-plan endpoint, same platform
  zhipu: CACHE_AUTO, // same api.z.ai platform
  "zai-cn": CACHE_AUTO, // bigmodel.cn, same platform
  qwen: CACHE_AUTO, // DashScope implicit cache (free)
  "qwen-coding": CACHE_AUTO, // coding-intl.dashscope, same platform
  "qwen-cn": CACHE_AUTO, // same dashscope platform
  // [cache-audit 2026-12-06] FLIPPED auto -> keyed-auto. Official API reference
  // (docs.mistral.ai/api, POST /v1/chat/completions Request Body) lists
  // prompt_cache_key: "A cache key for prompt caching. Use the same key for
  // requests with shared prompt prefixes ... to increase cache hits." The
  // prompt-caching guide: "Set the same prompt_cache_key on requests that are
  // likely to share a prefix" and "doesn't guarantee one" — a best-effort
  // routing hint on top of the automatic prefix cache. Key ONLY: Mistral's
  // request body is additionalProperties:false, so nothing else may ride this.
  mistral: CACHE_KEYED_AUTO,
  // [cache-audit 2026-12-06] FLIPPED auto -> keyed-auto. Official API reference
  // (docs.x.ai/developers/rest-api-reference/inference/chat-completions, Request
  // Body): prompt_cache_key "A stable cache key for best-effort sticky routing /
  // prompt-cache hits across requests sharing a prompt prefix. Plumbed to
  // x-grok-conv-id". grok-4.7 model page: "without it you often pay full input
  // price on a cache-cold server." Key ONLY (no retention param in the schema).
  "x-ai": CACHE_KEYED_AUTO,
  moonshot: CACHE_AUTO, // Kimi context caching
  "moonshot-cn": CACHE_AUTO, // same platform (.cn endpoint)
  // [W6 m-579173a6 2026-10-23] Same-platform siblings that were missed by the
  // w3 sweep — the registry carries four providers whose cache behaviour is
  // IDENTICAL to an already-auto sibling, so leaving them "none" was a pure
  // 0%-hit-rate hole, not a safety choice:
  //   qwen-coding-cn -> coding.dashscope.aliyuncs.com (qwen-coding/qwen-cn = auto)
  //   jan            -> http://localhost:1337/v1  (local:true, same KV reuse as
  //                     lmstudio/ollama)
  //   llamacpp       -> http://localhost:8080     (local:true, llama.cpp server
  //                     keeps the KV/prefix cache across requests)
  //   openrouter     -> openrouter.ai/api/v1; official prompt-caching guide:
  //                     "OpenRouter passes through each provider's prompt
  //                     caching" + provider sticky routing — split is the only
  //                     lever YOY holds (no params sent, auto contract).
  "qwen-coding-cn": CACHE_AUTO, // same DashScope CN coding platform
  jan: CACHE_AUTO, // local server, automatic KV reuse
  llamacpp: CACHE_AUTO, // local server, automatic KV reuse
  openrouter: CACHE_AUTO, // passthrough of upstream provider caches
  minimax: CACHE_AUTO, // audit family finding
  "minimax-cn": CACHE_AUTO, // same platform (.cn endpoint)
  ollama: CACHE_AUTO, // server-side KV cache reuse on identical prefixes
  lmstudio: CACHE_AUTO, // local, same mechanism
  together: CACHE_AUTO, // [W5h flip, was none] official prompt-caching doc:
  // "automatic on serverless inference and dedicated model inference.
  // There's no parameter... to turn it on" — cache entries "typically last
  // about an hour", shared across the fleet; the split (byte-stable prefix)
  // is the only lever YOY has, exactly the auto-mode contract.

  // ── no published auto-cache evidence yet — byte-identical wire (mode none);
  //    the matching w5 unit flips these only after wire verification ──
  // [W5h 2026-10-23] together REMOVED from this tier — the official prompt-
  // caching page (docs.together.ai/docs/inference/chat/prompt-caching, live
  // re-read this pass) states caching is "automatic on serverless inference...
  // no parameter, header, or account setting to turn it on" → flipped to
  // CACHE_AUTO below. Its guide-only prompt_cache_key (usage examples, not
  // yet in the reference schema — 0 hits in chat-completions.md) stays
  // OFF the wire until the schema declares it.
  perplexity: CACHE_NONE,
  // [W6 m-579173a6 2026-10-23] doubao FLIPPED none -> auto. Volcengine Ark
  // context-cache doc (www.volcengine.com/docs/ark/context-cache, live read
  // this pass) verbatim: "隐式缓存：自动启用，用户无需额外配置，且无法关闭 ...
  // 系统会自动识别请求中的公共前缀并进行缓存" — automatic implicit prefix
  // caching, cannot be disabled, zero config: exactly the auto contract. The
  // split is the ONLY lever YOY has (byte-stable prefix), no extra params.
  doubao: CACHE_AUTO,
  // [W6] ernie FLIPPED none -> auto. Baidu Qianfan "prompt cache" doc
  // (cloud.baidu.com/doc/qianfan-docs/s/7m8r1wke3, live read this pass)
  // verbatim: "对于支持prompt cache功能的模型，系统会自动为所有用户开启prompt
  // cache模式，用户无需修改代码即可享受该功能 ... 查找该请求的前缀部分是否已
  // 存储在缓存中" and hits are reported in usage.cached_tokens (bare key —
  // already covered by usage-normalize's raw.cached_tokens branch). Documented
  // model scope at time of writing: ERNIE-4.0-Turbo-8K.
  ernie: CACHE_AUTO,
  // hunyuan stays none: the Tencent prompt-cache guide that documents
  // prompt_cache_key / X-Session-ID is published for the TokenHub platform
  // (tokenhub.tencentmaas.com), NOT for the hunyuan cloud endpoint this
  // provider targets (api.hunyuan.cloud.tencent.com/v1). No wire evidence for
  // the latter => byte-identical wire (the u4 guarantee). W6 flag: verify on a
  // live hunyuan key before flipping.
  hunyuan: CACHE_NONE,

  // [W7 2026-11-04] google — matrix completeness + evidence. google rides
  // the NATIVE lane (provider-native/gemini.js), so the OpenAI-compat gate
  // never ran for it; the split now lives in the adapter itself
  // (applyGeminiCacheSplit): static prefix in systemInstruction, dynamic
  // tail inside the last user turn. Evidence
  // (ai.google.dev/gemini-api/docs/caching): "implicit caching is enabled
  // by default"; hits report in cachedContentTokenCount — already surfaced
  // in _geminiUsage (inputIncludesCache stays true).
  google: CACHE_AUTO,
  // [W8 2026-11-04] anthropic (Claude) — was MISSING from the matrix entirely, which
  // is the worst failure shape: providerCacheMode("anthropic") returned "none", so
  // nothing flagged that the SDK lane cached a MUTATING block (see
  // anthropic-system-split.js). Claude takes no OpenAI params — its cache is
  // explicit cache_control blocks on the NATIVE lane (provider-adapters.callAnthropic
  // + per-model min-token gate), so "auto" here means: split applies, ZERO extra
  // params on the wire. Evidence (docs.anthropic.com/en/docs/build-with-claude/
  // prompt-caching): cache_control {"type":"ephemeral"}, 5-min TTL, per-model
  // MINIMUM cacheable prefix (512/1024/2048/4096 tokens) — anything shorter is
  // silently not cached, which is why the flat ">1000 chars" gate was wrong.
  anthropic: CACHE_AUTO,
  // [W8] xai alias — the registry carries BOTH "x-ai" (engine route ids) and
  // "xai" (capability-normalised id). Only "x-ai" was in this table, so any
  // caller passing the normalised id fell through to "none" and the split never
  // ran. Same platform as "x-ai" => same mode (keyed-auto since 2026-12-06).
  xai: CACHE_KEYED_AUTO,

  // ── deliberate NONE — catalog-only providers (no engine adapter, so no wire
  //    to split and no cache to hit). Written down so the coverage test can tell
  //    "decided" from "forgotten".
  cohere: CACHE_NONE, // native lane (provider-native/cohere.js); Cohere chat v2
  // publishes no automatic prompt-cache contract => byte-identical wire.
  yi: CACHE_NONE, // 01.AI — registry catalog entry, no engine route
  meta: CACHE_NONE, // Llama catalog entries, served via other providers
  amazon: CACHE_NONE, // Bedrock catalog entry, no engine route
  stepfun: CACHE_NONE, // registry catalog entry, no engine route
  // [main-red fix 2026-12-05] #4929 added search-only providers. They are
  // per-call REST APIs (POST /search), not chat completions — there is no
  // prompt prefix to cache, so no cache contract exists to hit. Decided
  // "none" so the w8 coverage test can tell "decided" from "forgotten".
  tavily: CACHE_NONE, // per-call search REST API, no prompt-cache contract
  brave: CACHE_NONE, // per-call search REST API, no prompt-cache contract
  serpapi: CACHE_NONE, // per-call SERP REST API, no prompt-cache contract
};

/**
 * @param {string} provider raw provider id as engine.js receives it
 * @returns {"explicit"|"auto"|"none"} — never undefined; unknown ⇒ none
 *   (conservative default preserves the u4 byte-identical guarantee).
 */
function providerCacheMode(provider) {
  if (typeof provider !== "string") return CACHE_NONE;
  const p = PROVIDER_CACHE_PROFILES[provider];
  return p === CACHE_EXPLICIT || p === CACHE_AUTO || p === CACHE_KEYED_AUTO ? p : CACHE_NONE;
}

/** Split (reorder) the system prompt for every provider with any cache. */
function shouldSplitForCache(provider) {
  return providerCacheMode(provider) !== CACHE_NONE;
}

/** May the wire carry OpenAI-style cache params (prompt_cache_key/retention)? */
function supportsExplicitCacheParams(provider) {
  return providerCacheMode(provider) === CACHE_EXPLICIT;
}

/**
 * [W5h] May the wire carry prompt_cache_key ALONE (no retention)? True for
 * platforms whose chat-completions SCHEMA declares prompt_cache_key as an
 * optional routing hint while automatic caching stays on when omitted —
 * Cerebras today ("Prompt caching works automatically when this field is
 * omitted"). Keyed-auto sits between auto and explicit: split + key, but
 * never prompt_cache_retention (not in that platform's schema).
 */
function supportsCacheKeyHint(provider) {
  return providerCacheMode(provider) === CACHE_KEYED_AUTO;
}

module.exports = {
  PROVIDER_CACHE_PROFILES,
  providerCacheMode,
  shouldSplitForCache,
  supportsExplicitCacheParams,
  supportsCacheKeyHint,

  CACHE_AUTO,

  CACHE_NONE,
};
