const { normalizeAttachments } = require("./asset-normalizer");

// Single owner of type dispatch: adding a type = one table row + one handler.
const ROUTERS = {
  image: "_routeImage",
  pdf: "_routePdf",
  document: "_routeDocument",
  video: "_routeVideo",
  audio: "_routeAudio",
  spreadsheet: "_routeSpreadsheet",
};

class RoutingEngine {
  constructor(options = {}) {
    this.registry = options.registry;
  }

  async routeRequest(input = {}) {
    const provider = input.provider || "unknown";
    const model = input.model || "default";
    const attachments = Array.isArray(input.attachments) ? input.attachments : [];
    const registryModel = input.registryModel || null;
    const capabilities = registryModel?.capabilities || {};

    const attachmentsAlreadyNormalized = attachments.every(
      (att) => att && typeof att === "object" && "assetType" in att && "transport" in att,
    );
    // normalizeAttachments is async — must await to get array (not Promise)
    const normalizedAssets = attachmentsAlreadyNormalized ? attachments : await normalizeAttachments(attachments);
    const assetRoutes = normalizedAssets.map((asset) => this.routeAttachment(asset, { provider, model, capabilities }));

    const overallMode = this.resolveOverallMode(assetRoutes);
    const warnings = assetRoutes.flatMap((r) => r.warnings || []);
    const actions = assetRoutes.flatMap((r) => r.actions || []);

    const attachmentContext = {
      hasAttachments: normalizedAssets.length > 0,
      attachmentOnly: normalizedAssets.length > 0 && !String(input.text || "").trim(),
      count: normalizedAssets.length,
      assets: normalizedAssets.map((asset) => ({
        id: asset.id || null,
        name: asset.name || null,
        assetType: asset.assetType || "generic_file",
        extractionStatus: asset.extraction?.status || "unknown",
        extractionReason: asset.extraction?.reason || null,
      })),
    };

    return {
      provider,
      model,
      overallMode,
      normalizedAssets,
      assetRoutes,
      attachmentContext,
      warnings: Array.from(new Set(warnings)),
      actions: Array.from(new Set(actions)),
    };
  }

  routeAttachment(asset = {}, context = {}) {
    const rc = this._routeContext(asset, context);
    return this[ROUTERS[rc.type] || "_routeGenericFile"](asset, rc);
  }

  _routeContext(asset, context = {}) {
    const type = String(asset.assetType || asset.type || "generic_file").toLowerCase();
    const transport = asset.transport || {};
    const url = String(transport.url || asset.url || "");
    const inferredBytes =
      Number(asset.sizeBytes || asset.size || 0) || (url.startsWith("data:") ? Math.ceil(url.length * 0.75) : 0);
    return {
      type,
      inferredBytes,
      capabilities: context.capabilities || {},
      extraction: asset.extraction || {},
    };
  }

  _result(asset, type, mode, reason, warnings, actions) {
    return { assetId: asset.id, assetType: type, mode, reason, warnings, actions };
  }

  _routeImage(asset, rc) {
    const vision = rc.capabilities.imageIn === true || rc.capabilities.visionChat === true;
    if (vision && rc.inferredBytes <= 50000) {
      return this._result(asset, rc.type, "raw", "vision-capable model with safe image payload", [], []);
    }
    return this._result(
      asset,
      rc.type,
      vision ? "hybrid" : "extract",
      vision ? "image should be compressed/normalized before send" : "model lacks direct vision support",
      vision ? ["image payload should be reduced before raw vision send"] : ["image needs text/ocr-style fallback"],
      vision ? ["compress-image-before-send"] : ["extract-image-description-before-send"],
    );
  }

  _routePdf(asset, rc) {
    const vision = rc.capabilities.imageIn === true || rc.capabilities.visionChat === true;
    const direct = rc.capabilities.pdfIn === true && rc.inferredBytes > 0 && rc.inferredBytes <= 350000;
    const ready = rc.extraction.status === "ready";
    // FIX: image-heavy pdfs with a ready visionCandidate go down the vision path;
    // otherwise prefer hybrid/vision over extract-first when the model is AI-capable.
    if (rc.extraction.status === "image-heavy" && rc.extraction.visionCandidate?.status === "ready") {
      return this._result(
        asset,
        rc.type,
        vision ? "hybrid" : "extract",
        vision
          ? "image-heavy pdf is vision-only: render to image and answer directly from visual input"
          : "image-heavy pdf detected but model lacks direct vision support, so fallback extraction is required",
        vision
          ? ["pdf is image-heavy; YOY must use rendered-image vision path only and must not ask OCR permission"]
          : ["pdf is image-heavy but provider lacks direct vision support"],
        vision
          ? [
              "render-pdf-to-image-for-vision",
              "compress-image-before-send",
              "disable-file-tools-for-vision-pdf",
              "analyze-vision-pdf-directly",
            ]
          : ["extract-pdf-text-before-send"],
      );
    }
    if (vision || direct) {
      const needsText = !ready && rc.extraction.status !== "image-heavy";
      return this._result(
        asset,
        rc.type,
        vision ? "hybrid" : "extract",
        ready
          ? "attached pdf should be treated as AI-ready input with extracted text as backup context"
          : "attached pdf prefers AI-ready hybrid handling, extract-only as fallback",
        ready
          ? ["pdf extracted text kept as backup context while YOY prefers direct AI-ready handling"]
          : ["pdf extraction not ready - using hybrid/vision path preferred over extract-first"],
        needsText ? ["extract-pdf-text-before-send"] : [],
      );
    }
    return this._result(
      asset,
      rc.type,
      "extract",
      ready
        ? "pdf extracted text is available for prompt-safe document reasoning"
        : "pdf should default to extract-first routing when no AI-ready pdf/vision path exists",
      ready ? [] : ["pdf extraction not ready yet; fallback document placeholder required"],
      ["extract-pdf-text-before-send"],
    );
  }

  _routeDocument(asset, rc) {
    const ready = rc.extraction.status === "ready";
    return this._result(
      asset,
      rc.type,
      "extract",
      ready
        ? "document extracted text is available for structured reasoning"
        : "docx/doc files should default to extract-first routing",
      ready ? [] : ["document extraction not ready yet; fallback document placeholder required"],
      ["extract-document-text-before-send"],
    );
  }

  _routeVideo(asset, rc) {
    const hybrid = rc.capabilities.videoIn === true;
    return this._result(
      asset,
      rc.type,
      hybrid ? "hybrid" : "extract",
      hybrid ? "prefer transcript + keyframes over blind raw video send" : "model lacks safe direct video support",
      ["video should not be sent raw by default"],
      ["extract-video-transcript", "extract-video-keyframes"],
    );
  }

  _routeAudio(asset, rc) {
    const hybrid = rc.capabilities.audioIn === true;
    return this._result(
      asset,
      rc.type,
      hybrid ? "hybrid" : "extract",
      hybrid ? "prefer transcript-first audio handling" : "model lacks safe direct audio support",
      ["audio should usually be transcribed before reasoning"],
      ["extract-audio-transcript"],
    );
  }

  _routeSpreadsheet(asset, rc) {
    return this._result(
      asset,
      rc.type,
      "extract",
      "spreadsheets should be parsed as data, not sent raw",
      ["spreadsheet data should be structured before prompt inclusion"],
      ["extract-spreadsheet-data"],
    );
  }

  _routeGenericFile(asset, rc) {
    return this._result(
      asset,
      rc.type,
      "extract",
      "documents and generic files should default to extract/hybrid routing first",
      ["file should not be treated as blind raw prompt payload"],
      ["extract-structured-content-before-send"],
    );
  }

  resolveOverallMode(assetRoutes = []) {
    if (!Array.isArray(assetRoutes) || assetRoutes.length === 0) return "text-only";

    const hasPdfVisionHybrid = assetRoutes.some(
      (r) =>
        r &&
        r.assetType === "pdf" &&
        r.mode === "hybrid" &&
        Array.isArray(r.actions) &&
        r.actions.includes("render-pdf-to-image-for-vision"),
    );
    if (hasPdfVisionHybrid) return "hybrid";

    if (assetRoutes.some((r) => r.mode === "extract")) return "extract";
    if (assetRoutes.some((r) => r.mode === "hybrid")) return "hybrid";
    return "raw";
  }
}

module.exports = {
  RoutingEngine,
};
