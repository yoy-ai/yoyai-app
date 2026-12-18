/**
 * PM dispatch — routing-action execution block (v1.5.103 extractions).
 * Extracted verbatim from relay-pm-dispatch.js _pmDispatchPipeline zone
 * (AME C462 knife-7). ZERO transforms: the block reads only its params
 * (routePlan, normalizedAttachments) and mutates asset.extraction in
 * place — pure side-effect, zero write-backs to zone locals, zero
 * this/relay bindings. Params mirror the zone's live bindings.
 */
"use strict";

const logger = require("../runtime/logger");
const { executeRoutingActions } = require("../ai/routing-actions");

async function executeDispatchRoutingActions({ routePlan, normalizedAttachments }) {
// v1.5.103: Execute routing actions (extractions) if needed
const allActions = routePlan.assetRoutes.flatMap((r) => r.actions || []);
const uniqueActions = [...new Set(allActions)];
if (uniqueActions.length > 0) {
  logger.debug("[RoutingActions] Executing: " + uniqueActions.join(", "));
  for (const asset of normalizedAttachments) {
    const assetActions = routePlan.assetRoutes.find((r) => r.assetId === asset.id)?.actions || [];
    if (assetActions.length > 0) {
      const actionResults = await executeRoutingActions(asset, assetActions);
      if (actionResults.document?.text) {
        asset.extraction.text = actionResults.document.text;
        asset.extraction.status = actionResults.document.status;
      }
      if (actionResults.audio?.transcript) {
        asset.extraction.transcript = actionResults.audio.transcript;
        asset.extraction.status = actionResults.audio.status;
      }
      if (actionResults.video?.transcript) {
        asset.extraction.transcript = actionResults.video.transcript;
        asset.extraction.frames = actionResults.video.frames;
        asset.extraction.status = actionResults.video.status;
      }
      if (actionResults.spreadsheet?.text) {
        asset.extraction.text = actionResults.spreadsheet.text;
        asset.extraction.structured = actionResults.spreadsheet.structured;
        asset.extraction.status = actionResults.spreadsheet.status;
      }
    }
  }
}
}

module.exports = { executeDispatchRoutingActions };
