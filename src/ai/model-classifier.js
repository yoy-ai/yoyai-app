// model-classifier.js — Unified model classifier
// Loads model metadata from ai-model-registry.json (single source of truth)
// Falls back to heuristic classification for unknown/discovered models
// No static database. No outdated entries. Models classify themselves.

/**
 * Load the unified AI model registry from JSON
 */
const registryLoader = require("./registry-loader");

function loadRegistry() {
  return registryLoader.loadRegistry();
}

/**
 * Invalidate the registry cache (useful after updates)
 */
function invalidateCache() {
  registryLoader.invalidateCache();
}

function normalizeProvider(provider) {
  const p = String(provider || "")
    .toLowerCase()
    .trim();
  if (p === "x-ai") return "xai";
  if (p === "anthropic-claude") return "anthropic";
  return p;
}

/**
 * Reverse lookup: find which provider a model belongs to in the registry
 */
function findProviderForModel(modelId) {
  const registry = loadRegistry();
  const id = String(modelId || "").toLowerCase();
  for (const [providerKey, providerData] of Object.entries(registry.providers || {})) {
    if (!providerData.models) continue;
    for (const [modelKey, modelData] of Object.entries(providerData.models)) {
      if (modelKey.toLowerCase() === id || modelData.label?.toLowerCase() === id) {
        return providerKey;
      }
    }
  }
  return null;
}

/**
 * Look up a model in the unified registry
 * Returns { provider, modelId, ...modelData } or null
 */
function getRegistryModel(provider, modelId) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const providerData = registry.providers?.[normalizedProvider];
  if (!providerData?.models) return null;
  const id = String(modelId || "");
  // Exact match
  if (providerData.models[id]) {
    return {
      provider: normalizedProvider,
      providerModelId: id,
      providerMeta: {
        name: providerData.name,
        baseUrl: providerData.baseUrl,
        auth: providerData.auth,
      },
      ...providerData.models[id],
    };
  }
  // Case-insensitive match
  const lowerId = id.toLowerCase();
  for (const [key, data] of Object.entries(providerData.models)) {
    if (key.toLowerCase() === lowerId) {
      return {
        provider: normalizedProvider,
        providerModelId: key,
        providerMeta: {
          name: providerData.name,
          baseUrl: providerData.baseUrl,
          auth: providerData.auth,
        },
        ...data,
      };
    }
  }
  return null;
}

/**
 * Get all models for a given provider from the registry
 */
function getModelsByProvider(provider) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const providerData = registry.providers?.[normalizedProvider];
  if (!providerData?.models) return [];
  return Object.entries(providerData.models).map(([id, data]) => ({
    provider: normalizedProvider,
    providerModelId: id,
    ...data,
  }));
}

/**
 * Get models grouped by surface (mainApi, imggen, videogen, musicgen, tts, stt, vision)
 * This replaces the old DEFAULT_MODELS + SURFACE_FALLBACK_MODELS in the UI
 */
function getModelsBySurface(provider) {
  const models = getModelsByProvider(provider);
  const surfaces = {
    mainApi: [],
    imggen: [],
    videogen: [],
    musicgen: [],
    tts: [],
    stt: [],
    vision: [],
  };
  for (const model of models) {
    const placement = model.uiPlacement || {};
    if (placement.mainApiSelectable) surfaces.mainApi.push(model);
    if (placement.imageGenSelectable) surfaces.imggen.push(model);
    if (placement.videoGenSelectable) surfaces.videogen.push(model);
    if (placement.musicGenSelectable) surfaces.musicgen.push(model);
    if (placement.ttsSelectable) surfaces.tts.push(model);
    if (placement.sttSelectable) surfaces.stt.push(model);
    if (placement.visionSelectable) surfaces.vision.push(model);
  }
  return surfaces;
}

/**
 * Get all providers that have models for a given surface
 * E.g., getProvidersForSurface('imggen') → ['openai', 'fal', 'ideogram', ...]
 */
function getProvidersForSurface(surface) {
  const registry = loadRegistry();
  const providers = [];
  for (const [providerKey, providerData] of Object.entries(registry.providers || {})) {
    if (!providerData.models) continue;
    for (const modelData of Object.values(providerData.models)) {
      const placement = modelData.uiPlacement || {};
      const surfaceKey = {
        mainApi: "mainApiSelectable",
        imggen: "imageGenSelectable",
        videogen: "videoGenSelectable",
        musicgen: "musicGenSelectable",
        tts: "ttsSelectable",
        stt: "sttSelectable",
        vision: "visionSelectable",
      }[surface];
      if (surfaceKey && placement[surfaceKey]) {
        providers.push(providerKey);
        break;
      }
    }
  }
  return providers;
}

/**
 * Get cost tier for a model
 */
function getCostTier(provider, modelId) {
  const registryModel = getRegistryModel(provider, modelId);
  return registryModel?.costTier || null;
}

/**
 * Check if a model has a specific capability
 */
function hasCapability(provider, modelId, capability) {
  const registryModel = getRegistryModel(provider, modelId);
  if (registryModel?.capabilities?.[capability] === true) return true;
  // Heuristic fallback
  const classified = classifyProviderModel(provider, modelId);
  return classified?.capabilities?.[capability] === true;
}

function makeModelRecord(base, overrides = {}) {
  return {
    provider: normalizeProvider(overrides.provider || base.provider),
    providerModelId: overrides.providerModelId || base.providerModelId,
    label: overrides.label || base.label || overrides.providerModelId || base.providerModelId,
    family: overrides.family || base.family || "unknown",
    categories: Array.isArray(overrides.categories) ? overrides.categories : base.categories || ["chat"],
    chatRole: overrides.chatRole || base.chatRole || "primary",
    capabilities: { ...(base.capabilities || {}), ...(overrides.capabilities || {}) },
    uiPlacement: { ...(base.uiPlacement || {}), ...(overrides.uiPlacement || {}) },
    strengths: overrides.strengths || base.strengths || [],
    advice: { ...(base.advice || {}), ...(overrides.advice || {}) },
    riskFlags: overrides.riskFlags || base.riskFlags || [],
    costTier: overrides.costTier || base.costTier || null,
    endpoint: overrides.endpoint || base.endpoint || null,
    discoveredAt: overrides.discoveredAt || base.discoveredAt || null,
    discoverySource: overrides.discoverySource || base.discoverySource || "heuristic",
  };
}

/**
 * Heuristic model classifier — analyzes model ID + provider to determine:
 * - uiPlacement (which UI selector bucket)
 * - capabilities (vision, tool calling, image gen, etc.)
 * - categories, chatRole, strengths, advice, costTier
 *
 * Used as fallback when model is not in the JSON registry.
 */
function classifyProviderModel(provider, providerModelId) {
  // 1. Try registry lookup first
  const registryModel = getRegistryModel(provider, providerModelId);
  if (registryModel) {
    return makeModelRecord({
      provider: registryModel.provider,
      providerModelId: registryModel.providerModelId,
      ...registryModel,
    });
  }

  // 2. Heuristic fallback for unknown/discovered models
  const normalizedProvider = normalizeProvider(provider);
  const id = String(providerModelId || "").toLowerCase();
  const placement = {
    mainApiSelectable: false,
    imageGenSelectable: false,
    videoGenSelectable: false,
    musicGenSelectable: false,
    ttsSelectable: false,
    sttSelectable: false,
    visionSelectable: false,
  };
  const capabilities = {
    textIn: false,
    imageIn: false,
    pdfIn: false,
    audioIn: false,
    videoIn: false,
    toolCalling: false,
    imageGeneration: false,
    videoGeneration: false,
    musicGeneration: false,
    reasoning: false,
    writing: false,
    coding: false,
    visionChat: false,
    webSearch: false,
    tts: false,
    stt: false,
  };
  let categories = ["chat"],
    chatRole = "primary";
  const family = id.split("-").slice(0, 2).join("-") || id;
  const advice = {
    summary: "Provider model discovered from user API key.",
    recommendedFor: [],
    avoidFor: [],
    userHint: "YOY will place this model only where it actually belongs.",
  };
  const riskFlags = [],
    strengths = [];
  let costTier = "$$"; // Default mid-range for unknowns

  const isImageGen =
    id.includes("image") ||
    id.includes("dall-e") ||
    id.includes("flux") ||
    id.includes("imagen") ||
    id.includes("grok-imagine") ||
    id.includes("sd3") ||
    id.includes("stable-diffusion") ||
    id.includes("ideogram");
  const isVideoGen =
    id.includes("video") ||
    id.includes("sora") ||
    id.includes("veo") ||
    id.includes("gen-4") ||
    id.includes("runway") ||
    id.includes("kling") ||
    id.includes("wan-") ||
    id.includes("dream-machine");
  const isMusicGen = id.includes("music") || id.includes("suno") || id.includes("udio") || id.includes("stable-audio");
  const isTTS = id.includes("tts") || id.includes("speech-0") || id.includes("text-to-speech");
  const isSTT = id.includes("whisper") || id.includes("transcri") || id.includes("nova-") || id.includes("stt");
  const isEmbedding = id.includes("embedding");
  const isModeration = id.includes("moderation");

  if (isImageGen) {
    categories = ["image_generation"];
    chatRole = "not-chat";
    capabilities.textIn = true;
    capabilities.imageIn = true;
    capabilities.imageGeneration = true;
    placement.imageGenSelectable = true;
    strengths.push("image generation");
    advice.summary = "Image generation model.";
    advice.recommendedFor = ["Image generation"];
    advice.userHint = "This model generates images from text prompts.";
    costTier = "$$";
  } else if (isVideoGen) {
    categories = ["video_generation"];
    chatRole = "not-chat";
    capabilities.textIn = true;
    capabilities.imageIn = true;
    capabilities.videoGeneration = true;
    placement.videoGenSelectable = true;
    strengths.push("video generation");
    advice.summary = "Video generation model.";
    advice.recommendedFor = ["Video generation"];
    advice.userHint = "This model generates video from text/image prompts.";
    costTier = "$$$";
  } else if (isMusicGen) {
    categories = ["audio_generation"];
    chatRole = "not-chat";
    capabilities.textIn = true;
    capabilities.musicGeneration = true;
    placement.musicGenSelectable = true;
    strengths.push("music generation");
    advice.summary = "Music/audio generation model.";
    advice.recommendedFor = ["Music generation"];
    advice.userHint = "This model generates music or audio from text.";
    costTier = "$$";
  } else if (isTTS) {
    categories = ["tts"];
    chatRole = "not-chat";
    capabilities.textIn = true;
    capabilities.tts = true;
    placement.ttsSelectable = true;
    strengths.push("text-to-speech");
    advice.summary = "Text-to-speech model.";
    advice.recommendedFor = ["TTS"];
    advice.userHint = "This model converts text to speech.";
    costTier = "$";
  } else if (isSTT) {
    categories = ["stt"];
    chatRole = "not-chat";
    capabilities.audioIn = true;
    capabilities.stt = true;
    placement.sttSelectable = true;
    strengths.push("speech-to-text");
    advice.summary = "Speech-to-text / transcription model.";
    advice.recommendedFor = ["Transcription"];
    advice.userHint = "This model transcribes audio to text.";
    costTier = "$";
  } else if (isEmbedding) {
    categories = ["embedding"];
    chatRole = "not-chat";
    capabilities.embedding = true;
    advice.summary = "Embedding model — not for chat.";
    advice.userHint = "This model generates text embeddings, not suitable for chat.";
    costTier = "$";
  } else if (isModeration) {
    categories = ["moderation"];
    chatRole = "not-chat";
    capabilities.moderation = true;
    advice.summary = "Content moderation model — not for chat.";
    advice.userHint = "This model classifies content, not suitable for chat.";
    costTier = "$";
  } else {
    // Default: treat as chat/reasoning model
    categories = ["chat"];
    placement.mainApiSelectable = true;
    capabilities.textIn = true;
    capabilities.reasoning = true;
    capabilities.writing = true;
    capabilities.coding = true;
    capabilities.toolCalling = true;
    strengths.push("general chat");
    advice.summary = "General chat/reasoning model.";
    advice.recommendedFor = ["General chat", "Reasoning", "Writing"];
    advice.userHint = "Suitable for the main API chat section.";
    costTier = "$$";

    // Vision detection for known multimodal providers
    if (["openai", "anthropic", "google", "xai", "mistral", "zai", "qwen"].includes(normalizedProvider)) {
      capabilities.imageIn = true;
      capabilities.visionChat = true;
      placement.visionSelectable = true;
      strengths.push("vision chat");
    }
    if (["anthropic", "google", "zai"].includes(normalizedProvider)) capabilities.pdfIn = true;
    if (normalizedProvider === "openai" && /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5/i.test(id)) capabilities.pdfIn = true;
    if (normalizedProvider === "google") {
      capabilities.audioIn = true;
      capabilities.videoIn = true;
      capabilities.webSearch = true;
    }
    if (normalizedProvider === "perplexity" || normalizedProvider === "cohere") {
      capabilities.webSearch = true;
    }
    if (normalizedProvider === "xai") capabilities.webSearch = true;
  }

  return makeModelRecord({
    provider: normalizedProvider,
    providerModelId,
    label: providerModelId,
    family,
    categories,
    chatRole,
    capabilities,
    uiPlacement: placement,
    strengths,
    advice,
    riskFlags,
    costTier,
    endpoint: null,
    discoveredAt: new Date().toISOString(),
    discoverySource: "heuristic",
  });
}

/**
 * Get the full registry data (for IPC/API exposure to renderer)
 */
function getFullRegistry() {
  return loadRegistry();
}

/**
 * Get list of all provider keys
 */
function getProviderKeys() {
  const registry = loadRegistry();
  return Object.keys(registry.providers || {});
}

/**
 * Get provider metadata (name, baseUrl, auth)
 */
function getProviderMeta(provider) {
  const registry = loadRegistry();
  const normalizedProvider = normalizeProvider(provider);
  const providerData = registry.providers?.[normalizedProvider];
  if (!providerData) return null;
  return {
    key: normalizedProvider,
    name: providerData.name,
    baseUrl: providerData.baseUrl,
    auth: providerData.auth,
  };
}

module.exports = {
  classifyProviderModel,
};
