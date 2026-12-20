/**
 * YOY Specialist Router — Unified AI Model Routing Engine
 * ─────────────────────────────────────────────────────────────────────────────
 * THE backbone for all specialist AI services in YOY.
 *
 * Replaces ALL hardcoded key chains and model lists across:
 *   - creative-tools.js (image gen/edit)
 *   - video-gen.js (video gen)
 *   - music-gen.js (music gen)
 *   - vision-client.js (vision read)
 *   - tts.js (text-to-speech)
 *   - search-tiered.js (web search)
 *
 * Three routing types:
 *   Type 1 (TTS/STT) — Built-in ONLY in auto mode. User override = no fallback.
 *   Type 2 (Search)  — Best available, ignores chat provider. Built-in floor.
 *   Type 3 (Vision/Image/Video/Music) — Chat-provider-first, then other saved keys.
 *
 * All model lists resolved DYNAMICALLY from the weekly-updated registry.
 * Zero hardcoded model names.
 *
 * Author: YOY AI  Date: 2026-08-08
 */

var fs = require("fs");
const { tryParseExternalJson } = require("../runtime/safe-json");
var path = require("path");
var os = require("os");
var logger = require("../runtime/logger.js");

// ── Service Types ─────────────────────────────────────────────────────────────
var SERVICE_TYPES = {
  VISION: "vision",
  IMAGE_GENERATION: "image_generation",
  IMAGE_EDITING: "image_editing",
  VIDEO_GENERATION: "video_generation",
  VIDEO_EDITING: "video_editing",
  IMAGE_TO_VIDEO: "image_to_video",
  MUSIC_GENERATION: "music_generation",
  TTS: "tts",
  STT: "stt",
  WEB_SEARCH: "web_search",
};

var ROUTING_TYPE = {
  TYPE_1_BUILTIN_ONLY: 1,
  TYPE_2_BEST_AVAILABLE: 2,
  TYPE_3_CHAT_FIRST: 3,
};

var SERVICE_ROUTING = {};
SERVICE_ROUTING[SERVICE_TYPES.TTS] = ROUTING_TYPE.TYPE_1_BUILTIN_ONLY;
SERVICE_ROUTING[SERVICE_TYPES.STT] = ROUTING_TYPE.TYPE_1_BUILTIN_ONLY;
SERVICE_ROUTING[SERVICE_TYPES.WEB_SEARCH] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.VISION] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.IMAGE_GENERATION] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.IMAGE_EDITING] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.VIDEO_GENERATION] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.VIDEO_EDITING] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.IMAGE_TO_VIDEO] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;
SERVICE_ROUTING[SERVICE_TYPES.MUSIC_GENERATION] = ROUTING_TYPE.TYPE_3_CHAT_FIRST;

var SERVICE_CATEGORIES = {};
SERVICE_CATEGORIES[SERVICE_TYPES.VISION] = ["chat"];
SERVICE_CATEGORIES[SERVICE_TYPES.IMAGE_GENERATION] = ["image_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.IMAGE_EDITING] = ["image_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.VIDEO_GENERATION] = ["video_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.VIDEO_EDITING] = ["video_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.IMAGE_TO_VIDEO] = ["video_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.MUSIC_GENERATION] = ["music_generation"];
SERVICE_CATEGORIES[SERVICE_TYPES.TTS] = ["tts"];
SERVICE_CATEGORIES[SERVICE_TYPES.STT] = ["stt"];
SERVICE_CATEGORIES[SERVICE_TYPES.WEB_SEARCH] = ["web_search"];

var SERVICE_CAPABILITIES = {};
SERVICE_CAPABILITIES[SERVICE_TYPES.VISION] = "visionChat";
SERVICE_CAPABILITIES[SERVICE_TYPES.IMAGE_GENERATION] = "imageGeneration";
SERVICE_CAPABILITIES[SERVICE_TYPES.IMAGE_EDITING] = "imageToImage";
SERVICE_CAPABILITIES[SERVICE_TYPES.VIDEO_GENERATION] = "textToVideo";
SERVICE_CAPABILITIES[SERVICE_TYPES.VIDEO_EDITING] = "videoToVideo";
SERVICE_CAPABILITIES[SERVICE_TYPES.IMAGE_TO_VIDEO] = "imageToVideo";
SERVICE_CAPABILITIES[SERVICE_TYPES.MUSIC_GENERATION] = "textToMusic";
SERVICE_CAPABILITIES[SERVICE_TYPES.TTS] = "textToSpeech";
SERVICE_CAPABILITIES[SERVICE_TYPES.STT] = "speechToText";

// ── [w1224 2026-12-19] IMPLEMENTATION-AWARE FILTER (Boss design-intent audit) ──
// The registry lists models the executor cannot actually call — cogview-4 and
// cogvideox-3 have no image/video method in the exec layer, and the vision
// client only speaks four providers. Auto-routing must never pick a dead end:
// filter the candidate list to providers an executor implementation backs.
// Keep each list in step with its executor: IMG_PROVIDER_METHODS (imagegen band),
// EDIT_CAPABLE (creative-image-operations), video-gen.js switch, music-gen.js
// switch, VisionClient BASE_URLS.
var SERVICE_IMPLEMENTED_PROVIDERS = {};
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.IMAGE_GENERATION] = [
  "openai",
  "stability",
  "together",
  "fal",
  "replicate",
  "google",
  "ideogram",
  "leonardo",
  "xai",
];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.IMAGE_EDITING] = ["openai", "stability"];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.VIDEO_GENERATION] = [
  "minimax",
  "fal",
  "runway",
  "google",
  "openai",
  "replicate",
];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.VIDEO_EDITING] = [
  "minimax",
  "fal",
  "runway",
  "google",
  "openai",
  "replicate",
];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.IMAGE_TO_VIDEO] = [
  "minimax",
  "fal",
  "runway",
  "google",
  "openai",
  "replicate",
];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.MUSIC_GENERATION] = ["google", "minimax", "elevenlabs", "fal", "replicate"];
SERVICE_IMPLEMENTED_PROVIDERS[SERVICE_TYPES.VISION] = ["openai", "anthropic", "google", "zhipu", "deepseek"];

function filterImplementedModels(serviceType, models) {
  var impl = SERVICE_IMPLEMENTED_PROVIDERS[serviceType];
  if (!impl || !Array.isArray(models)) return models;
  return models.filter(function (m) {
    return impl.indexOf(normalizeProvider({ provider: m.provider })) !== -1;
  });
}

var PROVIDER_POPULARITY = [
  "openai",
  "google",
  "anthropic",
  "zai",
  "zhipu",
  "qwen",
  "deepseek",
  "minimax",
  "xai",
  "groq",
  "mistral",
  "cohere",
  "perplexity",
  "together",
  "cerebras",
  "fal",
  "stability",
  "ideogram",
  "runway",
  "kling",
  "suno",
  "elevenlabs",
  "moonshot",
  "yi",
  "meta",
  "amazon",
  "kokoro",
  "ollama",
  "lmstudio",
];

// ── Registry cache ────────────────────────────────────────────────────────────
var _registry = null;
var _registryLoadedAt = 0;
var REGISTRY_TTL_MS = 5 * 60 * 1000;

// ── Registry candidate resolution (single owner) ─────────────────────────────
// ONLY TRUTH: unified registry (workspace-first via registry-loader)
function _workspaceRegistryPath() {
  try {
    var g = require("../runtime/paths");
    return g.getPath("workspace", g.getDataDir()) + "/ai-model-registry.json";
  } catch (e) {
    logger.debug("[SpecialistRouter] Workspace registry path resolve failed: " + e.message);
    return path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json");
  }
}

function _registryCandidatePaths() {
  return [
    _workspaceRegistryPath(),
    path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json"),
    path.join(__dirname, "..", "ai", "default-model-registry.json"),
    path.join(__dirname, "..", "ai", "ai-model-registry.json"),
  ];
}

// Shape B flatten: provider-keyed models objects -> flat model array (single owner)
function _flattenProviderKeyedModels(raw) {
  var modelList = [];
  var provNames = Object.keys(raw.providers);
  for (var pi = 0; pi < provNames.length; pi++) {
    var prov = raw.providers[provNames[pi]];
    if (!prov || typeof prov.models !== "object") continue;
    var modelIds = Object.keys(prov.models);
    for (var mi = 0; mi < modelIds.length; mi++) {
      var m = prov.models[modelIds[mi]];
      if (!m || typeof m !== "object") continue;
      modelList.push(
        Object.assign({}, m, {
          provider: provNames[pi],
          providerModelId: m.providerModelId || modelIds[mi],
        }),
      );
    }
  }
  return modelList;
}

// NOTE: Supports BOTH shapes:
//   A) array shape: { models: [...] }  (default-model-registry.json)
//   B) provider-keyed: { providers: { openai: { models: { id: {...} } } } }  (ai-model-registry.json)
function _modelListFromRaw(raw) {
  // Shape A: top-level models array
  if (raw && Array.isArray(raw.models)) return raw.models;
  // Shape B: provider-keyed models objects -> flatten to array
  if (raw?.providers && typeof raw.providers === "object") {
    return _flattenProviderKeyedModels(raw);
  }
  return null;
}

function _readRegistryCandidate(p) {
  if (!fs.existsSync(p)) return null;
  // A model registry is an EXTERNAL file: truncated JSON must degrade to "no candidate", not crash the router.
  var _reg = tryParseExternalJson(fs.readFileSync(p, "utf8"), "model-registry");
  if (!_reg.ok) return null;
  var raw = _reg.value;
  var modelList = _modelListFromRaw(raw);
  if (!modelList || modelList.length === 0) return null;
  return {
    models: modelList.filter((m) => m !== null && m !== undefined),
    providers: raw.providers || {},
    meta: raw._meta || raw.schemaVersion || null,
    source: p,
  };
}

function loadRegistry() {
  var now = Date.now();
  if (_registry && now - _registryLoadedAt < REGISTRY_TTL_MS) {
    return _registry;
  }

  var paths = _registryCandidatePaths();

  for (var i = 0; i < paths.length; i++) {
    try {
      var loaded = _readRegistryCandidate(paths[i]);
      if (!loaded) continue;
      _registry = { models: loaded.models, providers: loaded.providers, _meta: loaded.meta };
      _registryLoadedAt = now;
      logger.debug(
        "[SpecialistRouter] Registry loaded: " + loaded.models.length + " models (from " + loaded.source + ")",
      );
      return _registry;
    } catch (e) {
      logger.debug("[SpecialistRouter] Registry load failed: " + e.message);
    }
  }

  logger.warn("[SpecialistRouter] No registry found");
  _registry = { models: [], providers: {} };
  _registryLoadedAt = now;
  return _registry;
}

function reloadRegistry() {
  _registry = null;
  _registryLoadedAt = 0;
  return loadRegistry();
}

// ── Helper: Check capability flag (handles both object and array formats) ─────
function hasCapability(caps, flag) {
  if (!caps || !flag) return false;
  if (Array.isArray(caps)) return caps.indexOf(flag) !== -1;
  if (typeof caps === "object") return caps[flag] === true;
  return false;
}

// ── Core: Find models for a service type from the registry ────────────────────

function getModelsForService(serviceType) {
  var reg = loadRegistry();
  var categories = SERVICE_CATEGORIES[serviceType] || [];
  var capabilityFlag = SERVICE_CAPABILITIES[serviceType];
  var results = [];

  for (var i = 0; i < reg.models.length; i++) {
    var m = reg.models[i];
    if (!m || typeof m !== "object") continue;

    var modelCats = m.categories || [];
    var catMatch = false;
    for (var j = 0; j < categories.length; j++) {
      if (modelCats.indexOf(categories[j]) !== -1) {
        catMatch = true;
        break;
      }
    }

    var capMatch = capabilityFlag ? hasCapability(m.capabilities, capabilityFlag) : false;

    var visionMatch = false;
    if (serviceType === SERVICE_TYPES.VISION) {
      var _caps = m.capabilities || {};
      // Strict: only models that can genuinely READ images qualify. A "chat"
      // category alone is NOT sufficient (text-only models such as glm-5.2,
      // deepseek-chat, qwen3-max were being selected as the vision fallback and
      // then failed on image input).
      visionMatch = _caps.visionChat === true || _caps.imageIn === true;
      var fam = (m.family || "").toLowerCase();
      if (/coder|coding|code-only|starcoder|codellama/.test(fam)) {
        visionMatch = false;
      }
    }

    // Music: require textToMusic capability OR explicit music_generation category
    // (prevents voice/STT models like grok-voice from appearing in music gen)
    var includeModel = false;
    if (serviceType === SERVICE_TYPES.MUSIC_GENERATION) {
      includeModel = capMatch || (catMatch && modelCats.indexOf("music_generation") !== -1);
    } else if (serviceType === SERVICE_TYPES.VISION) {
      // VISION: category match is NOT enough — require the vision capability.
      includeModel = visionMatch;
    } else {
      includeModel = catMatch || capMatch || visionMatch;
    }

    if (includeModel) {
      results.push({
        provider: m.provider,
        model: m.providerModelId,
        label: m.label || m.providerModelId,
        family: m.family || "",
        endpoint: m.endpoint || null,
        costTier: m.costTier || "unknown",
        categories: modelCats,
        capabilities: m.capabilities || {},
        limits: m.limits || {},
      });
    }
  }

  return results;
}

// ── Provider resolution helpers ───────────────────────────────────────────────

function normalizeProvider(apiKeyEntry) {
  if (!apiKeyEntry) return "unknown";
  var p = (apiKeyEntry.provider || apiKeyEntry.providerId || "").toLowerCase();
  var aliases = {
    zai: "zhipu",
    "zai-coding": "zhipu",
    zhipu: "zhipu",
    "zhipu-cn": "zhipu",
    qwen: "qwen",
    "qwen-coding": "qwen",
    "qwen-coding-cn": "qwen",
    dashscope: "qwen",
    gcp: "google",
    vertex: "google",
  };
  return aliases[p] || p;
}

function getKeysForProvider(apiKeys, providerId) {
  if (!apiKeys || !Array.isArray(apiKeys)) return [];
  return apiKeys.filter((k) => {
    if (!k?.key) return false;
    return normalizeProvider(k) === providerId;
  });
}

function sortByPopularity(providers) {
  return providers.sort((a, b) => {
    var aIdx = PROVIDER_POPULARITY.indexOf(a);
    var bIdx = PROVIDER_POPULARITY.indexOf(b);
    return (aIdx === -1 ? 999 : aIdx) - (bIdx === -1 ? 999 : bIdx);
  });
}

// ── Type 3: Chat-Provider-First Resolution ────────────────────────────────────

function resolveType3(serviceType, context) {
  var currentProvider = context.currentProvider;
  var apiKeys = context.apiKeys;
  var userOverride = context.userOverride;
  var dedicatedSkillsKey = context.dedicatedSkillsKey;

  // Priority 0: User manual override
  if (userOverride?.provider) {
    var models0 = getModelsForService(serviceType);
    var overrideModel0 = userOverride.model || (models0[0] ? models0[0].model : null);
    if (overrideModel0) {
      return {
        provider: userOverride.provider,
        model: overrideModel0,
        apiKey: userOverride.apiKey,
        endpoint: userOverride.endpoint || null,
        source: "user-override",
      };
    }
  }

  // Priority 0.5: User's dedicated Skills-tab key — explicit user configuration
  // MUST beat the popularity list (fix: OpenAI sora picked over user's fal/hunyuan key)
  if (dedicatedSkillsKey?.provider && dedicatedSkillsKey.key) {
    var models05 = getModelsForService(serviceType);
    var skillProvider05 = normalizeProvider({ provider: dedicatedSkillsKey.provider });
    var skillModels05 = models05.filter((m) => normalizeProvider({ provider: m.provider }) === skillProvider05);
    if (skillModels05.length > 0) {
      var skillModel05 = dedicatedSkillsKey.model || skillModels05[0].model;
      return {
        provider: dedicatedSkillsKey.provider,
        model: skillModel05,
        apiKey: dedicatedSkillsKey.key,
        endpoint: null,
        source: "skills-tab-dedicated",
      };
    }
  }

  var availableModels = getModelsForService(serviceType);
  // [w1224] never route to a provider the executor has no implementation for.
  availableModels = filterImplementedModels(serviceType, availableModels);
  if (availableModels.length === 0) {
    logger.warn("[SpecialistRouter] No models for: " + serviceType);
    return null;
  }

  // Priority 1: Same provider as current chat LLM
  if (currentProvider) {
    var chatProvider = normalizeProvider({ provider: currentProvider });
    var chatKeys = getKeysForProvider(apiKeys, chatProvider);
    if (chatKeys.length > 0) {
      var providerModels = availableModels.filter((m) => normalizeProvider({ provider: m.provider }) === chatProvider);
      if (providerModels.length > 0) {
        providerModels.sort((a, b) => {
          var cr = { free: 0, low: 1, medium: 2, high: 3, unknown: 4 };
          return (cr[a.costTier] || 4) - (cr[b.costTier] || 4);
        });
        return {
          provider: chatProvider,
          model: providerModels[0].model,
          apiKey: chatKeys[0].key,
          endpoint: providerModels[0].endpoint,
          source: "chat-provider-first",
        };
      }
    }
  }

  // Priority 2: Other saved API keys (popular -> less popular)
  if (apiKeys && apiKeys.length > 0) {
    var providersWithKeys = {};
    for (var i = 0; i < apiKeys.length; i++) {
      var prov = normalizeProvider(apiKeys[i]);
      if (!providersWithKeys[prov]) providersWithKeys[prov] = [];
      providersWithKeys[prov].push(apiKeys[i]);
    }

    // [2026-12-16] Follow the user's API-key preference order (apiKeys[0] = 1st preference) —
    // the same contract as the renderer's skDetectAuto (#5183). Providers the user has ordered
    // come first; popularity only orders anything the apiKeys list does not cover.
    var _prefProviders = [];
    for (var _i = 0; _i < apiKeys.length; _i++) {
      var _p = normalizeProvider(apiKeys[_i]);
      if (_p && providersWithKeys[_p] && _prefProviders.indexOf(_p) === -1) _prefProviders.push(_p);
    }
    var _restProviders = sortByPopularity(
      Object.keys(providersWithKeys).filter(function (p) {
        return _prefProviders.indexOf(p) === -1;
      }),
    );
    var sortedProviders = _prefProviders.concat(_restProviders);

    for (var j = 0; j < sortedProviders.length; j++) {
      var provName = sortedProviders[j];
      var provModels = availableModels.filter((m) => normalizeProvider({ provider: m.provider }) === provName);
      if (provModels.length > 0 && providersWithKeys[provName].length > 0) {
        provModels.sort((a, b) => {
          var cr = { free: 0, low: 1, medium: 2, high: 3, unknown: 4 };
          return (cr[a.costTier] || 4) - (cr[b.costTier] || 4);
        });
        return {
          provider: provName,
          model: provModels[0].model,
          apiKey: providersWithKeys[provName][0].key,
          endpoint: provModels[0].endpoint,
          source: "saved-key-fallback",
        };
      }
    }
  }

  return null;
}

// ── Type 1: Built-in Only (TTS/STT) ───────────────────────────────────────────

function resolveType1(serviceType, context) {
  var userOverride = context.userOverride;

  if (userOverride?.provider) {
    var models = getModelsForService(serviceType);
    var overrideModel = userOverride.model || (models[0] ? models[0].model : null);
    return {
      provider: userOverride.provider,
      model: overrideModel,
      apiKey: userOverride.apiKey || null,
      endpoint: userOverride.endpoint || null,
      source: "user-override",
      isBuiltin: false,
      fallback: false,
    };
  }

  if (serviceType === SERVICE_TYPES.TTS) {
    return {
      provider: "kokoro",
      model: "kokoro-82m",
      apiKey: null,
      endpoint: null,
      source: "builtin-kokoro",
      isBuiltin: true,
    };
  }
  if (serviceType === SERVICE_TYPES.STT) {
    return {
      provider: "whisper",
      model: "whisper-local",
      apiKey: null,
      endpoint: null,
      source: "builtin-whisper",
      isBuiltin: true,
    };
  }
  return null;
}

// ── Type 2: Best Available (Web Search) ───────────────────────────────────────

function resolveType2(context) {
  var apiKeys = context.apiKeys;
  var userOverride = context.userOverride;

  if (userOverride?.provider) {
    return {
      provider: userOverride.provider,
      apiKey: userOverride.apiKey || null,
      source: "user-override",
      isBuiltin: false,
    };
  }

  var searchProviders = ["serper", "tavily", "brave", "google", "bing"];

  if (apiKeys && apiKeys.length > 0) {
    for (var i = 0; i < searchProviders.length; i++) {
      var sp = searchProviders[i];
      for (var j = 0; j < apiKeys.length; j++) {
        var k = apiKeys[j];
        if (normalizeProvider(k) === sp || (k.provider || "").toLowerCase().indexOf(sp) !== -1) {
          if (k?.key) {
            return { provider: sp, apiKey: k.key, source: "saved-search-key", isBuiltin: false };
          }
        }
      }
    }
  }

  return { provider: "meta-search", apiKey: null, source: "builtin-meta-search", isBuiltin: true };
}

// ── Public API ────────────────────────────────────────────────────────────────

function resolve(serviceType, context) {
  context = context || {};
  var routingType = SERVICE_ROUTING[serviceType];

  if (routingType === ROUTING_TYPE.TYPE_1_BUILTIN_ONLY) return resolveType1(serviceType, context);
  if (routingType === ROUTING_TYPE.TYPE_2_BEST_AVAILABLE) return resolveType2(context);
  if (routingType === ROUTING_TYPE.TYPE_3_CHAT_FIRST) return resolveType3(serviceType, context);

  logger.warn("[SpecialistRouter] Unknown service type: " + serviceType);
  return null;
}

function listAvailableModels(serviceType) {
  return getModelsForService(serviceType);
}

function providerSupportsService(providerId, serviceType) {
  var models = getModelsForService(serviceType);
  var normalized = normalizeProvider({ provider: providerId });
  return models.some((m) => normalizeProvider({ provider: m.provider }) === normalized);
}

module.exports = {
  SERVICE_TYPES: SERVICE_TYPES,
  ROUTING_TYPE: ROUTING_TYPE,
  resolve: resolve,
  listAvailableModels: listAvailableModels,
  providerSupportsService: providerSupportsService,
  loadRegistry: loadRegistry,
  reloadRegistry: reloadRegistry,
  getModelsForService: getModelsForService,
  normalizeProvider: normalizeProvider,
  hasCapability: hasCapability,
  _resolveType1: resolveType1,
  _resolveType2: resolveType2,
  _resolveType3: resolveType3,
};
