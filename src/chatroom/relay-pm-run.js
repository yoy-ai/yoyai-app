/**
 * relay-pm-run.js
 * Z2 run zone (P4) extracted from _processMessage (AME C63, split spec step 3
 * fourth knife: AME/specs/relay-processmessage-split-spec.md).
 *
 * Zone relay.js L3220-3685 @ pin 701ebe59 (466 lines / 25303B): the
 * if (_hasAttachments && this.yar) block - attachment-path YAR run + main YAR
 * run + provider cascade (WAVE9/secondary/emergency query key) + streaming
 * flush gates + trim-marker notices + stall recovery from partial stream +
 * error ladder to runtimeResult. Largest single knife of the split.
 *
 * Contract (AST-derived C63 - C60 five-step + C61 closure-timeline + C62
 * bundle shape; recon v3 blindspot-fixed SKIP_KEYS + grep cross-check):
 * params channelName + messageData; ctx carries 15 entry-copy names
 * (destructured - every zone reference stays byte-verbatim):
 * _activeRouteKey, _cleanedUserText, _hasAttachments, _requestHistoryRef
 * (shared array identity - zero-copy), _requestTopicContext, _requestTopicId,
 * _semanticContextHint, _yarConfig, _yarContextTier, _yarOnStream, _yarOnStep
 * (closure refs - identity preserved), _yarResponseId, _yarStreamId, _yarT0,
 * _deriveFailureStatus (relay.js module fn - passed via ctx, part cannot
 * require relay.js: circular), plus 2 LET rebinds with ZERO host pre-write
 * interference: runtimeResult (6 zone writes, host reads only after zone),
 * _yarContextPct (2 zone writes @L3260/3435 + 1 pre-write read @L3248 - the
 * host d1 writer is a synchronous IIFE @L3046 that completes BEFORE the zone
 * is entered, AST-proven, so an entry copy is exactly equivalent).
 * Both flow out via ctx.out bundle (C62 shape) - the host _fbCtx/_dpxCtx
 * blocks downstream receive the rebound values in original order.
 *
 * WHY 3 GETTERS + reset: host P3 onStream/onStep closures write
 * _yarEverStreamed/_yarStreamSent (and _yarStreamDone via flush) DURING the
 * zone awaits (L3232/3346). Zone reads them AFTER the awaits (flush gates,
 * stall recovery). Entry-copied ctx would freeze stale values -> missed
 * stream-done flush + wrong stall fallback. Getters read the live host
 * binding at use time (C61 template, reversed direction); the 2 post-flush
 * resets route back via ctx._resetYarStreamDone(). 11 of 466 lines carry
 * these documented transforms (guard r65 G2 pins them exactly); 455 lines
 * byte-verbatim. Two // comment lines (L3660-3661 orig) conceptually mention
 * the trackers by name - preserved byte-verbatim per family doctrine.
 *
 * Zone control flow: 2 zone-level early returns ({success:true, aborted:true}
 * L3420/3625 user-abort + smart-merge expected-abort) forwarded verbatim
 * (undefined-forward family shape); fall-through reaches ctx.out bundle.
 *
 * Module deps: logger (../runtime/logger), BrowserWindow (electron).
 * require( inline at zone L3631 stays verbatim (CommonJS live require).
 *
 * Family pattern: applyPmRunMethods(proto) mixin
 * (C57 pm-intercept / C58 pm-routing / C60 pm-pipeline / C61 pm-fallback /
 * C62 pm-dispatch sibling).
 */
"use strict";

function applyPmRunMethods(proto) {
  proto._pmRunZone = async function (channelName, messageData, ctx) {
    // [BATCH 4 c3] prologue trimmed 15 -> 1 name: every other scope name
    // now lives in its extracted owner (execute/cascade/resolve-route).
    const { _hasAttachments } = ctx;
    let runtimeResult = ctx.runtimeResult;
    let _yarContextPct = ctx._yarContextPct;
    if (_hasAttachments && this.yar) {
      // [COMPLEXITY BATCH 4 commit 1] attachment path moved byte-verbatim to
      // relay-pm-zone-steps/execute.js (single owner runAttachmentZone). Seam
      // awaits and rebinds the two LET locals in place (C62 bundle in-shape;
      // zone pins see the concat, r65 G1 re-pinned in-PR).
      const _attOut = await require("./relay-pm-zone-steps/execute").runAttachmentZone.call(
        this,
        channelName,
        messageData,
        ctx,
      );
      runtimeResult = _attOut.runtimeResult;
      _yarContextPct = _attOut._yarContextPct;
    } else if (this.yar) {
      // [COMPLEXITY BATCH 4 commit 3] text-path happy ladder (YAR-path gate,
      // 90s-timeout YAR run, trim/timeout notice, stream-done flush, abort
      // suppression, ACO real-token utilization + ctx-window probe,
      // served-route record, health report, thinking delivery, content/
      // empty-content shaping) moved byte-verbatim to
      // relay-pm-zone-steps/resolve-route.js (single owner runTextZone).
      // Seam re-forwards the aborted early-return verbatim and rebinds both
      // LET locals (r65 pins see the family concat, c1/c2 precedent).
      const _txtOut = await require("./relay-pm-zone-steps/resolve-route").runTextZone.call(
        this,
        channelName,
        messageData,
        ctx,
      );
      if (_txtOut.aborted) return { success: true, aborted: true };
      runtimeResult = _txtOut.runtimeResult;
      _yarContextPct = _txtOut._yarContextPct;
    }

    ctx.out = { runtimeResult, _yarContextPct };
  };
}

module.exports = { applyPmRunMethods };
