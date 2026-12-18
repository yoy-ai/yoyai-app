/**
 * relay-helpers.js — Top-level utility functions extracted from relay.js
 *
 * Contains image preprocessing, asset type inference, attachment grounding,
 * follow-up asset memory, and relay user content builder.
 */

const {
  preprocessImage,
  inferRelayAssetType,
  buildAssetHandleSnapshot,
} = require("./relay-asset-helpers");

const {
  buildFollowUpAssetMemoryLine,
  detectDocumentFollowUpIntent,
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
  buildAttachmentGroundingDirective,
  buildRehydratedAttachmentsForFollowUp,
} = require("./relay-followup-assets");

const { buildRelayUserContent } = require("./relay-user-content");

module.exports = {
  preprocessImage,
  inferRelayAssetType,
  buildAssetHandleSnapshot,
  buildFollowUpAssetMemoryLine,
  detectDocumentFollowUpIntent,
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
  buildAttachmentGroundingDirective,
  buildRehydratedAttachmentsForFollowUp,
  buildRelayUserContent,
};
