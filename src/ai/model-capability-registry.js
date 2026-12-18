const fs = require("fs");
const os = require("os");
const path = require("path");
// ─────────────────────────────────────────────────────────────────────────────
// YOY Model Capability Registry
//
// UPDATE RULES (Boss directive, locked 2026-03-30):
//   ✅ ADD new models freely
//   ✅ FIX individual wrong fields — one at a time, with source + date in comment
//   ⚠️  DELETE only clearly invalid/nonexistent models — verify first
//   ❌ NEVER mass-overwrite a provider's model block without individual verification
//   ❌ NEVER update a field without a confirmed source
//
// Fallback registry loads from workspace/bundled unified registry (legacy file removed)
// ─────────────────────────────────────────────────────────────────────────────

// Load fallback registry from JSON (extracted from inline data)
// Fallback registry — workspace-first (unencrypted, user-updatable), then bundled unified registry
function _loadFallbackRegistry() {
  const candidates = [
    (() => {
      try {
        return (
          require("../runtime/paths").getPath("workspace", require("../runtime/paths").getDataDir()) +
          "/ai-model-registry.json"
        );
      } catch (_) {
        return path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json");
      }
    })(),
    path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json"),
    path.join(__dirname, "ai-model-registry.json"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf-8"));
    } catch (_) {
      // W1110-A95: bounded trail — registry file exists but unreadable/corrupt JSON; keep trying next candidate (behaviour unchanged)
      console.debug("[ModelCapabilityRegistry] fallback registry candidate unreadable, trying next:", p, _.message);
    }
  }
  return { providers: {}, models: [] };
}
const DEFAULT_MODEL_REGISTRY = _loadFallbackRegistry();

function normalizeProvider(provider) {
  const p = String(provider || "").toLowerCase();
  if (p === "x-ai") return "xai";
  if (p === "anthropic-claude") return "anthropic";
  if (p === "zai-coding") return "zai"; // coding-plan billing variant — same models/endpoint as zai
  return p;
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
    limits: { ...(base.limits || {}), ...(overrides.limits || {}) },
    discoveredAt: overrides.discoveredAt || base.discoveredAt || null,
    discoverySource: overrides.discoverySource || base.discoverySource || "builtin",
  };
}

// ─────────────────────────────────────────────────────────────
// JSON Registry Loader — converts ai-model-registry.json to flat model array
// Boss directive: JSON is the single source of truth (encrypted-app-safe)
// ─────────────────────────────────────────────────────────────
function _loadJsonRegistry() {
  try {
    const jsonPath = path.join(__dirname, "ai-model-registry.json");
    if (!fs.existsSync(jsonPath)) return null;
    const raw = fs.readFileSync(jsonPath, "utf-8");
    const data = JSON.parse(raw);

    // Convert nested structure to flat model array
    const providers = {};
    // W5135 (Fay, 2026-12-13): provider ALIASES are folded by normalizeProvider() (e.g. `zai-coding` -> `zai`),
    // so the same model can legitimately be listed in two JSON blocks. Those must collapse into ONE record.
    // Before this, each block pushed its own copy: on main de2ed1738 the registry returned 378 records with 5
    // duplicate ids (zai/glm-5.3, zai/glm-5.3-flash, zai/glm-5.3-flashx, zai/glm-5.4, zai/glm-5.3-flashx-legal)
    // and the surviving copy depended on object iteration order, silently swapping real data (contextWindow
    // 1,000,000 vs 1,048,576; costIn 0.37 vs undefined; mainApiSelectable true vs false).
    // Precedence: the CANONICAL block (key already === normalized provider) wins every field it defines;
    // the alias block only FILLS GAPS. The JSON file itself is never rewritten (Boss update rules).
    const _byKey = new Map(); // "provider/modelId" -> { record, canonical }
    const _provMeta = new Map(); // normalized provider -> { label, canonical }
    function _mergeAlias(primary, secondary) {
      const out = { ...primary };
      for (const [k, sv] of Object.entries(secondary)) {
        const pv = out[k];
        if (pv === undefined || pv === null || pv === "") {
          out[k] = sv;
          continue;
        }
        if (pv && sv && typeof pv === "object" && typeof sv === "object" && !Array.isArray(pv) && !Array.isArray(sv)) {
          const merged = { ...sv };
          for (const [ik, iv] of Object.entries(pv)) {
            if (iv === undefined || iv === null || iv === "") continue;
            merged[ik] = iv;
          }
          out[k] = merged;
        }
      }
      return out;
    }
    function _pushModel(record, isCanonicalBlock) {
      const key = record.provider + "/" + record.providerModelId;
      const prev = _byKey.get(key);
      if (!prev) {
        _byKey.set(key, { record, canonical: !!isCanonicalBlock });
        return;
      }
      const primary = isCanonicalBlock ? record : prev.record;
      const secondary = isCanonicalBlock ? prev.record : record;
      _byKey.set(key, {
        record: _mergeAlias(primary, secondary),
        canonical: !!isCanonicalBlock || prev.canonical,
      });
    }
    // Defaults land AFTER the merge, never before. A field that neither the canonical nor
    // the alias block defines is the only case that gets the documented placeholder.
    function _finalizeRecord(rec) {
      const unset = (v) => v === undefined || v === null || v === "";
      const out = { ...rec };
      if (unset(out.label)) out.label = out.providerModelId;
      if (unset(out.family)) out.family = out.providerModelId.split("-").slice(0, 2).join("-");
      if (unset(out.categories)) out.categories = ["chat"];
      if (unset(out.chatRole)) out.chatRole = "primary";
      if (unset(out.capabilities)) out.capabilities = {};
      if (unset(out.uiPlacement)) out.uiPlacement = { mainApiSelectable: true };
      if (unset(out.strengths)) out.strengths = [];
      if (unset(out.advice)) out.advice = { summary: "", recommendedFor: [], avoidFor: [] };
      if (unset(out.riskFlags)) out.riskFlags = [];
      const lim = { ...(out.limits || {}) };
      const num = (v) => (unset(v) ? 0 : v);
      lim.contextWindow = num(lim.contextWindow);
      lim.maxOutput = num(lim.maxOutput);
      lim.costIn = num(lim.costIn);
      lim.costOut = num(lim.costOut);
      lim.costTier = unset(lim.costTier) ? "" : lim.costTier;
      out.limits = lim;
      return out;
    }
    for (const [provId, provData] of Object.entries(data.providers || {})) {
      const normalizedProv = normalizeProvider(provId);
      const isCanonicalBlock = provId === normalizedProv;
      const _prevMeta = _provMeta.get(normalizedProv);
      // An alias block must never clobber the canonical provider's display label
      if (!_prevMeta || (isCanonicalBlock && !_prevMeta.canonical)) {
        _provMeta.set(normalizedProv, { label: provData.label || provId, canonical: isCanonicalBlock });
      }

      const provModels = provData.models || {};
      for (const [modelId, modelData] of Object.entries(provModels)) {
        // Skip invisible models
        if (modelData.visible === false) continue;

        _pushModel(
          {
            provider: normalizedProv,
            providerModelId: modelId,
            // W5136 (Fay, 2026-12-13): RAW values only — defaults are applied by
            // _finalizeRecord() AFTER the alias merge. Applying them here (the W5135 bug)
            // turned an unset field into its placeholder, which _mergeAlias() then treated
            // as real data and refused to let the alias fill.
            label: modelData.label,
            family: modelData.family,
            categories: modelData.categories,
            chatRole: modelData.chatRole,
            capabilities: modelData.capabilities,
            uiPlacement: modelData.uiPlacement,
            strengths: modelData.strengths,
            advice: modelData.advice,
            riskFlags: modelData.riskFlags,
            limits: {
              contextWindow: modelData.contextWindow,
              maxOutput: modelData.maxOutput,
              costIn: modelData.costIn,
              costOut: modelData.costOut,
              costTier: modelData.costTier,
            },
            discoveredAt: null,
            discoverySource: "json-registry",
          },
          isCanonicalBlock,
        );
      }
    }

    for (const [k, v] of _provMeta) providers[k] = { label: v.label };
    const models = [..._byKey.values()].map((v) => _finalizeRecord(v.record));

    return {
      schemaVersion: data._meta?.schemaVersion || 2,
      updatedAt: data._meta?.updatedAt || new Date().toISOString(),
      providers,
      models,
    };
  } catch (e) {
    console.error("[ModelCapabilityRegistry] Failed to load JSON registry:", e.message);
    return null; // Fall back to DEFAULT_MODEL_REGISTRY
  }
}

class ModelCapabilityRegistry {
  constructor(initialData = null) {
    // ── SOURCE OF TRUTH: ai-model-registry.json ──
    // The JSON registry is the SINGLE source of truth (Boss directive).
    // Falls back to DEFAULT_MODEL_REGISTRY only if JSON is missing/corrupt.
    if (!initialData) {
      initialData = _loadJsonRegistry();
    }
    const source = initialData || DEFAULT_MODEL_REGISTRY;
    this.registry = {
      schemaVersion: source.schemaVersion || 1,
      updatedAt: source.updatedAt || new Date().toISOString(),
      providers: source.providers || {},
      models: (source.models || []).map((model) => makeModelRecord(model)),
    };
  }

  getAllModels() {
    return [...this.registry.models];
  }

  getModelsByProvider(provider) {
    const normalized = normalizeProvider(provider);
    return this.registry.models.filter((m) => m.provider === normalized);
  }

  getModel(provider, providerModelId) {
    const normalized = normalizeProvider(provider);
    return this.registry.models.find((m) => m.provider === normalized && m.providerModelId === providerModelId) || null;
  }

  getChatModels() {
    return this.registry.models.filter((m) => m.uiPlacement?.mainApiSelectable);
  }
  getImageGenerationModels() {
    return this.registry.models.filter((m) => m.uiPlacement?.imageGenSelectable);
  }
  getVideoGenerationModels() {
    return this.registry.models.filter((m) => m.uiPlacement?.videoGenSelectable);
  }
  getVisionModels() {
    return this.registry.models.filter((m) => m.uiPlacement?.visionSelectable);
  }

  classifyProviderModel(provider, providerModelId) {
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
      reasoning: false,
      writing: false,
      coding: false,
      visionChat: false,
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

    const isImageGen =
      id.includes("image") ||
      id.includes("dall-e") ||
      id.includes("flux") ||
      id.includes("imagen") ||
      id.includes("grok-imagine");
    const isVideoGen =
      id.includes("video") ||
      id.includes("sora") ||
      id.includes("veo") ||
      id.includes("gen-4") ||
      id.includes("runway");
    const isAudioModel =
      id.includes("audio") ||
      id.includes("speech") ||
      id.includes("tts") ||
      id.includes("whisper") ||
      id.includes("transcribe");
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
      advice.summary = "Dedicated image generation model.";
      advice.recommendedFor = ["Image generation"];
      advice.avoidFor = ["Normal chat"];
      advice.userHint = "Show in image generation settings only.";
    } else if (isVideoGen) {
      categories = ["video_generation"];
      chatRole = "not-chat";
      capabilities.textIn = true;
      capabilities.videoGeneration = true;
      placement.videoGenSelectable = true;
      strengths.push("video generation");
      advice.summary = "Dedicated video generation model.";
      advice.userHint = "Show in video generation settings only.";
    } else if (isAudioModel) {
      categories = ["audio"];
      chatRole = "not-chat";
      capabilities.audioIn = true;
      capabilities.textIn = true;
      if (id.includes("whisper") || id.includes("transcribe")) placement.sttSelectable = true;
      if (id.includes("tts") || id.includes("speech")) placement.ttsSelectable = true;
      advice.summary = "Dedicated audio/speech model.";
      advice.userHint = "Keep out of normal chat model selection.";
    } else if (isEmbedding || isModeration) {
      categories = ["utility"];
      chatRole = "not-chat";
      advice.summary = "Utility model.";
      advice.userHint = "Hide from normal user-facing model pickers.";
    } else {
      categories = ["chat"];
      placement.mainApiSelectable = true;
      capabilities.textIn = true;
      capabilities.reasoning = true;
      capabilities.writing = true;
      capabilities.coding = true;
      capabilities.toolCalling = normalizedProvider !== "google";
      strengths.push("general chat");
      advice.summary = "General chat/reasoning model.";
      advice.recommendedFor = ["General chat", "Reasoning", "Writing"];
      advice.userHint = "Suitable for the main API chat section.";
      if (["openai", "anthropic", "google", "xai", "mistral"].includes(normalizedProvider)) {
        capabilities.imageIn = true;
        capabilities.visionChat = true;
        placement.visionSelectable = true;
        strengths.push("vision chat");
      }
      if (["anthropic", "google"].includes(normalizedProvider)) capabilities.pdfIn = true;
      if (normalizedProvider === "openai" && /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5/i.test(id)) capabilities.pdfIn = true;
      if (normalizedProvider === "google") {
        capabilities.audioIn = true;
        capabilities.videoIn = true;
      }
      if (normalizedProvider === "google") capabilities.toolCalling = true;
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
      limits: {},
      discoveredAt: new Date().toISOString(),
      discoverySource: "provider-fetch",
    });
  }

  upsertDiscoveredModels(provider, providerModelIds = []) {
    const normalized = normalizeProvider(provider);
    const discovered = providerModelIds.map((modelId) => this.classifyProviderModel(normalized, modelId));
    const preservedBuiltins = this.registry.models.filter(
      (m) => !(m.provider === normalized && m.discoverySource === "provider-fetch"),
    );
    const mergedMap = new Map();
    [...preservedBuiltins, ...discovered].forEach((m) => {
      mergedMap.set(`${m.provider}:${m.providerModelId}`, m);
    });
    this.registry.models = Array.from(mergedMap.values());
    this.registry.updatedAt = new Date().toISOString();
    return this.getModelsByProvider(normalized);
  }

  getUiBuckets() {
    return {
      mainApi: this.getChatModels(),
      imageGeneration: this.getImageGenerationModels(),
      videoGeneration: this.getVideoGenerationModels(),
      vision: this.getVisionModels(),
    };
  }
}

module.exports = { ModelCapabilityRegistry, normalizeProvider };
