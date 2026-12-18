const { DEFAULT_CONTEXT_WINDOW } = require("../runtime/sdk/context-defaults");
// ─────────────────────────────────────────────────────────────────────────────
// YOY Unified AI Model Registry Loader
//
// THE single source of truth for ALL AI model data in YOY.
// Reads from ai-model-registry.json — the ONE registry.
//
// Consumers:
//   - relay.js (ACO context window, model resolution, routing)
//   - model-resolver.js (model name → provider/endpoint resolution)
//   - model-classifier.js (model type classification)
//   - SmartRouter (model selection, failover)
//   - UI (API key page, capability page, model selectors)
//
// NO OTHER model registry files should exist in the codebase.
// All hardcoded model data has been removed from relay.js and elsewhere.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require("fs");
const os = require("os");
const path = require("path");

let _cache = null;
let _cacheMtime = null;

// ── Workspace-First Registry Path ───────────────────────────────────────────
// The ONLY TRUTH registry lives in the USER'S WORKSPACE so it remains readable
// even after YOY source is encrypted at launch. Resolves canonically:
//   {dataDir}/workspace/ai-model-registry.json  (standard product — encryption-safe)
//   ~/YOY/workspace/ai-model-registry.json      (legacy HQ dev path)
// Bundled source registry is the fallback + seed source.
const BUNDLED_REGISTRY_PATH = path.join(__dirname, "ai-model-registry.json");
const WORKSPACE_REGISTRY_PATH = (() => {
  try {
    const { getDataDir } = require("../runtime/paths");
    return path.join(getDataDir(), "workspace", "ai-model-registry.json");
  } catch (_) {
    return path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json");
  }
})();

/**
 * Resolve the active registry path: workspace first, bundled fallback.
 * Seeds the workspace copy from bundled on first boot (never overwrites newer workspace copy).
 */
function resolveRegistryPath() {
  try {
    // 1. Workspace copy (unencrypted, user-updatable, weekly-synced) — preferred
    if (fs.existsSync(WORKSPACE_REGISTRY_PATH)) {
      return WORKSPACE_REGISTRY_PATH;
    }
  } catch (e) {
    // best-effort workspace probe — non-fatal, safe to ignore: bundled fallback is the correct behavior
    console.warn("[registry-loader] workspace registry probe failed, falling back to bundled:", e.message);
  }
  // 2. Fallback: bundled source copy
  return BUNDLED_REGISTRY_PATH;
}

/**
 * Seed workspace registry from bundled source if workspace copy is missing.
 * Called once on first boot. Safe — never overwrites an existing workspace copy.
 * @returns {string} The active registry path after seeding
 */
/** Numeric dotted-version compare: "5.9.10" < "5.9.18". Non-numeric parts count as 0. */
function compareVersions(a, b) {
  const pa = String(a || "0")
    .split(".")
    .map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "0")
    .split(".")
    .map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Refresh the workspace registry when the BUNDLED copy is newer.
 *
 * 2026-12-14 (weekly quality scan): seeding ran only when the workspace copy was MISSING, so any install that
 * once had one kept reading month-old model data forever. Measured: workspace copy from Dec 5 = 35 providers /
 * 3 zai-coding models; bundled = 38 / 5 — the newest models, prices and vision flags were invisible to every
 * loadRegistry() caller on that machine (and the lossless-alias test failed in a way that looked like a code
 * defect). A newer workspace copy (the weekly registry auto-updater writes one) is never overwritten; providers
 * the user added by hand are carried over; the old file is kept as a timestamped .bak.
 * @returns {boolean} true when the workspace copy was rewritten
 */
function refreshWorkspaceRegistry(workspacePath, bundledPath) {
  try {
    if (!workspacePath || !bundledPath) return false;
    if (!fs.existsSync(workspacePath) || !fs.existsSync(bundledPath)) return false;
    const bundled = JSON.parse(fs.readFileSync(bundledPath, "utf8"));
    const workspace = JSON.parse(fs.readFileSync(workspacePath, "utf8"));
    const bv = String((bundled && bundled._meta && bundled._meta.version) || "0");
    const wv = String((workspace && workspace._meta && workspace._meta.version) || "0");
    if (compareVersions(bv, wv) <= 0) return false; // bundled is not newer -> keep the user copy
    const out = JSON.parse(JSON.stringify(bundled));
    out.providers = out.providers || {};
    const userOnly = Object.keys((workspace && workspace.providers) || {}).filter((id) => !out.providers[id]);
    for (const id of userOnly) out.providers[id] = workspace.providers[id];
    fs.copyFileSync(workspacePath, workspacePath + ".bak-" + Date.now());
    fs.writeFileSync(workspacePath, JSON.stringify(out, null, 2));
    console.log(
      "[registry-loader] Refreshed workspace registry " +
        wv +
        " -> " +
        bv +
        (userOnly.length ? " (kept " + userOnly.length + " user provider(s))" : ""),
    );
    return true;
  } catch (e) {
    console.warn("[registry-loader] refreshWorkspaceRegistry warning:", e.message);
    return false;
  }
}

function seedWorkspaceRegistry() {
  try {
    if (!fs.existsSync(WORKSPACE_REGISTRY_PATH)) {
      if (fs.existsSync(BUNDLED_REGISTRY_PATH)) {
        fs.mkdirSync(path.dirname(WORKSPACE_REGISTRY_PATH), { recursive: true });
        fs.copyFileSync(BUNDLED_REGISTRY_PATH, WORKSPACE_REGISTRY_PATH);
        console.log("[registry-loader] Seeded workspace registry:", WORKSPACE_REGISTRY_PATH);
      }
    } else {
      // A workspace copy exists: upgrade it when the bundled registry moved ahead (see refreshWorkspaceRegistry).
      refreshWorkspaceRegistry(WORKSPACE_REGISTRY_PATH, BUNDLED_REGISTRY_PATH);
    }
  } catch (e) {
    console.warn("[registry-loader] seedWorkspaceRegistry warning:", e.message);
  }
  return resolveRegistryPath();
}

// Seed on module load (non-blocking, safe)
seedWorkspaceRegistry();

// Active registry path (resolved at module load, re-resolved on cache invalidation)
let REGISTRY_PATH = resolveRegistryPath();

/**
 * Load the unified registry. Cached in memory, auto-refreshes if file changes.
 * @returns {object} The full registry
 */
// ─────────────────────────────────────────────────────────────────────────────
// Alias-block reconciliation (registry audit 2026-12-13, Fay)
//
// Some providers ship a SECOND, legacy JSON block describing the SAME models on
// a different endpoint (e.g. `zai-coding` mirrors `zai`). normalizeProvider()
// keeps those as distinct keys, so any caller that asks for the alias block BY
// NAME — getModelsByProvider("zai-coding"), getModel("zai-coding", ...) — reads
// the legacy copy, which is stale. Observed on main 2d90ddd59:
//   zai-coding/glm-5.3-flash    costIn/costOut MISSING   (canonical 0.15 / 0.5)
//   zai-coding/glm-5.3-flashx   costIn/costOut MISSING   (canonical 0.37 / 1.25)
//   zai-coding/glm-5.3, glm-5.3-flash   contextWindow 1048576 vs canonical 1000000
//   costUnit "unknown" wherever the canonical block has a real unit
//
// Precedence matches PR #5134 (alias collisions): the CANONICAL block wins every
// field it DEFINES; the alias block only fills gaps. Nothing is deleted, so
// alias-only fields (e.g. glm-5.3-flashx-legal maxOutput) survive.
const ALIAS_BLOCK_CANONICAL = { "zai-coding": "zai" };

// Fields where the canonical block is authoritative outright (measured pricing /
// window data). Every other field is gap-fill only.
const CANONICAL_AUTHORITATIVE_FIELDS = new Set([
  "costIn",
  "costOut",
  "costUnit",
  "costCachedIn",
  "costPerUnit",
  "contextWindow",
  "maxOutput",
]);

function _isUnset(v) {
  return v === undefined || v === null || v === "" || v === "unknown";
}

/**
 * Fill gaps in legacy alias provider blocks from their canonical block.
 * Mutates the parsed registry in place (operates on the cached object).
 * @param {object} providers - registry.providers
 * @returns {object} the same providers object
 */
function reconcileAliasBlocks(providers) {
  if (!providers || typeof providers !== "object") return providers;
  for (const [aliasKey, canonicalKey] of Object.entries(ALIAS_BLOCK_CANONICAL)) {
    const aliasBlock = providers[aliasKey];
    const canonBlock = providers[canonicalKey];
    if (!aliasBlock || !canonBlock) continue;
    if (!aliasBlock.models || !canonBlock.models) continue;
    for (const [modelId, aliasModel] of Object.entries(aliasBlock.models)) {
      const canonModel = canonBlock.models[modelId];
      if (!canonModel || !aliasModel || typeof aliasModel !== "object") continue;
      for (const [field, canonValue] of Object.entries(canonModel)) {
        if (canonValue === undefined || canonValue === null) continue;
        const aliasValue = aliasModel[field];
        if (CANONICAL_AUTHORITATIVE_FIELDS.has(field)) {
          if (aliasValue === undefined || _isUnset(aliasValue) || aliasValue !== canonValue) {
            aliasModel[field] = canonValue;
          }
        } else if (_isUnset(aliasValue)) {
          aliasModel[field] = canonValue;
        }
      }
    }
  }
  return providers;
}

function loadRegistry() {
  try {
    // Re-resolve active path in case workspace copy appeared or was updated
    const activePath = resolveRegistryPath();
    if (activePath !== REGISTRY_PATH) {
      REGISTRY_PATH = activePath;
      _cache = null;
      _cacheMtime = null;
    }
    const stat = fs.statSync(REGISTRY_PATH);
    const mtime = stat.mtimeMs;
    if (_cache && _cacheMtime === mtime) return _cache;
    const raw = fs.readFileSync(REGISTRY_PATH, "utf-8");
    _cache = JSON.parse(raw);
    // legacy alias blocks inherit canonical pricing/window data (see reconcileAliasBlocks)
    reconcileAliasBlocks(_cache.providers);
    _cacheMtime = mtime;
    return _cache;
  } catch (e) {
    console.error("[registry-loader] CRITICAL: Failed to load ai-model-registry.json:", e.message);
    return { _meta: {}, providers: {} };
  }
}

/**
 * Invalidate the cache (useful after updates)
 */
function invalidateCache() {
  _cache = null;
  _cacheMtime = null;
}

/**
 * Normalize provider name to lowercase, handle aliases
 */
function normalizeProvider(provider) {
  const p = String(provider || "")
    .toLowerCase()
    .trim();
  if (p === "x-ai") return "xai";
  if (p === "anthropic-claude") return "anthropic";
  if (p === "zhipu" || p === "z.ai") return "zai";
  // China-domestic variants (-cn suffix) map to base provider + China region.
  // e.g. zai-cn → zai (china), qwen-cn → qwen (china), deepseek-cn → deepseek (china)
  if (p.endsWith("-cn") && !p.startsWith("qwen-coding")) {
    const base = p.replace(/-cn$/, "");
    // Only treat as CN alias if the base provider exists in the registry
    const registry = loadRegistry();
    if (registry.providers?.[base]) {
      return base;
    }
  }
  return p;
}

/**
 * Extract base model ID from a full model string.
 * e.g. "zai-coding/glm-5.1" → "glm-5.1"
 *      "anthropic/claude-sonnet-4-6-20250514" → "claude-sonnet-4-6-20250514"
 */
function extractBaseModelId(model) {
  return (model || "").split("/").pop().split(":")[0] || "";
}

/**
 * Look up a model in the unified registry.
 * Searches ALL providers for a matching model ID.
 *
 * @param {string} modelId - The model ID to look up (e.g. "glm-5.1")
 * @returns {object|null} Model data with provider info, or null
 */
function findModel(modelId) {
  const registry = loadRegistry();
  const id = String(modelId || "").toLowerCase();
  const baseId = extractBaseModelId(id);

  // [W5h-red fix 2026-11-08] Exact-first, two-pass resolution. The old single
  // pass accepted baseId OR full id per key, so a caller sending a FULL registry
  // key (groq "openai/gpt-oss-120b") could be hijacked by an earlier provider's
  // prefix-stripped baseId ("gpt-oss-120b" on openai) — stripping the vendor
  // prefix the wire requires and breaking W5h gates downstream. Pass 1: full-id
  // exact match. Pass 2: v1.2 prefix-stripped fallback stays byte-identical
  // (UI id "zai-coding/glm-5.3" -> entry "glm-5.3" still resolves the same way).
  const byExactKey = (wanted) => {
    for (const [providerKey, providerData] of Object.entries(registry.providers || {})) {
      if (!providerData.models) continue;
      for (const [modelKey, modelData] of Object.entries(providerData.models)) {
        if (modelKey.toLowerCase() === wanted) {
          return {
            provider: providerKey,
            modelId: modelKey,
            ...modelData,
          };
        }
      }
    }
    return null;
  };
  return byExactKey(id) || byExactKey(baseId);
}

/**
 * Look up a model by provider + model ID (exact match)
 *
 * @param {string} provider - Provider name (e.g. "zai", "openai")
 * @param {string} modelId - Model ID (e.g. "glm-5.1")
 * @returns {object|null} Model data, or null
 */
function getModel(provider, modelId) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const id = String(modelId || "").toLowerCase();
  const provData = registry.providers[normalizedProvider];
  if (!provData?.models) return null;
  for (const [modelKey, modelData] of Object.entries(provData.models)) {
    if (modelKey.toLowerCase() === id) {
      return { provider: normalizedProvider, modelId: modelKey, ...modelData };
    }
  }
  return null;
}

/**
 * Get context window for a model. Used by ACO.
 * Searches all providers if specific provider not given.
 *
 * @param {string} provider - Provider name (can be empty string for global search)
 * @param {string} model - Model ID or full model string (e.g. "zai-coding/glm-5.1")
 * @returns {number} Context window in tokens, or DEFAULT_CONTEXT_WINDOW (1M)
 */
function getContextWindow(provider, model) {
  const baseId = extractBaseModelId(model);

  // Try exact provider match first
  if (provider) {
    const result = getModel(provider, baseId);
    if (result?.contextWindow && result.contextWindow > 0) {
      return result.contextWindow;
    }
  }

  // Search all providers
  const result = findModel(baseId);
  if (result?.contextWindow && result.contextWindow > 0) {
    return result.contextWindow;
  }

  // Safe default — 1M is the 2026 mainstream (Boss directive 2026-11-09)
  return DEFAULT_CONTEXT_WINDOW;
}

/**
 * Get max output tokens for a model.
 *
 * @param {string} provider - Provider name
 * @param {string} model - Model ID
 * @returns {number} Max output tokens, or 16384 as safe default
 */
function getMaxOutput(provider, model) {
  const baseId = extractBaseModelId(model);
  if (provider) {
    const result = getModel(provider, baseId);
    if (result?.maxOutput && result.maxOutput > 0) return result.maxOutput;
  }
  const result = findModel(baseId);
  if (result?.maxOutput && result.maxOutput > 0) return result.maxOutput;
  return 16384;
}

/**
 * Get all chat models (models with mainApiSelectable)
 * @returns {Array} Array of model objects with provider info
 */
function getChatModels() {
  const registry = loadRegistry();
  const results = [];
  for (const [providerKey, providerData] of Object.entries(registry.providers || {})) {
    if (!providerData.models) continue;
    for (const [modelKey, modelData] of Object.entries(providerData.models)) {
      if (modelData.uiPlacement?.mainApiSelectable && modelData.hidden !== true) {
        results.push({ provider: providerKey, modelId: modelKey, ...modelData });
      }
    }
  }
  return results;
}

/**
 * Get models by category (e.g. "chat", "image-gen", "video-gen", "tts", "stt")
 * @param {string} category
 * @returns {Array}
 */
function getModelsByCategory(category) {
  const registry = loadRegistry();
  const results = [];
  for (const [providerKey, providerData] of Object.entries(registry.providers || {})) {
    if (!providerData.models) continue;
    for (const [modelKey, modelData] of Object.entries(providerData.models)) {
      if (modelData.categories?.includes(category)) {
        results.push({ provider: providerKey, modelId: modelKey, ...modelData });
      }
    }
  }
  return results;
}

/**
 * Get all models for a specific provider
 * @param {string} provider
 * @returns {Array}
 */
function getModelsByProvider(provider) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const provData = registry.providers[normalizedProvider];
  if (!provData?.models) return [];
  const results = [];
  for (const [modelKey, modelData] of Object.entries(provData.models)) {
    results.push({ provider: normalizedProvider, modelId: modelKey, ...modelData });
  }
  return results;
}

/**
 * Get provider info (baseUrl, auth type, etc.)
 * @param {string} provider
 * @returns {object|null}
 */
function getProviderInfo(provider) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const provData = registry.providers[normalizedProvider];
  if (!provData) return null;
  return {
    provider: normalizedProvider,
    name: provData.name,
    baseUrl: provData.baseUrl,
    auth: provData.auth,
    dualEndpoints: provData.dualEndpoints || null,
  };
}

/**
 * Find which provider a model belongs to
 * @param {string} modelId
 * @returns {string|null} Provider key
 */
function findProviderForModel(modelId) {
  const result = findModel(modelId);
  return result ? result.provider : null;
}

/**
 * Get all provider keys
 * @returns {Array}
 */
function getAllProviders() {
  const registry = loadRegistry();
  const result = {};
  for (const [pid, prov] of Object.entries(registry.providers || {})) {
    const normalized = normalizeProvider(pid);
    if (!result[normalized]) {
      result[normalized] = {
        id: normalized,
        label: prov.name || prov.label || normalized,
        baseUrl: prov.baseUrl || "",
        auth: prov.auth || {},
        visible: prov.visible !== false,
        website: prov.website || "",
        docsUrl: prov.docsUrl || "",
        pricingUrl: prov.pricingUrl || "",
      };
    }
  }
  return result;
}

/**
 * Get registry metadata
 * @returns {object}
 */
function getMeta() {
  const registry = loadRegistry();
  return registry._meta || {};
}

/**
 * Returns the model marked as default in its category, or the first one found.
 * @param {string} category - Category name
 * @returns {object|null} { provider, modelId, ...modelData }
 */
function getDefaultModelForCategory(category) {
  const models = getModelsByCategory(category);
  // Find model with uiPlacement.defaultForCategory === true
  const def = models.find((m) => m.uiPlacement?.defaultForCategory);
  if (def) return def;
  // Fallback: first model in category
  return models.length > 0 ? models[0] : null;
}

/**
 * Get the default chat model (main API key model)
 * Returns the first model marked as mainApiSelectable with defaultForCategory
 * @returns {object|null}
 */
function getDefaultChatModel() {
  const models = getChatModels();
  const def = models.find((m) => m.uiPlacement?.defaultForCategory);
  if (def) return def;
  return models.length > 0 ? models[0] : null;
}

/**
 * Get endpoint URL for a model
 * @param {string} modelId
 * @param {string} provider (optional)
 * @returns {string|null}
 */
let _loaderRegion = "international";

function setLoaderRegion(region) {
  _loaderRegion = region === "china" ? "china" : "international";
}

function getEndpoint(modelId, provider) {
  const result = provider ? getModel(provider, modelId) : findModel(modelId);
  if (result?.endpoint) return result.endpoint;
  // Try provider baseUrl + model path (region-aware)
  const provInfo = getProviderInfo(result ? result.provider : provider);
  if (provInfo) {
    // Check dual endpoints for China region
    if (_loaderRegion === "china" && provInfo.dualEndpoints && provInfo.dualEndpoints.china) {
      return provInfo.dualEndpoints.china.baseUrl;
    }
    if (provInfo.baseUrl) return provInfo.baseUrl;
  }
  return null;
}

/**
 * Get pricing for a model
 * @param {string} modelId
 * @returns {object|null} { inputPerMillion, outputPerMillion, cachedInputPerMillion, costTier }
 */
function getPricing(modelId) {
  const result = findModel(modelId);
  if (!result) return null;
  return {
    inputPerMillion: result.costIn || null,
    outputPerMillion: result.costOut || null,
    cachedInputPerMillion: result.costCachedIn || null,
    costTier: result.costTier || null,
  };
}

/**
 * Get capabilities for a model
 * @param {string} modelId
 * @returns {object|null}
 */
function getCapabilities(modelId) {
  const result = findModel(modelId);
  if (!result) return null;
  return result.capabilities || null;
}

/**
 * Check if a model has a specific capability
 * @param {string} modelId
 * @param {string} capability - e.g. "visionChat", "toolCalling", "reasoning"
 * @returns {boolean}
 */
function hasCapability(modelId, capability) {
  const caps = getCapabilities(modelId);
  return caps ? !!caps[capability] : false;
}

/**
 * Tri-state vision support lookup — the SINGLE SOURCE OF TRUTH for whether a
 * model can natively read images in a chat turn.
 *
 * Vision is a MODEL-level property, never a provider-level one: e.g. DeepSeek
 * ships both text-only (deepseek-v4) and vision-capable (deepseek-v4.1-flash)
 * models. All routing (agent.js, relay-ai-methods.js, engine.js,
 * specialist-router.js) must defer to THIS function rather than maintaining
 * provider blocklists.
 *
 * @param {string} modelId - model id, optionally provider-qualified
 *        (e.g. "deepseek-v4.1-flash", "zai-coding/glm-5.3")
 * @returns {boolean|null} true/false when the registry declares it explicitly,
 *          null when the model is unknown to the registry
 */
function getVisionSupport(modelId) {
  const result = findModel(modelId);
  if (!result) return null;
  const caps = result.capabilities || {};
  // visionChat is the chat-vision flag. imageIn alone (image-to-image / input
  // images for generation models) is used only as a secondary signal.
  if (typeof caps.visionChat === "boolean") return caps.visionChat;
  if (typeof caps.imageIn === "boolean") return caps.imageIn;
  return null;
}

/**
 * Get the registration/auth URL for a provider, region-aware.
 * @param {string} provider - Provider ID (e.g. "zai", "deepseek")
 * @returns {string|null} The auth URL for the current region
 */
function getAuthUrl(provider) {
  const rawProvider = String(provider || "")
    .toLowerCase()
    .trim();
  const isCnVariant = rawProvider.endsWith("-cn");
  const provInfo = getProviderInfo(normalizeProvider(provider));
  if (!provInfo) return null;

  // -cn suffix → force China dual endpoint (even if global region is intl)
  if (isCnVariant && provInfo.dualEndpoints?.china) {
    return provInfo.dualEndpoints.china.authUrl || null;
  }
  // Check dual endpoints for China region
  if (_loaderRegion === "china" && provInfo.dualEndpoints && provInfo.dualEndpoints.china) {
    return provInfo.dualEndpoints.china.authUrl || null;
  }
  if (provInfo.dualEndpoints?.international) {
    return provInfo.dualEndpoints.international.authUrl || null;
  }

  // Fallback to top-level auth URL
  if (typeof provInfo.auth === "object" && provInfo.auth.url) return provInfo.auth.url;
  if (typeof provInfo.auth === "string") return provInfo.auth;

  return null;
}

module.exports = {
  loadRegistry,
  refreshWorkspaceRegistry,
  invalidateCache,
  reconcileAliasBlocks,
  normalizeProvider,
  findModel,
  getModel,
  getContextWindow,
  getChatModels,
  getModelsByCategory,
  getModelsByProvider,
  getProviderInfo,
  findProviderForModel,
  getDefaultModelForCategory,
  getDefaultChatModel,
  getAuthUrl,

  hasCapability,
  getVisionSupport,
};
