/**
 * relay-pm-zone-steps/execute.js — COMPLEXITY BATCH 4, commit 1 (queue row 8.0
 * src/chatroom/pm-run-zone). Attachment-path YAR run carved byte-verbatim from
 * relay-pm-run.js _pmRunZone (L78-196 pre-cut; zone pin r65 G1 covers the
 * concat — sanctioned re-pin in that PR).
 *
 * [BATCH 4 c2 2026-11-17, queue row 7.8 pm-run-zone-c2] the seven mechanisms
 * this carve duplicated with resolve-route.js (security apply, request
 * literal, trim notice, stream-done flush, ACO utilization, thinking
 * delivery) moved to shared.js — single owner; runAttachmentZone keeps only
 * the attachment-lane sequencing + payload shapes (72 -> 8 cognitive
 * complexity, eslint sonarjs @ tip 0d0afb0e8, warning cleared).
 *
 * Documented transforms (family doctrine, precedent r63 fbCtx/r64 knife-7):
 *  - dedent 4->2 (function body depth; precedent ba0783159 dedent 6->4)
 *  - require paths re-relativised for the new subdir
 *  - redundant inner `if (_hasAttachments && this.yar)` gate DELETED — the
 *    _pmRunZone wrapper seam owns that gate (single owner; the lane body
 *    only ever runs under the same condition)
 *  - prologue destructure trimmed to the 2 names the lane still reads
 *    (_activeRouteKey served-key truth, _yarStreamId payloads); the rest
 *    read ctx.* live inside the shared owners
 *  - epilogue returns the C62 rebind pair instead of writing ctx.out
 * `this` is the relay (invoked via .call(this) from the _pmRunZone seam).
 */
"use strict";

const logger = require("../../runtime/logger");
const shared = require("./shared");

async function runAttachmentZone(channelName, messageData, ctx) {
  const { _activeRouteKey, _yarStreamId } = ctx;
  let runtimeResult = ctx.runtimeResult;
  let _yarContextPct = ctx._yarContextPct;
  // Attachment path — images/PDFs now also stream via SDK
  logger.debug(
    `[Relay] Attachment → YAR (${messageData.attachments.length} attachment(s) remaining after pre-extraction)`,
  );
  try {
    shared.applySecurityConfig(this, ctx);
    const yarAttResult = await (this.refineLoop || this.yar).run(
      shared.buildYarRequest(this, channelName, messageData, ctx, _yarContextPct, messageData.attachments || []),
    );

    // [KEY-TRUTH 2026-11-08] Attachment path must ALSO record the served key,
    // otherwise /status + /model fall back to priorityList[0] and report the
    // wrong key on Telegram whenever a turn carries an attachment.
    require("../../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, yarAttResult, _activeRouteKey);

    if (yarAttResult?.content) {
      // ACO: Update with actual tokens from attachment path too
      _yarContextPct = shared.updateContextUtilization(this, yarAttResult, _yarContextPct);
      logger.debug(`[YAR] Attachment done — provider: ${yarAttResult.provider} model: ${yarAttResult.model}`);
      // ── Desktop trim/timeout notice (attachment path) — sender owner: shared
      const _attTrimMarker = shared.findTrimMarker(yarAttResult, ctx);
      if (_attTrimMarker && ctx._yarStreamDone) {
        shared.sendTrimNotice(_attTrimMarker, ctx);
      }
      // Send enriched stream-done with model + latency + token usage; happy
      // lane keeps the original NO-reset shape (opts.reset === false)
      shared.flushStreamDone(
        this,
        ctx,
        {
          streamId: _yarStreamId,
          model: yarAttResult.model,
          provider: yarAttResult.provider,
          latencyMs: Date.now() - ctx._yarT0,
          usage: yarAttResult.usage || null,
          topicId: ctx._requestTopicId,
        },
        { topicStatus: true, reset: false },
      );
      shared.deliverThinking(yarAttResult.thinking);
      runtimeResult = {
        response: yarAttResult.content,
        provider: yarAttResult.provider || "yar",
        model: yarAttResult.model || "unknown",
        toolsUsed: yarAttResult.toolsUsed || [],
        requiresApproval: false,
      };
    }
  } catch (attErr) {
    logger.debug("[YAR] Attachment path error:", attErr.message);
    // Flush stream-done so the stream bubble doesn't hang open
    shared.flushStreamDone(this, ctx, { streamId: _yarStreamId, topicId: ctx._requestTopicId });
    runtimeResult = {
      response: "⚠️ Error processing attachment: " + attErr.message,
      provider: "error",
      model: "none",
      toolsUsed: [],
      requiresApproval: false,
    };
  }
  return { runtimeResult, _yarContextPct };
}

module.exports = { runAttachmentZone };
