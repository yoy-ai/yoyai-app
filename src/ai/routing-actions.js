/**
 * Routing Actions Executor - YOY Asset Extraction Wiring
 * Executes extraction actions suggested by routing engine
 */

const { extractDocumentAsset } = require("./document-extractor");
const { extractAudioAsset } = require("./audio-extractor");
const { extractVideoAsset } = require("./video-extractor");
const { extractSpreadsheetAsset } = require("./spreadsheet-extractor");

async function executeRoutingActions(asset, actions = [], options = {}) {
  const results = {};

  for (const action of actions) {
    switch (action) {
      case "extract-pdf-text-before-send":
      case "extract-document-text-before-send":
      case "extract-structured-content-before-send":
        if (asset.assetType === "pdf" || asset.assetType === "document") {
          const extraction = await extractDocumentAsset(asset, { maxChars: options.maxDocumentChars || 4000 });
          results.document = {
            action,
            status: extraction.status,
            text: extraction.text,
            truncated: extraction.truncated,
          };
        }
        break;

      case "extract-audio-transcript":
        if (asset.assetType === "audio") {
          const extraction = await extractAudioAsset(asset, {
            maxFileSizeBytes: options.maxAudioFileSizeBytes || 25 * 1024 * 1024,
          });
          results.audio = {
            action,
            status: extraction.status,
            transcript: extraction.transcript,
            truncated: extraction.truncated,
          };
        }
        break;

      case "extract-video-transcript":
      case "extract-video-keyframes":
        if (asset.assetType === "video") {
          const extraction = await extractVideoAsset(asset, {
            maxFileSizeBytes: options.maxVideoFileSizeBytes || 100 * 1024 * 1024,
          });
          results.video = {
            action,
            status: extraction.status,
            transcript: extraction.transcript,
            frames: extraction.frames,
            truncated: extraction.truncated,
          };
        }
        break;

      case "extract-spreadsheet-data":
        if (asset.assetType === "spreadsheet") {
          const extraction = await extractSpreadsheetAsset(asset, { maxChars: options.maxSpreadsheetChars || 4000 });
          results.spreadsheet = {
            action,
            status: extraction.status,
            text: extraction.text,
            structured: extraction.structured,
            truncated: extraction.truncated,
          };
        }
        break;

      case "compress-image-before-send":
        results.image = {
          action,
          status: "pending",
          note: "Image compression would be applied here - requires actual compression implementation",
        };
        break;

      case "render-pdf-to-image-for-vision":
      case "disable-file-tools-for-vision-pdf":
      case "analyze-vision-pdf-directly":
        results.image = {
          action,
          status: "ready",
          note: "Image-heavy PDF is being handled through rendered-image vision path only",
        };
        break;

      case "extract-image-description-before-send":
        results.image = {
          action,
          status: "pending",
          note: "OCR/caption extraction would be applied here - requires vision OCR implementation",
        };
        break;

      default:
        results[action] = {
          action,
          status: "skipped",
          reason: "unknown action",
        };
    }
  }

  return results;
}

module.exports = {
  executeRoutingActions,
};
