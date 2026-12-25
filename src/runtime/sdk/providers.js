const logger = require("../logger.js");
/**
 * YOY SDK Runtime — Provider Factory
 * Wraps Vercel AI SDK v6 providers for all supported models.
 *
 * Supported providers:
 *   anthropic, openai, google, groq, deepseek,
 *   mistral, x-ai, minimax, cerebras, perplexity, lmstudio, jan, llamacpp, custom
 */

const { createAnthropic } = require("@ai-sdk/anthropic");
const { createOpenAI } = require("@ai-sdk/openai");
const { createGoogleGenerativeAI } = require("@ai-sdk/google");
const { lockedKeysError } = require("./locked-keys-error");
const { COMPAT_PROVIDERS, MODEL_LABELS, DEEPSEEK_API_ALIASES, SMART_ROUTE_TIERS } = require("./providers-data");
const pkd = require("./provider-key-diagnosis"); // [MS-CERT 10.1.2.10]
const {
  withTimeoutSignal: _withTimeoutSignal,
  resilientFetch: _resilientFetch,
  resilient: _resilient,
  single: _single,
} = require("./resilient-fetch"); // [AME C454] resilient-fetch block extracted verbatim → resilient-fetch.js

// [2026-12-24] registry-driven provider defaults (no model literals in the factory)
let _registryDefaults = null;
function _regDefaults() {
  if (_registryDefaults === null) {
    try {
      _registryDefaults = require("../../ai/registry-default-model");
    } catch (_err) {
      _registryDefaults = false;
      logger.warn(
        "[SDK:Providers] registry-default-model unavailable — factory defaults keep their literal: " +
          (_err && _err.message ? _err.message : String(_err)),
      );
    }
  }
  return _registryDefaults || null;
}
function _defaultModelFor(provider, literal) {
  const rd = _regDefaults();
  try {
    // Behaviour preserving: a literal still present in the registry is kept;
    // only a registry-removed (dead) id is healed → same-family successor.
    return (rd && rd.resolveLegacyDefault(provider, literal)) || literal;
  } catch (_err) {
    logger.warn(
      "[SDK:Providers] registry default lookup failed for " +
        provider +
        " — keeping literal " +
        literal +
        ": " +
        (_err && _err.message ? _err.message : String(_err)),
    );
    return literal;
  }
}

// Resilient fetch utilities (_withTimeoutSignal/_resilientFetch/_resilient) — extracted verbatim to ./resilient-fetch.js [AME C454]

// ── Provider instance cache ──────────────────────────────────────────────────
let _anthropic = null;
let _openai = null;
let _google = null;
let _ollamaFactory = null; // REMOVED: kept as null stub for backwards compat — never initialized
const _compatCache = {}; // keyed by `${provider}:${key.slice(-8)}`

// ── Z.AI Thinking Mode ──────────────────────────────────────────────────────
// z.ai GLM models support native thinking via top-level body parameter:
//   "thinking": { "type": "enabled" }
// This flag is set by agent.js when thinkDepth > 0 for z.ai providers.
// The custom fetch wrapper below injects it into the request body.
let _zaiThinkingDepth = 0;
let _compatThinkingDepth = 0; // Universal thinking depth for compat providers
let _compatThinkingProvider = null; // Which compat provider is active

/**
 * Set thinking depth for OpenAI-compatible providers.
 * Called by agent.js _buildProviderOptions when thinkDepth > 0.
 */
function setCompatThinkingDepth(provider, depth) {
  _compatThinkingDepth = depth || 0;
  _compatThinkingProvider = provider || null;
  // Also set z.ai flag for backward compat
  if (provider === "zai" || provider === "zai-coding") {
    _zaiThinkingDepth = depth || 0;
  }
  logger.debug(`[SDK:Providers] Compat thinking depth set to ${depth} for ${provider}`);
}

/**
 * Set z.ai thinking depth (0 = off, 1+ = enabled).
 * Called by SDKAgent._buildProviderOptions() when user activates Think/Deep/Ultra.
 */
function setZaiThinkingDepth(depth) {
  _zaiThinkingDepth = depth || 0;
  logger.debug(`[SDK:Providers] Z.AI thinking depth set to ${_zaiThinkingDepth}`);
}

/**
 * Universal thinking fetch wrapper for OpenAI-compatible providers.
 * Injects the correct thinking/reasoning parameter based on provider type.
 * Supports: DeepSeek, Mistral, Groq, MiniMax, Qwen, xAI, Z.AI
 */
// ── Thinking-parameter shapers ──────────────────────────────────────────────
// One shaper per provider dialect. Each mutates body in place; unknown
// dialects fall through with no mutation (same as the old switch default).
const _COMPAT_THINKING_SHAPERS = {
  zai_thinking(body) {
    body.thinking = { type: "enabled" };
  },

  deepseek_thinking(body, depth) {
    // DeepSeek: thinking.type enabled + graduated reasoning_effort
    body.thinking = { type: "enabled" };
    // GRADUATED effort (applies to ALL models, not just DeepSeek):
    //   Think (1) → low     — light reasoning, fast
    //   Deep  (2) → medium  — balanced
    //   Ultra (3) → max     — full reasoning (only at Ultra)
    body.reasoning_effort = depth >= 2 ? "max" : depth === 1 ? "low" : "";
  },

  reasoning_effort(body, depth) {
    // Standard OpenAI-style reasoning_effort (Mistral, xAI, Groq)
    // Mistral: "none" or "high"
    // xAI: "low", "medium", "high"
    // Groq: "low", "medium", "high" for GPT-OSS / "none","default" for Qwen
    // GRADUATED: Think→low, Deep→medium, Ultra→high
    body.reasoning_effort = depth >= 2 ? "high" : depth === 1 ? "low" : "";
  },

  minimax_reasoning(body, depth) {
    // MiniMax: reasoning.effort (nested object) — GRADUATED
    body.reasoning = { effort: depth >= 2 ? "high" : depth === 1 ? "low" : "" };
  },

  qwen_thinking(body) {
    // Qwen/DashScope: enable_thinking + thinking_budget
    body.enable_thinking = true;
  },
};

// [2026-12-24] DeepSeek thinking + tools needs reasoning_content replay the SDK lane
// does not have — see the call site. Pure predicate, exported for tests.
function shouldSkipCompatThinking(providerType, body) {
  return providerType === "deepseek_thinking" && Array.isArray(body && body.tools) && body.tools.length > 0;
}

function _createCompatThinkingFetch(providerType) {
  return async (url, init) => {
    try {
      if (_compatThinkingDepth > 0 && init && init.body && typeof init.body === "string") {
        const body = JSON.parse(init.body);
        const depth = _compatThinkingDepth;
        // Single owner for the dialect dispatch (replaces the 5-case switch;
        // the redundant in-case providerType re-check is subsumed by the table).
        const shape = _COMPAT_THINKING_SHAPERS[providerType];
        // [2026-12-24 ROOT FIX, Brian mid-task stop] DeepSeek V4 thinking mode + tools
        // REQUIRES every prior assistant message's reasoning_content passed back; the
        // AI SDK lane never receives/echoes it (the OpenAI-compatible provider does not
        // parse `reasoning_content`), so the 2nd tool step 400s: "The `reasoning_content`
        // in the thinking mode must be passed back to the API" → INTERNAL → INCOMPLETE.
        // Until replay is implemented on this lane, do not enable thinking on a request
        // that carries tools.
        if (shouldSkipCompatThinking(providerType, body)) {
          logger.warn(
            "[SDK:Providers] DeepSeek thinking skipped for this request: tools present (reasoning_content replay unsupported on the SDK lane)",
          );
        } else if (shape) {
          shape(body, depth);
        }
        init.body = JSON.stringify(body);
        logger.debug(`[SDK:Providers] Thinking injected (${providerType}) depth=${depth}`);
      }
    } catch (e) {
      console.warn(`[SDK:Providers] Thinking injection failed for ${providerType} (non-fatal):`, e.message);
    }
    return fetch(url, _withTimeoutSignal(init));
  };
}

/**
 * Clear all cached provider instances.
 * Call this whenever the user saves new API keys so the new keys take effect
 * immediately without requiring an app restart.
 */
function clearProviderCache() {
  _anthropic = null;
  _openai = null;
  _google = null;
  _ollamaFactory = null;
  Object.keys(_compatCache).forEach((k) => delete _compatCache[k]);
  logger.debug("[SDK:Providers] Provider cache cleared — new config will take effect immediately");
}

// REMOVED: _getOllama() — Ollama no longer used. Stub returns null.
function _getOllama() {
  return null;
}

// ── Registry-driven API model normalization ─────────────────────────────────
// ai-model-registry.json is the ONLY TRUTH. Every model may declare `apiName` —
// the exact id its provider's API accepts when that differs from our UI id.
// Conversely, a retired name/legacy alias is handled by DEEPSEEK_API_ALIASES
// below. This function makes ALL providers follow the registry instead of each
// provider needing its own hardcoded map (the old bug: only DeepSeek had one,
// so any other provider whose UI id ≠ API id would fail exactly like DeepSeek).
let _registryLoader = null;
// [LaneB 2026-11-10 §5 — renamed to b21 original 2026-11-11] registry loader
// failure silently degrades every model id normalization to the legacy alias
// map — count + warn-once. (366dff16e used _registryLoadWarned; b21 pin + lane
// tests pin the original name.)
let _registryLoadFailures = 0;
let _warnedRegistryLoaderFailure = false;
// [LaneB b21 2026-11-09 — RESTORED 2026-11-11] registry lookup throw used to
// fall through in silence. Count + warn-once; legacy-map fallback unchanged.
// (Dropped by #1589 merge; loader-half survived via 366dff16e, lookup-half +
// __laneBRegistryStats seam did not.)
let _registryLookupFailures = 0;
let _warnedRegistryLookupFailure = false;
function _getRegistryLoader() {
  if (_registryLoader === null) {
    try {
      _registryLoader = require("../../ai/registry-loader");
    } catch (err) {
      _registryLoadFailures += 1;
      if (!_warnedRegistryLoaderFailure) {
        _warnedRegistryLoaderFailure = true;
        console.warn(
          `[SDK:Providers] ai-model-registry loader unavailable — normalizeApiModel falls back to legacy aliases only (${err && err.message ? err.message : err}); apiName overrides inactive.`,
        );
      }
      _registryLoader = false;
    }
  }
  return _registryLoader || null;
}

/**
 * Resolve the exact model id a provider API expects.
 * Registry `apiName` wins; the legacy DeepSeek alias map is a safe fallback.
 *
 * @param {string} provider - e.g. "deepseek", "stepfun", "zai-coding"
 * @param {string} model - our UI/display model id
 * @returns {string} the id to send to the API
 */
function normalizeApiModel(provider, model) {
  if (!model) return model;
  const rl = _getRegistryLoader();
  if (rl) {
    try {
      let entry = null;
      if (provider && typeof rl.getModel === "function") {
        entry = rl.getModel(provider, model);
      }
      if ((!entry || !entry.apiName) && typeof rl.findModel === "function") {
        const found = rl.findModel(model);
        if (found && found.apiName) entry = found;
      }
      if (entry && typeof entry.apiName === "string" && entry.apiName) {
        if (entry.apiName !== model) {
          logger.debug(`[SDK:Providers] Registry apiName: ${model} → ${entry.apiName}`);
        }
        return entry.apiName;
      }
    } catch (_) {
      // [LaneB b21 2026-11-09 — RESTORED 2026-11-11] registry lookup throw used
      // to fall through in silence. Count + warn-once; fallback unchanged.
      _registryLookupFailures += 1;
      if (!_warnedRegistryLookupFailure) {
        _warnedRegistryLookupFailure = true;
        logger.warn(
          `[SDK:Providers] registry lookup threw for ${provider}/${model} - falling back to legacy alias map [LaneB b21]`,
        );
      }
      /* fall through to legacy map */
    }
  }
  // Legacy fallback (pre-registry names)
  if (provider === "deepseek" || provider === "deepseek-cn") {
    const alias = DEEPSEEK_API_ALIASES[model];
    if (alias) return alias;
  }
  return model;
}

function labelFor(provider, model) {
  return MODEL_LABELS[model] || (model ? `${model}` : provider);
}

// ── Smart Route: Per-provider model tier matrix ──────────────────────────────
// Used when a saved API key has smartRoute: true.
// Three profiles × three complexity levels per provider.
/**
 * Classify the complexity of a user task to drive smart model routing.
 * Returns 'simple' | 'medium' | 'complex'.
 *
 * Simple  → casual chat, quick Q&A, short lookup      → value/cheap model
 * Medium  → writing, research, moderate tasks          → mid model
 * Complex → multi-file code, architecture, pipelines   → performance model
 */
function classifyTaskComplexity(text = "") {
  if (!text || typeof text !== "string") return "medium";
  const t = text.toLowerCase().trim();
  const wordCount = t.split(/\s+/).filter(Boolean).length;

  // ── Complex signals ──────────────────────────────────────────────────────
  const complexRx =
    /\b(build|implement|refactor|architect(ure)?|pipeline|redesign|overhaul|migrate|integrate|end.to.end|full[\s-]?(stack|system|pipeline|overhaul)|create[\s\w]+from[\s]scratch|multi[\s-]?file|cross[\s-]?file|new[\s]+(feature|module|system|component|service)|audit|codebase|plan[\s]+and[\s]+(execute|implement)|phase[\s]+[23456]|wave[\s]+[bcdefg]|complete[\s]+(system|rewrite|rebuild)|from[\s]+scratch|across[\s]+(all|multiple|the)[\s]+(file|module|component|service))\b/;

  // ── Simple signals ───────────────────────────────────────────────────────
  // Only triggers if message is also short (<= 30 words)
  const simpleRx =
    /^(what|who|when|where|how\s+(much|many|long|far)|is\s+(it|this|that|there)|are\s+there|can\s+you\s+(tell|explain|show)|define|translate|convert|hi\b|hello\b|hey\b|thanks|thank\s+you|ok\b|sure\b|yes\b|no\b|got\s+it|sounds\s+good|done\b|perfect\b)/;

  if (complexRx.test(t) || wordCount > 80) return "complex";
  if (wordCount <= 30 && simpleRx.test(t)) return "simple";
  return "medium";
}

/**
 * Apply smart route: given a key with smartRoute=true, pick the model for this task.
 * Returns the resolved model string, or falls back to entry.model if tier not found.
 */
function _applySmartRoute(entry, taskComplexity) {
  const tiers = SMART_ROUTE_TIERS[entry.provider];
  if (!tiers) return entry.model || null; // provider not in matrix — fall through to default
  const profile = entry.routeProfile || "balanced";
  const profileTiers = tiers[profile] || tiers.balanced;
  return profileTiers[taskComplexity] || profileTiers.medium;
}

/**
 * Build an AI SDK model instance from YOY config.
 *
 * Priority order (PR #84–85):
 *   1. routing.task1=local  → user explicitly chose Local AI (Advanced setting)
 *   2. config.apiKeys[]     → user's own API keys, first valid wins
 *   3. Error — no provider available, clear user-facing message + setup card
 *                             (NOT auto-installed — opt-in Advanced feature only)
 *   (REMOVED 2026-11-01: free-trial relay tier — trial.yoyai.io discontinued)
 *
 * @param {object} config    — YOY config (apiKeys already sorted by SmartRouter)
 * @param {string} [taskText] — Optional task text for smart routing complexity classification
 * @returns {{ model, provider, modelName, label, isSmartRouted?, routeComplexity? }}
 */
/**
 * selectModel — pick the best available provider from config.apiKeys.
 *
 * @param {Object} config     — YOY runtime config (contains apiKeys, routing, etc.)
 * @param {string} taskText   — user message text (used for Smart Route classification)
 * @param {Object} [opts]
 * @param {Set}    [opts.skipEntries] — Set of key-entry OBJECTS already tried (for cascade retry).
 *                                      Matching entries are skipped so the caller gets the next key.
 * @returns {{ model, provider, modelName, label, selectedEntry, ...rest }}
 *   selectedEntry is the raw apiKeys item that was chosen — pass back into skipEntries on failure.
 */
// China region ordering (2026-10-11): when global.__YOY_REGION__ === 'china',
// promote providers reachable behind the GFW (zai/deepseek/minimax/qwen/baidu/
// moonshot/local endpoints). GPT/Claude/Google endpoints are blocked — they stay
// in the chain but no longer sit first, so China users hit a working key first.
function _chinaSortKeys(keys) {
  try {
    if (global.__YOY_REGION__ !== "china" || !Array.isArray(keys) || keys.length < 2) return keys;
    const CHINA_OK = new Set([
      "zai",
      "zai-coding",
      "deepseek",
      "minimax",
      "qwen",
      "baidu",
      "moonshot",
      "lmstudio",
      "jan",
      "llamacpp",
      "ollama",
      "custom",
    ]);
    const score = (k) => (k && CHINA_OK.has(String(k.provider).toLowerCase()) ? 1 : 0);
    return keys.slice().sort((a, b) => score(b) - score(a));
  } catch {
    return keys;
  }
}

// ── selectModel step helpers (row 5.5 cc99) ────────────────────────────────
// selectModel was a 298-line body at cognitive complexity 99. Each decision below
// has ONE owner; selectModel is a flat pipeline of them. Behaviour is unchanged —
// every guard, log line, in-place mutation and ordering step moved only.

/** Sticky-eligible = auto-selectable chat entry that is not already skipped. */
function _isStickyEligible(entry, skipEntries) {
  return (
    !!entry?.provider &&
    !skipEntries?.has(entry) &&
    !(entry.manualOnly === true) && // manualOnly keys are never auto-selected, sticky or not
    (entry.key || COMPAT_PROVIDERS[pkd.canonicalizeProviderId(entry.provider)]?.local) &&
    !(Array.isArray(entry.useFor) && entry.useFor.length > 0 && !entry.useFor.includes("chat")) &&
    !(entry.model && /image|dall|gpt-image/i.test(entry.model))
  );
}

/** Sticky match order: exact signature → provider+model → provider. -1 = no match. */
function _findStickyIndex(apiKeys, sticky, skipEntries) {
  const sig = (e) => `${e.provider}|${e.key || "local"}|${e.model || ""}`;
  const want = `${sticky.provider}|${sticky.key || "local"}|${sticky.model || ""}`;
  const eligible = (e) => _isStickyEligible(e, skipEntries);

  let idx = apiKeys.findIndex((e) => eligible(e) && sig(e) === want);
  if (idx < 0 && sticky.model) {
    idx = apiKeys.findIndex((e) => eligible(e) && e.provider === sticky.provider && e.model === sticky.model);
  }
  if (idx < 0) idx = apiKeys.findIndex((e) => eligible(e) && e.provider === sticky.provider);
  return idx;
}

/**
 * Ordering pipeline — ORDER IS LOAD-BEARING: custom endpoint → China region →
 * task1 preference → sticky affinity → parked-provider filter.
 */
function _orderApiKeys(rawKeys, config, sticky, skipEntries) {
  // [PR #272 re-applied] Advanced-tab Custom Endpoint was saved but never read. Inject
  // provider='custom' at the FRONT, or the tail for role:"fallback" (Boss 2026-09-18:
  // cloud keys answer first, local serves only when every cloud entry fails).
  // [2026-11-29 win#976 port] Accept an OBJECT map as well as an array. Measured
  // live on Windows: "[SDK:Agent] No provider available: apiKeys is not iterable"
  // was thrown into the user's chat by internal callers (DraftEngine / proactive
  // routines) that pass a config whose apiKeys is a {provider: entry} map, and
  // every one of those callers surfaces as "Error: ⚠️ No AI provider available"
  // inside a normal-looking bubble. Normalising here means a malformed caller
  // loses one turn instead of every turn.
  let apiKeys = Array.isArray(rawKeys)
    ? rawKeys
    : rawKeys && typeof rawKeys === "object"
      ? Object.entries(rawKeys).map(([k, v]) =>
          v && typeof v === "object" ? { provider: k, ...v } : { provider: k, key: v },
        )
      : [];
  const _adv = config.advanced?.localAI?.customEndpoint;
  if (_adv?.enabled && _adv?.url) {
    const _advKey = {
      provider: "custom",
      key: _adv.key || "local",
      baseURL: _adv.url.replace(/\/+$/, ""), // baseURL (not endpoint) → COMPAT_PROVIDERS block uses it
      model: _adv.model || "local-model",
    };
    if (!apiKeys.some((k) => k.provider === "custom" && k.baseURL === _advKey.baseURL)) {
      apiKeys = config.advanced?.localAI?.role === "fallback" ? [...apiKeys, _advKey] : [_advKey, ...apiKeys];
    }
  }

  // CHINA REGION ORDERING (2026-10-11): GFW-reachable providers first.
  apiKeys = _chinaSortKeys(apiKeys);

  // [FIX 2026-11-19 Alex, PR #1b/C1] localAI.role must govern EVERY local
  // entry, not just the injected custom endpoint. The ollama bridge entry
  // (Advanced tab "Local AI") is a plain apiKeys element whose position
  // depends on the order keys were added in: with role:"fallback" it could
  // sit at index 0 and win every turn — the exact opposite of the UI promise
  // "cloud first, local backup" — and the task1 sort below actively promotes
  // it. Deterministic fix AFTER regional ordering so the explicit user role
  // beats the China heuristic: local providers move to the FRONT for
  // role:"primary", to the TAIL for role:"fallback". Custom endpoint already
  // honors the role at injection above; unknown/absent role reorders nothing.
  const _localRole = config.advanced?.localAI?.role;
  if (_localRole === "primary" || _localRole === "fallback") {
    const _LOCAL_IDS = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);
    const _isLocal = (k) => _LOCAL_IDS.has(k?.provider) || k?.local === true;
    if (apiKeys.some(_isLocal)) {
      apiKeys =
        _localRole === "primary"
          ? [...apiKeys.filter(_isLocal), ...apiKeys.filter((k) => !_isLocal(k))]
          : [...apiKeys.filter((k) => !_isLocal(k)), ...apiKeys.filter(_isLocal)];
    }
  }

  // [DOUBLE-SORT GUARD] relay.js SmartRouter pre-sorts apiKeys (preferred provider at
  // index 0); re-sorting an already-sorted array makes task1="anthropic:3" promote a
  // DIFFERENT key — so skip the index sort when the hint already sits at position 0.
  const task1 = config.routing?.task1;
  if (task1 && task1 !== "auto" && task1 !== "local") {
    const [providerHint, idxStr] = task1.split(":");
    const idx = Number.parseInt(idxStr, 10);
    if (!(providerHint && apiKeys[0]?.provider === providerHint) && Number.isFinite(idx) && apiKeys[idx]) {
      apiKeys = [apiKeys[idx], ...apiKeys.filter((_, i) => i !== idx)];
    }
  }

  // ── [P2-11 2026-10-24] Provider affinity (sticky) — CAPPED BY PREFERENCE ──
  // An entry that already carried >50K input tokens has a warm prefix cache on that
  // provider ACCOUNT+model; re-selecting another entry mid-conversation makes BOTH
  // caches go cold (measured: 3× ~300K-token misses in one afternoon, David-scale).
  //
  // BOSS DIRECTIVE 2026-12-07 (supersedes the unshift below): the user's key list IS the
  // contract — "永遠用第一條 key preference one… 如果有問題就跌落第二條… work 返就跳返去第一條".
  // Sticky therefore may NOT promote a lower-preference entry above a selectable higher one:
  // doing so kept the fleet on key #3 for hours after key #1's quota reset, which is exactly
  // the behaviour Boss called out. Cache warmth is a per-turn optimisation; preference is the
  // rule. The affinity record is still maintained (it names what actually served the thread),
  // it simply no longer reorders selection.
  if (sticky?.provider && apiKeys.length > 1) {
    const idx = _findStickyIndex(apiKeys, sticky, skipEntries);
    if (idx > 0) {
      logger.debug(
        `[SDK:Providers] 🧲 Affinity ${sticky.provider}${sticky.model ? "/" + sticky.model : ""} stays on record, but preference wins — not promoting over an available higher-preference key`,
      );
    }
  }

  // [C421] Parked-provider filter extracted to ./parked-provider-filter.js
  return require("./parked-provider-filter").filterParkedProviders(apiKeys);
}

/**
 * ── Smart Route: override the model by task complexity ────────────────────
 * Only for keys with smartRoute:true and a tier table — manual keys untouched.
 * routeComplexity is reported even when no override comes back (legacy contract).
 *
 * [W-PREFIX-GUARD 2026-10-24] Grace incident: bulk-written configs stored the
 * provider-QUALIFIED name ("zai-coding/glm-5.3-flash"); the API needs the bare id,
 * so z.ai answered "Unknown Model" and every turn cascade-failed. Strip, warn, and
 * self-heal in place so the rest of the chain sees the fixed id.
 */
function _resolveRoutedModel(entry, provider, taskText) {
  let model = entry.model || "";
  if (model.startsWith(provider + "/")) {
    const fixed = model.slice(provider.length + 1);
    logger.warn(
      `[SDK:Providers] ⚠️ Stray provider prefix stripped from apiKeys[].model: ${entry.model} → ${fixed} (fix this config entry)`,
    );
    model = fixed;
    entry.model = fixed;
  }
  if (!entry.smartRoute || !SMART_ROUTE_TIERS[provider]) return { model, isSmartRouted: false, routeComplexity: null };

  const routeComplexity = classifyTaskComplexity(taskText);
  const routed = _applySmartRoute(entry, routeComplexity);
  if (!routed) return { model, isSmartRouted: false, routeComplexity };

  logger.debug(`[SDK:Providers] ⚡ Smart Route [${entry.routeProfile || "balanced"}/${routeComplexity}] → ${routed}`);
  return { model: routed, isSmartRouted: true, routeComplexity };
}

/**
 * ── Registry-driven model normalization ───────────────────────────────────
 * ai-model-registry.json `apiName` is authoritative for every provider; legacy
 * DeepSeek names fall back to DEEPSEEK_API_ALIASES.
 */
function _normalizeEntryModel(provider, model) {
  if (!model) return model;

  const before = model;
  const normalized = normalizeApiModel(provider, model);
  if (before !== normalized) logger.debug(`[SDK:Providers] Normalized ${provider}/${before} → ${normalized}`);
  return normalized;
}

/** One result shape for every provider branch — the single place selectedEntry is stamped. */
function _assembleSelectedModel(built, ctx) {
  const label = labelFor(ctx.provider, built.modelName);
  const routed = ctx.isSmartRouted ? ` ⚡${ctx.routeComplexity}` : "";
  logger.debug(`[SDK:Providers] Selected: ${label} ${built.detail}${routed}`);
  return {
    model: built.model,
    provider: ctx.provider,
    modelName: built.modelName,
    label,
    isSmartRouted: ctx.isSmartRouted,
    routeComplexity: ctx.routeComplexity,
    selectedEntry: ctx.entry, // cascade-failover: caller passes it back into skipEntries
  };
}

// ── Anthropic — prompt-caching-2024-07-31 enables cache_control on system/messages
function _buildAnthropicModel(key, model) {
  _anthropic = createAnthropic({
    apiKey: key,
    headers: { "anthropic-beta": "prompt-caching-2024-07-31" },
    fetch: _resilient(),
  });
  // [2026-12-24] registry default first (literal is the offline last resort)
  const modelName = model || _defaultModelFor("anthropic", "claude-sonnet-4-6");
  return { model: _anthropic(modelName), modelName, detail: "(anthropic)" };
}

// ── OpenAI — strict mode handles max_completion_tokens for GPT-5+
// Charles Aug 30: GPT-5.6 rejects function tools on /v1/chat/completions ("Function
// tools with reasoning_effort are not supported ... use /v1/responses") — every
// gpt-5.6-luna/terra/sol call 400'd → agent silent. Brian Sep 13: GPT-6 (astra) has
// the SAME constraint, so gpt-6* also routes via /v1/responses.
function _buildOpenAiModel(key, model) {
  // [D 2026-12-12] This factory passed no fetch, so OpenAI requests skipped
  // resilient-fetch and the stall timers heard nothing until the first chunk.
  _openai = createOpenAI({ apiKey: key, fetch: _resilient() });
  // [2026-12-24] registry default first (literal is the offline last resort)
  const modelName = model || _defaultModelFor("openai", "gpt-5.6-terra");
  const needsResponses = /^(gpt-5\.[6-9]|gpt-[6-9])/.test(modelName);
  return {
    model: needsResponses ? _openai.responses(modelName) : _openai.chat(modelName),
    modelName,
    detail: "(openai)",
  };
}

function _buildGoogleModel(key, model) {
  _google = createGoogleGenerativeAI({ apiKey: key, fetch: _resilient() });
  const modelName = model || "gemini-3.5-flash";
  return { model: _google(modelName), modelName, detail: "(google)" };
}

// ── OpenAI-compatible: Groq, DeepSeek, Mistral, xAI, MiniMax, Cerebras,
//    Perplexity, LM Studio, Jan, llama.cpp, custom ────────────────────────
function _buildCompatModel(provider, key, model, entry) {
  const cfg = COMPAT_PROVIDERS[provider];
  const modelName = model || cfg.defaultModel;
  // entry.baseURL (user-specified local port) takes precedence over the static default
  const baseURL = entry.baseURL || cfg.baseURL;
  const cacheKey = `${provider}:${baseURL}:${key.slice(-8)}`;

  if (!_compatCache[cacheKey]) {
    // Wire thinking fetch wrapper for providers that support reasoning
    const thinking = cfg.thinking || null;
    _compatCache[cacheKey] = createOpenAI({
      apiKey: key,
      baseURL,
      compatibility: cfg.compatibility || "compatible",
      ...(cfg.extraHeaders ? { headers: cfg.extraHeaders } : {}),
      fetch: _resilient(thinking ? _createCompatThinkingFetch(thinking) : undefined),
    });
  }

  // .chat() forces /v1/chat/completions — compat providers implement only that endpoint
  return {
    model: _compatCache[cacheKey].chat(modelName),
    modelName,
    detail: `(${provider} → ${baseURL})${cfg.local ? " [local]" : ""}`,
  };
}

/** Provider factory dispatch. null = no branch matched → entry is skipped. */
function _buildProviderModel(provider, key, entry, model) {
  if (provider === "anthropic") return _buildAnthropicModel(key, model);
  if (provider === "openai") return _buildOpenAiModel(key, model);
  if (provider === "google") return _buildGoogleModel(key, model);
  if (COMPAT_PROVIDERS[provider]) return _buildCompatModel(provider, key, model, entry);
  return null;
}

/** One apiKeys entry → selection result, or null when it must be skipped. */
function _selectFromEntry(entry, { taskText, skipEntries }) {
  if (!entry?.provider) return null;
  if (skipEntries?.has(entry)) return null; // cascade-failover: key already tried this turn
  const provider = pkd.canonicalizeProviderEntry(entry); // canonicalise first (MS-CERT 10.1.2.10)
  if (!provider) return null;
  // Local providers (lmstudio, jan, llamacpp) don't need a real API key
  if (!entry.key && !COMPAT_PROVIDERS[provider]?.local) return null;
  // Skip keys restricted to non-chat purposes
  if (Array.isArray(entry.useFor) && entry.useFor.length > 0 && !entry.useFor.includes("chat")) return null;
  // [2026-11-04] manualOnly — a key the USER keeps for emergencies but never wants
  // auto-selected. Fleet case (Grace 12:42): every GLM/DeepSeek key failed, the cascade
  // walked to the LAST entry, an OpenAI gpt-5.6-luna key nobody was meant to use, and
  // silently burned 29,652 prompt tokens. Boss: "嗰條key我擺得係最後㗎喇". Refused
  // outright — when all auto keys are dead the turn fails HONESTLY.
  if (entry.manualOnly === true) return null;

  const key = entry.key || "local"; // local providers use dummy key
  const routed = _resolveRoutedModel(entry, provider, taskText);
  if (routed.model && /image|dall|gpt-image/i.test(routed.model)) return null; // skip image-gen names
  const model = _normalizeEntryModel(provider, routed.model);

  try {
    const built = _buildProviderModel(provider, key, entry, model);
    if (!built) return null;
    return _assembleSelectedModel(built, {
      provider,
      entry,
      isSmartRouted: routed.isSmartRouted,
      routeComplexity: routed.routeComplexity,
    });
  } catch (e) {
    console.warn(`[SDK:Providers] Failed to init ${provider}/${model}:`, e.message);
    return null;
  }
}

/** Terminal failure. [FIX 2026-10-27] locked-key text lives in locked-keys-error.js (red line). */
function _noProviderError(config) {
  const locked = lockedKeysError(config.apiKeys);
  if (locked) return new Error(locked);

  console.warn("[SDK:Providers] No API key or trial token configured");
  // prefix is load-bearing downstream; only the reason is added
  return (
    pkd.unusableKeysError(config.apiKeys) ||
    new Error("No AI provider configured. Add an API key in Settings → API Keys to get started.")
  );
}

function selectModel(config = {}, taskText = "", { skipEntries = null, sticky = null } = {}) {
  // [2026-09-18] task1:"local" is deprecated: warn + fall through so cloud keys still
  // answer (a stale value once killed every turn with "Ollama has been removed").
  if (config.routing?.task1 === "local") {
    console.warn(
      "[SDK:Providers] task1=local is deprecated — local providers (lmstudio/jan/llamacpp/ollama/custom) are honoured via their apiKeys entries instead",
    );
  }

  // 1. Ordering — order is load-bearing (see _orderApiKeys)
  const apiKeys = _orderApiKeys(config.apiKeys, config, sticky, skipEntries);

  // 2. First selectable entry wins — guards/model/instantiation live in _selectFromEntry
  for (const entry of apiKeys) {
    const selected = _selectFromEntry(entry, { taskText, skipEntries });
    if (selected) return selected;
  }

  // ── REMOVED: YOY Free Trial relay fallback (trial.yoyai.io) — discontinued per
  // Boss directive 2026-11-01. Keyless installs fall through to the error below.

  // 3. No provider available — clear error message
  throw _noProviderError(config);
}

// ── REMOVED: _buildOllamaFallback — Ollama removed per Boss mandate (May 2026) ──
// Local AI users should configure LM Studio, Jan, llama.cpp, or custom endpoint instead.

function localModel(modelName = "qwen2.5:3b") {
  throw new Error("Ollama has been removed. Use LM Studio, Jan, or llama.cpp for local AI.");
}

/**
 * selectCheapModel — intentionally delegates to selectModel.
 *
 * BOSS DIRECTIVE (Apr 3 2026, PERMANENT):
 *   ALL YOY core operations (agentic loop, planning, filing, any specialist agent)
 *   must ONLY use the user's configured model — the primary key or next working
 *   fallback as ordered in the API key tab. No hidden cheap-model routing.
 *   User sets their keys; YOY respects that choice everywhere, without exception.
 *
 * This function is kept (not deleted) to avoid breaking existing callers,
 * but it now returns exactly the same model as selectModel().
 */
function selectCheapModel(config = {}) {
  return selectModel(config);
}

// ── createProviderInstance — universal provider factory ─────────────────────
// Restored May 2026. Was deleted during Ollama removal; two call sites
// (scheduler in tool-executor.js, economy rebuild in selectInternalModel)
// still referenced it → scheduled tasks silently degraded to relay fallback
// and economy-model routing never fired. Same class of bug as Weixin QR.
//
// Returns a callable model-instance factory: (modelName) => LanguageModel,
// consistent with how selectModel builds instances internally.
function createProviderInstance(provider, apiKey, opts = {}) {
  if (!provider) throw new Error("createProviderInstance: provider is required");
  // [D follow-up 2026-12-12] A caller that must send exactly ONE request (the background
  // parked-key probe) opts in here. It still goes through the bookkeeping that tells the
  // run's stall timers a request is open; it just never retries.
  const _fetchFor = (impl) => (opts.singleShot ? _single(impl) : _resilient(impl));

  if (provider === "anthropic") {
    const a = createAnthropic({
      apiKey,
      headers: { "anthropic-beta": "prompt-caching-2024-07-31" },
      fetch: _fetchFor(),
    });
    return (modelName) => a(modelName || _defaultModelFor("anthropic", "claude-sonnet-4-6"));
  }
  if (provider === "openai") {
    // [D 2026-12-12] Same as _buildOpenAiModel: route through resilient-fetch so the run's
    // stall timers hear that a request is open (see provider-request-lifecycle.js).
    const o = createOpenAI({ apiKey, fetch: _fetchFor() });
    // GPT-5.6 family requires the Responses API when function tools are used — see selectModel note.
    return (modelName) => {
      const m = modelName || _defaultModelFor("openai", "gpt-5.6-terra");
      return /^(gpt-5\.[6-9]|gpt-[6-9])/.test(m) ? o.responses(m) : o.chat(m);
    };
  }
  if (provider === "google") {
    const { createGoogleGenerativeAI } = require("@ai-sdk/google");
    const g = createGoogleGenerativeAI({ apiKey, fetch: _fetchFor() });
    return (modelName) => g(modelName || "gemini-3-flash");
  }
  if (COMPAT_PROVIDERS[provider]) {
    const cfg = COMPAT_PROVIDERS[provider];
    const baseURL = opts.baseURL || cfg.baseURL;
    const _thinkingType = cfg.thinking || null;
    const f = createOpenAI({
      apiKey,
      baseURL,
      compatibility: cfg.compatibility || "compatible",
      ...(cfg.extraHeaders ? { headers: cfg.extraHeaders } : {}),
      // [D 2026-12-12] Route EVERY compat call through resilient-fetch like the other
      // factories: a non-thinking compat provider used the bare global fetch, so the
      // run's stall timers never heard that a request was open.
      fetch: _fetchFor(_thinkingType ? _createCompatThinkingFetch(_thinkingType) : undefined),
    });
    return (modelName) => f.chat(modelName || cfg.defaultModel);
  }
  throw new Error(`createProviderInstance: unknown provider "${provider}"`);
}

// [AME C641] selectInternalModel family (76L) extracted verbatim -> ./providers-internal.js
// [AME C641] generateTextWithFallback (79L) extracted verbatim -> ./providers-text-fallback.js
const providersInternal = require("./providers-internal");
providersInternal._wire({ selectModel, createProviderInstance });
const providersTextFallback = require("./providers-text-fallback");
providersTextFallback._wire({ selectModel });

module.exports = {
  // [2026-11-19 Alex, PR #1b] test seam for _orderApiKeys (read-only use in
  // unit tests; follows the __laneB seam precedent).
  __orderApiKeysForTest: (keys, config, sticky, skip) => _orderApiKeys(keys, config, sticky, skip),
  selectModel,
  createProviderInstance,
  selectInternalModel: providersInternal.selectInternalModel,
  localModel,
  clearProviderCache,
  generateTextWithFallback: providersTextFallback.generateTextWithFallback,
  setZaiThinkingDepth,
  setCompatThinkingDepth,
  normalizeApiModel,
  __laneBRegistryLoadFailures: () => _registryLoadFailures,
  // [LaneB b21 — RESTORED 2026-11-11] test seam — read-only counters.
  __laneBRegistryStats: () => ({
    registryLoaderFailures: _registryLoadFailures,
    registryLookupFailures: _registryLookupFailures,
  }),
};
