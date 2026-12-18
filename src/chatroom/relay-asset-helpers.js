// relay-asset-helpers.js
// Asset preprocessing and type inference extracted from relay-helpers.js.

const logger = require("../runtime/logger");

// [2026-12-11 A4 files:image-roundtrip-integrity] Second half of launch-backlog row 65.
//
// Row 65's fix gated preprocessImageClient in the RENDERER (1568px / ~2MB, keep the original bytes, PNG stays
// PNG). It did not gate this function, and every user-attached image on the vision branch passes through here
// (relay-user-content.js buildVisionUserContentParts -> preprocessImage). Until now it resized to 512x512 and
// re-encoded to JPEG 75 UNCONDITIONALLY, so a PNG the renderer had faithfully preserved was still a 512px JPEG
// by the time the model saw it.
//
// Measured under real Electron 34.4.0 (nativeImage present) before this change:
//   PNG  64x64,  192 bytes, tEXt sentinel -> JPEG 781 bytes, sentinel gone
//   JPEG 64x64,  782 bytes               -> JPEG 307 bytes (re-encoded)
//   PNG  2400x1200                        -> JPEG 512x256
// The same ceiling and format rules as the renderer gate apply here, so one attached image is judged the same
// way on both sides of the IPC boundary.
const RELAY_IMG_MAX_DIM = 1568; // beyond this every provider downsamples anyway
const RELAY_IMG_MAX_BYTES = 2_000_000; // ~2MB decoded: past this a screenshot really is too big to ship whole

function imageNeedsOptimising(width, height, byteLength) {
  return width > RELAY_IMG_MAX_DIM || height > RELAY_IMG_MAX_DIM || byteLength > RELAY_IMG_MAX_BYTES;
}

async function preprocessImage(base64Data) {
  try {
    // Extract base64 part if it's a data URL
    const base64Match = base64Data.match(/^data:image\/\w+;base64,(.+)$/);
    const base64 = base64Match ? base64Match[1] : base64Data;
    const buffer = Buffer.from(base64, "base64");
    const srcIsPng = /^data:image\/png/i.test(base64Data);

    // Resize only when genuinely oversized, keep lossless sources lossless — uses nativeImage (not sharp) to avoid libvips conflict
    const { nativeImage } = require("electron");
    let ni = nativeImage.createFromBuffer(buffer);
    const origSize = ni.getSize();
    if (!origSize.width || !origSize.height) return base64Data; // 0x0 decode -> keep original
    // ── THE GATE ──────────────────────────────────────────────────────────────
    // Skip the whole optimiser unless this image genuinely needs it. Everything below used to run for every
    // image, which is how a PNG became a 512px JPEG here even after the renderer had learned to preserve it.
    if (!imageNeedsOptimising(origSize.width, origSize.height, buffer.length)) {
      return base64Data;
    }
    if (origSize.width > RELAY_IMG_MAX_DIM || origSize.height > RELAY_IMG_MAX_DIM) {
      const scale = RELAY_IMG_MAX_DIM / Math.max(origSize.width, origSize.height);
      ni = ni.resize({ width: Math.round(origSize.width * scale), height: Math.round(origSize.height * scale) });
    }
    // A PNG re-encoded as JPEG throws away exactly the small text people attach screenshots to read.
    const outBuf = srcIsPng ? ni.toPNG() : ni.toJPEG(90);
    if (!outBuf || outBuf.length < 8) return base64Data; // failed encode -> keep original
    // Never ship something bigger than what the user attached: prefer the smaller of the two.
    if (outBuf.length >= buffer.length) return base64Data;
    const optimizedBase64 = outBuf.toString("base64");
    const outDataUri = "data:image/" + (srcIsPng ? "png" : "jpeg") + ";base64," + optimizedBase64;
    logger.debug(
      "[ImagePreprocess] Original: " +
        Math.round(base64.length / 1024) +
        "KB → Optimized: " +
        Math.round(optimizedBase64.length / 1024) +
        "KB",
    );
    return outDataUri;
  } catch (e) {
    logger.debug("[ImagePreprocess] Error, using original: " + e.message);
    return base64Data; // Return original if preprocessing fails
  }
}

function inferRelayAssetType(att = {}) {
  const explicitType = String(att.type || "").toLowerCase();
  // accept the `mime` alias too: callers in the wild build attachment objects with
  // { mime } (no mimeType), and the old read-only-mimeType shape classified those
  // as "file" so the follow-up allow-list dropped them with no error (2026-11-24).
  const mime = String(att.mimeType || att.mime || "").toLowerCase();
  const name = String(att.name || att.filename || "").toLowerCase();

  if (explicitType === "image" || mime.startsWith("image/")) return "image";
  if (explicitType === "pdf" || mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  // Spreadsheet branch (2026-11-24). src/ai/asset-normalizer.js already returns
  // "spreadsheet" for these; the unrouted fallback here had no case, so .csv/.xlsx
  // fell through to `return explicitType || "file"` and never reached the follow-up
  // allow-list. Keep it before the doc block: mime checks there are non-overlapping.
  if (
    explicitType === "csv" ||
    explicitType === "xlsx" ||
    explicitType === "xls" ||
    explicitType === "spreadsheet" ||
    mime === "text/csv" ||
    mime === "text/tab-separated-values" ||
    mime.includes("spreadsheetml") ||
    mime.includes("ms-excel") ||
    name.endsWith(".csv") ||
    name.endsWith(".tsv") ||
    name.endsWith(".xlsx") ||
    name.endsWith(".xls") ||
    name.endsWith(".ods")
  )
    return "spreadsheet";
  if (
    explicitType === "doc" ||
    explicitType === "docx" ||
    mime.includes("wordprocessingml") ||
    mime.includes("ms-excel") ||
    mime === "text/plain" ||
    mime === "text/rtf" ||
    mime === "application/rtf" ||
    mime === "text/markdown" ||
    mime === "application/json" ||
    mime === "application/xml" ||
    name.endsWith(".doc") ||
    name.endsWith(".docx") ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".json") ||
    name.endsWith(".xml") ||
    name.endsWith(".log") ||
    name.endsWith(".rtf") ||
    name.endsWith(".html") ||
    name.endsWith(".htm")
  )
    return "document";
  if (explicitType === "video" || mime.startsWith("video/")) return "video";
  if (explicitType === "audio" || mime.startsWith("audio/")) return "audio";
  return explicitType || "file";
}

function buildAssetHandleSnapshot(attachments = [], routePlan = null) {
  const normalizedAssets = Array.isArray(routePlan?.normalizedAssets) ? routePlan.normalizedAssets : [];
  const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
  const routeByAssetId = new Map();
  for (const route of assetRoutes) {
    if (route?.assetId) routeByAssetId.set(route.assetId, route);
  }

  const snapshots = [];
  const seen = new Set();

  for (const asset of normalizedAssets) {
    if (!asset?.id || seen.has(asset.id)) continue;
    seen.add(asset.id);
    const route = routeByAssetId.get(asset.id) || null;
    snapshots.push({
      assetId: asset.id,
      assetType: asset.assetType || "file",
      name: asset.name || asset.display?.label || asset.id,
      mimeType: asset.mimeType || null,
      routeMode: route?.mode || null,
      extractionStatus: asset.extraction?.status || null,
      extractedTextReady: !!asset.extraction?.text,
      extractedTextPreview: asset.extraction?.text ? String(asset.extraction.text).slice(0, 240) : null,
      visionCandidateImage: asset.extraction?.visionCandidate?.image || null,
      source: asset.source || null,
      transport: asset.transport || null,
      timestamp: Date.now(),
    });
  }

  attachments.forEach((att, index) => {
    const inferredType = inferRelayAssetType(att);
    const assetId = att.assetId || att.mediaId || att.id || "attachment_" + (index + 1);
    if (seen.has(assetId)) return;
    seen.add(assetId);
    snapshots.push({
      assetId,
      assetType: inferredType,
      name: att.name || att.filename || inferredType + "-" + (index + 1),
      mimeType: att.mimeType || null,
      routeMode: null,
      extractionStatus: null,
      extractedTextReady: false,
      extractedTextPreview: null,
      source: {
        channel: att.channel || null,
        provider: att.provider || null,
        messageId: att.messageId || null,
      },
      transport: {
        url: att.url || null,
        localPath: att.localPath || att.path || null,
        fileUrl: att.fileUrl || null,
        mediaId: att.mediaId || null,
      },
      timestamp: Date.now(),
    });
  });

  return snapshots;
}

module.exports = { preprocessImage, inferRelayAssetType, buildAssetHandleSnapshot, imageNeedsOptimising };
