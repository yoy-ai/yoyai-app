// ─────────────────────────────────────────────────────────────────────────────
// YOY Model Resolver
//
// Resolves model IDs for the Smart Router using the UNIFIED AI Model Registry.
// Falls back to ModelCapabilityRegistry for runtime-discovered models only.
//
// Consumers: relay.js (Smart Router routing decisions), main.js (model discovery)
// ─────────────────────────────────────────────────────────────────────────────

const { ModelCapabilityRegistry, normalizeProvider } = require("./model-capability-registry");
const regLoader = require("./registry-loader");

class ModelResolver {
  constructor(options = {}) {
    this.registry = options.registry || new ModelCapabilityRegistry();
  }

  /**
   * Look up a model — tries unified registry first, then capability registry
   */
  _lookupModel(provider, modelId) {
    const normalized = normalizeProvider(provider);
    // Layer 1: Unified registry (ai-model-registry.json — single source of truth)
    const unified = regLoader.getModel(normalized, modelId);
    if (unified) {
      // Map unified registry format to capability registry format for compatibility
      return {
        providerModelId: unified.modelId,
        label: unified.label,
        provider: unified.provider,
        family: unified.family,
        categories: unified.categories,
        chatRole: unified.chatRole,
        uiPlacement: unified.uiPlacement,
        limits: {
          contextWindow: unified.contextWindow,
          maxOutput: unified.maxOutput,
        },
        capabilities: unified.capabilities,
        costTier: unified.costTier,
        costIn: unified.costIn,
        costOut: unified.costOut,
        endpoint: unified.endpoint,
        strengths: unified.strengths,
        advice: unified.advice,
        riskFlags: unified.riskFlags,
      };
    }
    // Layer 2: Capability registry (runtime-discovered models from API probing)
    return this.registry.getModel(normalized, modelId);
  }

  /**
   * Get all models for a provider — merges unified + discovered
   */
  _getProviderModels(provider) {
    const normalized = normalizeProvider(provider);

    // Unified registry models (authoritative)
    const unified = regLoader.getModelsByProvider(normalized).map((m) => ({
      providerModelId: m.modelId,
      label: m.label,
      provider: m.provider,
      family: m.family,
      categories: m.categories,
      chatRole: m.chatRole,
      uiPlacement: m.uiPlacement,
      limits: { contextWindow: m.contextWindow, maxOutput: m.maxOutput },
      capabilities: m.capabilities,
      costTier: m.costTier,
      costIn: m.costIn,
      costOut: m.costOut,
      endpoint: m.endpoint,
      strengths: m.strengths,
      advice: m.advice,
    }));

    // Runtime-discovered models (from API probing — not in static registry)
    const discovered = this.registry
      .getModelsByProvider(normalized)
      .filter((dm) => !unified.find((um) => um.providerModelId === dm.providerModelId));

    return [...unified, ...discovered];
  }

  getPrimaryChatModelForProvider(provider) {
    const normalized = normalizeProvider(provider);
    const providerModels = this._getProviderModels(normalized);
    const chatSelectable = providerModels.filter((m) => m.uiPlacement?.mainApiSelectable);

    const primary =
      chatSelectable.find((m) => m.chatRole === "primary") ||
      chatSelectable.find((m) => m.chatRole === "fast") ||
      chatSelectable[0];
    return primary || null;
  }

  resolveMainChatModel({ provider, requestedModelId, availableProviderModelIds = [] }) {
    const normalized = normalizeProvider(provider);

    // Gateway providers (LM Studio, custom) act as model proxies
    const GATEWAY_PROVIDERS = new Set(["lmstudio", "custom"]);
    const GATEWAY_DEFAULTS = { lmstudio: "default", custom: "default" };
    if (GATEWAY_PROVIDERS.has(normalized)) {
      const resolvedId = requestedModelId || GATEWAY_DEFAULTS[normalized] || "default";
      return {
        ok: true,
        provider: normalized,
        requestedModelId: requestedModelId || null,
        resolvedModelId: resolvedId,
        resolvedModel: { providerModelId: resolvedId, label: resolvedId, uiPlacement: { mainApiSelectable: true } },
        reason: requestedModelId ? "gateway-passthrough" : "gateway-default",
        userMessage: requestedModelId
          ? `${requestedModelId} passed through gateway provider.`
          : `Using default gateway model: ${resolvedId}`,
      };
    }

    const providerModels = this._getProviderModels(normalized);
    const mainSelectable = providerModels.filter((m) => m.uiPlacement?.mainApiSelectable);

    if (requestedModelId) {
      const requested =
        providerModels.find((m) => m.providerModelId === requestedModelId) ||
        this._lookupModel(normalized, requestedModelId);

      if (requested) {
        if (!requested.uiPlacement?.mainApiSelectable) {
          return {
            ok: false,
            provider: normalized,
            requestedModelId,
            resolvedModelId: null,
            reason: "requested-model-not-chat-selectable",
            userMessage: `${requested.label} is not a normal chat/reasoning model, so YOY should not place it in the main API chat selector.`,
          };
        }

        if (requested.riskFlags?.includes("lower-tpm-than-primary-chat")) {
          const fallback = this.getPrimaryChatModelForProvider(normalized);
          if (fallback && fallback.providerModelId !== requested.providerModelId) {
            return {
              ok: true,
              provider: normalized,
              requestedModelId,
              resolvedModelId: fallback.providerModelId,
              resolvedModel: fallback,
              reason: "requested-model-risk-redirected-to-primary-chat",
              userMessage: `${requested.label} is a specialized long-context model. YOY redirected to ${fallback.label} as the safer main chat default.`,
            };
          }
        }

        return {
          ok: true,
          provider: normalized,
          requestedModelId,
          resolvedModelId: requested.providerModelId,
          resolvedModel: requested,
          reason: "exact-requested-main-chat-model",
          userMessage: `${requested.label} selected for main chat.`,
        };
      }
    }

    const fallback =
      mainSelectable.find((m) => m.chatRole === "primary") ||
      mainSelectable[0] ||
      this.getPrimaryChatModelForProvider(normalized);
    if (!fallback) {
      return {
        ok: false,
        provider: normalized,
        requestedModelId: requestedModelId || null,
        resolvedModelId: null,
        reason: "no-chat-model-available-for-provider",
        userMessage: `YOY could not find a valid chat/reasoning model for provider ${normalized}.`,
      };
    }

    return {
      ok: true,
      provider: normalized,
      requestedModelId: requestedModelId || null,
      resolvedModelId: fallback.providerModelId,
      resolvedModel: fallback,
      reason: requestedModelId ? "requested-model-missing-fallback-to-primary-chat" : "default-primary-chat-model",
      userMessage: `${fallback.label} selected as the recommended main chat model.`,
    };
  }

  getSelectableModelsBySurface(surface) {
    // Use unified registry for surface queries
    if (surface === "mainApi") return regLoader.getChatModels();
    if (surface === "imageGeneration") return regLoader.getModelsByCategory("image-gen");
    if (surface === "videoGeneration") return regLoader.getModelsByCategory("video-gen");
    if (surface === "vision") return regLoader.getChatModels().filter((m) => m.capabilities?.visionChat);

    // Fallback to old registry for other surfaces
    const buckets = this.registry.getUiBuckets();
    return buckets[surface] || [];
  }
}

module.exports = {
  ModelResolver,
};
