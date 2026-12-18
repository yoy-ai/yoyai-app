// ── Registry-driven capability gates ────────────────────────────────────────
// ai-model-registry.json is the ONLY TRUTH. toolCalling / pdfIn are declared
// PER MODEL (163 / 53 models respectively), so a capability must never be
// decided by the provider name alone. The provider lists above are a transport
// constraint (which wire protocol we speak) and a fallback for models the
// registry does not know about — never the primary gate.
const _registryLoader = (() => {
  try {
    return require("./registry-loader");
  } catch (_) {
    return null;
  }
})();

/**
 * Tri-state capability lookup from the registry.
 * @returns {boolean|null} true/false when declared, null when unknown
 */
function _registryCapability(model, flag) {
  if (!_registryLoader || !model) return null;
  try {
    const entry = typeof _registryLoader.findModel === "function" ? _registryLoader.findModel(model) : null;
    if (!entry) return null;
    const caps = entry.capabilities || {};
    if (typeof caps[flag] === "boolean") return caps[flag];
  } catch (_) {
    _registryLookupFailures.capability += 1; _noteRegistryFailure("capability");
  }
  return null;
}

/**
 * ONLY TRUTH wire-ID resolution. The registry may declare `apiName` — the exact
 * model id the provider API expects when it differs from our UI id
 * (e.g. UI id "deepseek-v4.1-flash" -> API id "deepseek-flash").
 * @returns {string|null} apiName or null when the registry has no override
 */
function _registryApiName(model) {
  if (!_registryLoader || !model) return null;
  try {
    const entry = typeof _registryLoader.findModel === "function" ? _registryLoader.findModel(model) : null;
    if (!entry) return null;
    // Preferred: explicit apiName override from the registry.
    if (typeof entry.apiName === "string" && entry.apiName) return entry.apiName;
    // v1.2 fallback: registry canonical modelId is prefix-stripped (e.g.
    // "zai-coding/glm-5.3" resolves to entry.modelId "glm-5.3"). Sending the
    // user-facing prefixed ID to providers causes 1311 model_not_found.
    if (typeof entry.modelId === "string" && entry.modelId) {
      return String(model).includes("/") || String(model).includes(":") ? entry.modelId : null;
    }
  } catch (_) {
    _registryLookupFailures.apiName += 1; _noteRegistryFailure("apiName");
  }
  return null;
}

/**
 * Whether tools can be attached for this provider/model turn.
 * Transport must be tool-capable AND the registry must not veto the model.
 */
function modelSupportsTools(provider, model, hasTools) {
  if (!hasTools) return false;
  const transportOk =
    TOOL_PROVIDERS_OPENAI.includes(provider) ||
    TOOL_PROVIDERS_ANTHROPIC.includes(provider) ||
    TOOL_PROVIDERS_NATIVE.includes(provider);
  if (!transportOk) return false;
  // Registry veto: a tool-capable transport does not imply a tool-capable model.
  const reg = _registryCapability(model, "toolCalling");
  return reg === null ? true : reg;
}

/**
 * Whether raw PDFs may be injected as native file content parts.
 * That is an OpenAI wire format; the registry decides WHICH OpenAI models accept it.
 */
function modelSupportsNativePdf(provider, model) {
  if (provider !== "openai") return false;
  const reg = _registryCapability(model, "pdfIn");
  if (reg !== null) return reg;
  return /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5/i.test(model || "");
}

const TOOL_PROVIDERS_OPENAI = [
  "openai",
  "minimax",
  "x-ai",
  "groq",
  "mistral",
  "deepseek",
  "zai-coding",
  "zai",
  "zhipu",
  "qwen",
  "moonshot",
  "qwen-coding",
  "zai-cn",
  "qwen-cn",
  "minimax-cn",
  "moonshot-cn",
  "deepseek-cn",
  // [W5h m-579173a6] cerebras + together are OpenAI-compatible
  // chat/completions transports (official API references) — they belong in
  // the OpenAI tool loop, not on the keyless fallback path.
  "cerebras",
  "together",
  // [W5i m-579173a6] CN crowd — all four speak the OpenAI chat/completions
  // wire: volcengine Ark /api/v3 (OpenAI-compatible per Ark guide), qianfan
  // v2 (baidu v2 domain-migration notice), hunyuan /v1 (official OpenAI-compat
  // doc 111007), stepfun step_plan /v1 (OpenAI SDK per stepfun docs).
  "doubao",
  "ernie",
  "hunyuan",
  "stepfun-plan",
  // [W5l m-579173a6, restored W6 2026-10-23] amazon = Bedrock OpenAI-compat
  // transport (wire-probed agent-capable; see provider-tuning amazon entry).
  "amazon",
  // [W5k m-579173a6] Ollama /v1/chat/completions officially supports `tools`
  // (docs.ollama.com/api/openai-compatibility.md supported-features matrix).
  // It was on the keyless fallback path, so LOCAL models could never run a
  // tool loop. `tool_choice` is NOT supported on that surface — the engine
  // drops it via PROVIDER_TUNING.ollama.suppressToolChoice.
  "ollama",
  // [W6 m-579173a6] openrouter — 400+ routed models behind one OpenAI-compat
  // /api/v1 (official docs: OpenAI-compatible API reference). Pairs with the
  // ENDPOINTS entry; agent-capable aggregator transport.
  "openrouter",
];
const TOOL_PROVIDERS_ANTHROPIC = ["anthropic"];
// [2026-10-23 all-provider audit] Native-wire adapters (provider-native.js):
// google speaks generateContent, cohere speaks v2 /chat — neither is
// OpenAI-compatible, but both are tool-capable transports.
const TOOL_PROVIDERS_NATIVE = ["google", "cohere"];
// [W1110 A138] Failure trail for registry lookups. Both lookups above sit on the
// per-turn hot path (tool/pdf gate + wire-id resolution) and BOTH used to swallow
// the reason entirely: a throwing or corrupt registry silently degraded to
// "unknown", which means (a) tools get attached optimistically for a model that
// may reject them, and (b) `_registryApiName(model) || model` ships the
// user-facing prefixed id ("zai-coding/glm-5.3") straight to the provider ->
// 1311 model_not_found, with zero trace anywhere. Counters are cumulative per
// process and ONLY the first failure per class emits a warn: this module runs on
// every turn, so a persistent fault (corrupt JSON / EACCES) must never become one
// log line per turn. No field of the caught error is ever read - a hostile getter
// would re-throw inside the handler (A128).
const _registryLookupFailures = { capability: 0, apiName: 0 };
let _registryFailureWarned = false;

function _noteRegistryFailure(kind) {
  if (_registryLookupFailures[kind] === 1 && !_registryFailureWarned) {
    _registryFailureWarned = true;
    console.warn(
      "[Engine] registry lookup failed (" + kind + ") - capability gates and wire-id " +
        "resolution fell back to provider heuristics; ai-model-registry.json may be " +
        "corrupt or unreadable. See getRegistryLookupFailures()."
    );
  }
}

/**
 * Cumulative registry-lookup failure counts (snapshot). Non-zero means a lookup
 * threw and was recovered by fallback: the turn still works, but the registry is
 * NOT the source of truth for that decision.
 */
function getRegistryLookupFailures() {
  return {
    capability: _registryLookupFailures.capability,
    apiName: _registryLookupFailures.apiName,
    warned: _registryFailureWarned,
  };
}

module.exports = { _registryCapability, _registryApiName, modelSupportsTools, modelSupportsNativePdf, getRegistryLookupFailures, TOOL_PROVIDERS_OPENAI, TOOL_PROVIDERS_ANTHROPIC, TOOL_PROVIDERS_NATIVE };
