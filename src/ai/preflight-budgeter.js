// Audio/video share one mechanism; this table is the single owner of their cost/risk constants.
const MEDIA_TOKEN_RULES = {
  audio: {
    extract: 600,
    raw: 900,
    warnKey: "audioWarnBytes",
    risk: "audio-needs-routing",
    largeRisk: "audio-large-payload",
  },
  video: {
    extract: 1200,
    raw: 2200,
    warnKey: "videoWarnBytes",
    risk: "video-needs-routing",
    largeRisk: "video-large-payload",
  },
};

// [debt 2249] Single owner of the finding COPY. Each reason code used to carry its
// own prose at the push site, so the same push-message/push-action/push-reason triad
// was written out ten times inside buildPreflight. Reason -> text lives here once;
// the triad lives in note().
const FINDING_MESSAGES = {
  "payload-byte-hard-limit": "estimated inline asset payload is too large for safe prompt assembly",
  "oversized-inline-image": "inline images are still large after preprocessing",
  "extract-route-present": "one or more assets require extract-first handling",
  "hybrid-route-present": "one or more assets require hybrid routing for safety",
  "model-risk-flag-lower-tpm": "selected model has lower TPM headroom than a primary chat default",
  "model-risk-flag-no-direct-vision": "selected model should not receive raw image payloads",
  "context-hard-limit": "estimated request is too close to model context window",
  "context-warning-limit": "estimated request is heavy relative to context window",
  "tpm-hard-limit": "estimated request exceeds provider TPM budget",
  "tpm-warning-limit": "estimated request is close to provider TPM budget",
};

// [debt 2249] Single owner of the attachmentSummary.risks -> (warning, action, reason)
// mapping table. Lifted verbatim out of buildPreflight's body, which is why
// buildPreflight drops under the sonarjs/cognitive-complexity ceiling: the loop plus
// its 7 nested branches now live here once instead of inflating the caller.
function collectAttachmentRiskFindings(risks, warnings, actions, reasons) {
  for (const risk of risks) {
    if (risk === "video-needs-routing") actions.push("route-video-as-transcript-keyframes");
    if (risk === "audio-needs-routing") actions.push("route-audio-as-transcript");
    if (risk === "document-needs-routing" || risk === "pdf-needs-extraction")
      actions.push("route-document-as-extract-or-hybrid");
    if (risk === "document-extraction-ready" || risk === "pdf-extraction-ready") reasons.push(risk);
    if (risk === "document-large-payload") {
      warnings.push("document payload is large and should not be sent raw");
      actions.push("chunk-or-extract-document");
    }
    if (risk === "audio-large-payload") {
      warnings.push("audio payload is large and should be transcript-first");
      actions.push("transcribe-audio-before-send");
    }
    if (risk === "video-large-payload") {
      warnings.push("video payload is large and should be keyframe/transcript-first");
      actions.push("extract-video-before-send");
    }
  }
}

class PreflightBudgeter {
  constructor(options = {}) {
    this.defaultConfig = {
      reserveOutputTokens: options.reserveOutputTokens || 4000,
      defaultContextWindow: options.defaultContextWindow || 32000,
      defaultTpm: options.defaultTpm || 30000,
      imageDetailLowTokens: options.imageDetailLowTokens || 85,
      imageDetailHighTokens: options.imageDetailHighTokens || 512,
      largeInlineImageThresholdBytes: options.largeInlineImageThresholdBytes || 50000,
      warningUtilizationRatio: options.warningUtilizationRatio || 0.7,
      hardUtilizationRatio: options.hardUtilizationRatio || 0.9,
      blockInlinePayloadBytes: options.blockInlinePayloadBytes || 8 * 1024 * 1024,
      documentWarnBytes: options.documentWarnBytes || 2 * 1024 * 1024,
      audioWarnBytes: options.audioWarnBytes || 5 * 1024 * 1024,
      videoWarnBytes: options.videoWarnBytes || 8 * 1024 * 1024,
      extractedDocumentBaseTokens: options.extractedDocumentBaseTokens || 400,
      extractedDocumentTokenDivisor: options.extractedDocumentTokenDivisor || 4,
    };
  }

  // [R09] CJK-aware token estimation — live-calibrated 2026-10-08 against real
  // glm-5.3-flash usage.prompt_tokens (canto 354/390, english 124/624, mixed 210/561):
  // CJK ≈ 1.1 chars/token, Latin ≈ 5.0. A flat /4 underestimates CJK by 3.6×
  // CJK context by ~3x → preflight green-lights requests that overflow the
  // model window (the "context_length_exceeded, turn died" bug class).
  estimateTextTokens(text) {
    // [C949 2026-11-12] Delegate to the single script-weights source of truth
    // (adds Hangul/Thai/Brahmic dense + Arabic/Hebrew/Cyrillic/Greek wide
    // coverage; Latin/CJK calibration byte-identical to the R09 pins above).
    return require("../runtime/ame/script-weights").estimateTextTokens(text);
  }

  estimateAttachmentBudget(attachments = [], options = {}) {
    const detail = options.imageDetail || "low";
    const imageTokenCost =
      detail === "high" ? this.defaultConfig.imageDetailHighTokens : this.defaultConfig.imageDetailLowTokens;
    const routePlan = options.routePlan || null;
    const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
    // routePlan.normalizedAssets is authoritative when present; otherwise fall
    // back to raw attachments (good enough for token estimation).
    const normalizedAssets = Array.isArray(routePlan?.normalizedAssets)
      ? routePlan.normalizedAssets
      : Array.isArray(attachments)
        ? attachments
        : [];

    const routeByAssetId = new Map();
    for (const route of assetRoutes) if (route?.assetId) routeByAssetId.set(route.assetId, route);

    const summary = {
      count: normalizedAssets.length,
      estimatedTokens: 0,
      totalBytes: 0,
      images: 0,
      audio: 0,
      video: 0,
      documents: 0,
      oversizedInlineImages: 0,
      extractedDocumentsReady: 0,
      routeModes: { raw: 0, hybrid: 0, extract: 0, textOnly: 0 },
      risks: [],
    };

    const defaultRouteMode = normalizedAssets.length > 0 ? "raw" : "text-only";
    for (const att of normalizedAssets) {
      const type = String(att?.assetType || "").toLowerCase();
      const inferredBytes = this._inferAssetBytes(att);
      const routeMode = routeByAssetId.get(att.id)?.mode || defaultRouteMode;
      summary.totalBytes += inferredBytes;

      if (routeMode === "raw") summary.routeModes.raw += 1;
      else if (routeMode === "hybrid") summary.routeModes.hybrid += 1;
      else if (routeMode === "extract") summary.routeModes.extract += 1;
      else summary.routeModes.textOnly += 1;

      if (type === "image") this._estimateImageAsset(summary, inferredBytes, routeMode, imageTokenCost);
      else if (MEDIA_TOKEN_RULES[type]) this._estimateMediaAsset(summary, type, inferredBytes, routeMode);
      else this._estimateDocumentAsset(summary, att, type, inferredBytes, routeMode);
    }

    return summary;
  }

  // ── per-type estimators: one owner per asset class, constants preserved ──

  _inferAssetBytes(att) {
    const sizeBytes = Number(att?.sizeBytes || 0);
    if (sizeBytes) return sizeBytes;
    const url = String(att?.transport?.url || att?.url || "");
    return url.startsWith("data:") ? Math.ceil(url.length * 0.75) : 0;
  }

  _estimateImageAsset(summary, inferredBytes, routeMode, imageTokenCost) {
    summary.images += 1;
    if (routeMode === "extract") {
      summary.estimatedTokens += 40;
      summary.risks.push("image-extract-fallback");
    } else if (routeMode === "hybrid") {
      summary.estimatedTokens += Math.ceil(imageTokenCost * 0.6);
      summary.risks.push("image-hybrid-route");
    } else {
      summary.estimatedTokens += imageTokenCost;
    }
    if (inferredBytes > this.defaultConfig.largeInlineImageThresholdBytes) {
      summary.oversizedInlineImages += 1;
      summary.risks.push("oversized-inline-image");
    }
  }

  _estimateMediaAsset(summary, type, inferredBytes, routeMode) {
    const r = MEDIA_TOKEN_RULES[type];
    summary[type] += 1;
    summary.estimatedTokens += routeMode === "extract" ? r.extract : r.raw;
    summary.risks.push(r.risk);
    if (inferredBytes > this.defaultConfig[r.warnKey]) summary.risks.push(r.largeRisk);
  }

  _estimateDocumentAsset(summary, att, type, inferredBytes, routeMode) {
    summary.documents += 1;
    const extractedText = String(att?.extraction?.text || "");
    if (extractedText) {
      summary.extractedDocumentsReady += 1;
      summary.estimatedTokens += Math.min(
        this.defaultConfig.extractedDocumentBaseTokens +
          Math.ceil(extractedText.length / this.defaultConfig.extractedDocumentTokenDivisor),
        routeMode === "extract" ? 1400 : 2200,
      );
      summary.risks.push(type === "pdf" ? "pdf-extraction-ready" : "document-extraction-ready");
    } else {
      summary.estimatedTokens += routeMode === "extract" ? 700 : 1400;
      summary.risks.push(type === "pdf" ? "pdf-needs-extraction" : "document-needs-routing");
    }
    if (inferredBytes > this.defaultConfig.documentWarnBytes) summary.risks.push("document-large-payload");
  }

  buildPreflight(input = {}) {
    const provider = input.provider || "unknown";
    const model = input.model || "default";
    const contextWindow = Number(input.contextWindow || this.defaultConfig.defaultContextWindow);
    // 2026-10-19 Charles: TPM hard-block ONLY on an EXPLICIT registry tpmHint.
    // Registry models carry no limits.tpmHint → the old `input.tpmHint || defaultTpm`
    // fabricated a 30K TPM for EVERY provider and hard-blocked legitimate large
    // requests (Brian: 38K/91K-token requests blocked at tpm=126%/303% while the
    // real providers have far higher limits). Unknown limit ≠ small limit.
    const _explicitTpmHint = Number(input.tpmHint || 0);
    const tpmHint = _explicitTpmHint > 0 ? _explicitTpmHint : 0;
    const reserveOutputTokens = Number(input.reserveOutputTokens || this.defaultConfig.reserveOutputTokens);
    const routePlan = input.routePlan || null;
    const registryModel = input.registryModel || null;

    const systemPromptTokens = this.estimateTextTokens(input.systemPrompt || "");
    const conversationTokens = this.estimateTextTokens(input.conversationText || "");
    const userTextTokens = this.estimateTextTokens(input.userText || "");
    const toolTokens = this.estimateTextTokens(input.toolSchemaText || "");
    const memoryTokens = this.estimateTextTokens(input.memoryText || "");
    const attachmentSummary = this.estimateAttachmentBudget(input.attachments || [], { ...input, routePlan });

    const estimatedInputTokens =
      systemPromptTokens +
      conversationTokens +
      userTextTokens +
      toolTokens +
      memoryTokens +
      attachmentSummary.estimatedTokens;

    const estimatedTotalRequestTokens = estimatedInputTokens + reserveOutputTokens;
    const contextUtilization = contextWindow > 0 ? estimatedTotalRequestTokens / contextWindow : 1;
    const tpmUtilization = tpmHint > 0 ? estimatedTotalRequestTokens / tpmHint : 0;

    const warnings = [];
    const blockers = [];
    const actions = [];
    const reasons = [];
    // The one place a finding becomes (message, action, reason) pushes.
    const note = (bucket, reason, action) => {
      bucket.push(FINDING_MESSAGES[reason]);
      if (action) actions.push(action);
      reasons.push(reason);
    };

    if (attachmentSummary.totalBytes >= this.defaultConfig.blockInlinePayloadBytes)
      note(blockers, "payload-byte-hard-limit", "extract-large-assets-before-send");
    if (attachmentSummary.oversizedInlineImages > 0)
      note(warnings, "oversized-inline-image", "compress-or-extract-images");
    if (attachmentSummary.routeModes.extract > 0) note(warnings, "extract-route-present");
    if (attachmentSummary.routeModes.hybrid > 0) note(warnings, "hybrid-route-present");

    collectAttachmentRiskFindings(attachmentSummary.risks, warnings, actions, reasons);

    const riskFlags = Array.isArray(registryModel?.riskFlags) ? registryModel.riskFlags : [];
    if (riskFlags.includes("lower-tpm-than-primary-chat"))
      note(warnings, "model-risk-flag-lower-tpm", "prefer-safer-model-or-smaller-payload");
    if (riskFlags.includes("no-direct-vision") && attachmentSummary.images > 0)
      note(warnings, "model-risk-flag-no-direct-vision", "extract-images-before-send");

    if (contextUtilization >= this.defaultConfig.hardUtilizationRatio)
      note(blockers, "context-hard-limit", "shrink-before-send");
    else if (contextUtilization >= this.defaultConfig.warningUtilizationRatio)
      note(warnings, "context-warning-limit", "consider-shrinking-before-send");

    if (tpmUtilization >= 1) note(blockers, "tpm-hard-limit", "switch-model-or-reduce-payload");
    else if (tpmUtilization >= 0.8) note(warnings, "tpm-warning-limit", "prefer-safer-model-or-smaller-payload");

    let decision = "allow";
    if (blockers.length > 0) decision = "block";
    else if (actions.length > 0 || warnings.length > 0) decision = "warn";

    return {
      provider,
      model,
      decision,
      warnings: Array.from(new Set(warnings)),
      blockers: Array.from(new Set(blockers)),
      actions: Array.from(new Set(actions)),
      reasons: Array.from(new Set(reasons)),
      estimates: {
        systemPromptTokens,
        conversationTokens,
        userTextTokens,
        toolTokens,
        memoryTokens,
        attachmentTokens: attachmentSummary.estimatedTokens,
        attachmentBytes: attachmentSummary.totalBytes,
        estimatedInputTokens,
        reserveOutputTokens,
        estimatedTotalRequestTokens,
        contextWindow,
        tpmHint,
        contextUtilization,
        tpmUtilization,
      },
      attachmentSummary,
    };
  }
}

module.exports = {
  PreflightBudgeter,
};
