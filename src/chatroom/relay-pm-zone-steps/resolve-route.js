/**
 * relay-pm-zone-steps/resolve-route.js — COMPLEXITY BATCH 4, commit 3 (queue
 * row 8.0 src/chatroom/pm-run-zone). Text-path happy ladder carved
 * byte-verbatim from relay-pm-run.js _pmRunZone else-if (this.yar) branch
 * (L92-L276 pre-cut; zone pin r65 G1 covers the family concat — sanctioned
 * re-pin in that PR, c1/c2 precedent).
 *
 * [BATCH 4 c2 2026-11-17, queue row 7.8 pm-run-zone-c2] the seven mechanisms
 * this carve duplicated with execute.js moved to shared.js — single owner;
 * runTextZone keeps the ladder sequencing + result shapes (51 -> 24 cognitive
 * complexity, eslint sonarjs @ tip 0d0afb0e8, warning cleared).
 *
 * Documented transforms (family doctrine, c1 execute.js / c2 cascade.js
 * precedent):
 *  - dedent 6/8->2/4 (branch-body depth; c2 precedent dedent 8->2)
 *  - require paths re-relativised for the new subdir; ./cascade same-dir owner
 *  - prologue destructure trimmed to the names the ladder still reads
 *    (_activeRouteKey key-truth, _deriveFailureStatus health report);
 *    the shared owners read ctx.* live
 *  - epilogue returns the C62 rebind pair { runtimeResult, _yarContextPct };
 *    the abort early-returns { success: true, aborted: true } — the wrapper
 *    seam re-forwards it verbatim (undefined-forward shape, c2 precedent).
 * `this` is the relay (invoked via .call(this) from the _pmRunZone seam).
 */
"use strict";

const logger = require("../../runtime/logger");
const { reportRunHealth } = require("../pm-run-health-report");
const shared = require("./shared");

async function runTextZone(channelName, messageData, ctx) {
  const { _activeRouteKey, _deriveFailureStatus } = ctx;
  let runtimeResult = ctx.runtimeResult;
  let _yarContextPct = ctx._yarContextPct;
  // YAR path — single clean gate for all text requests
  logger.debug("[Relay] Text → YAR");
  try {
    shared.applySecurityConfig(this, ctx);
    // _yarOnStream is shared — defined above before attachment/text branch
    // FIX-1: 90s timeout wrapper
    const yarResult = await (this.refineLoop || this.yar).run(
      shared.buildYarRequest(this, channelName, messageData, ctx, _yarContextPct, []),
    );

    // ── Desktop trim/timeout notice — sender owner: shared (findTrimMarker/
    // sendTrimNotice); gate stays lane-side for the pinned census shape
    const _trimMarker = shared.findTrimMarker(yarResult, ctx);
    if (_trimMarker && ctx._yarStreamDone) {
      shared.sendTrimNotice(_trimMarker, ctx);
    }
    // CRITICAL: Always flush stream-done BEFORE checking content (owner:
    // shared.flushStreamDone — full rationale comment lives there)
    shared.flushStreamDone(this, ctx, shared.buildStreamDonePayload(yarResult, ctx, _yarContextPct), {
      phoneParity: true,
    });
    // SMART-MERGE FIX: aborted turn (user stop / smart merge) — deliver NOTHING.
    // The merged re-run is already queued by _commitMerge; delivering the
    // aborted turn's result showed users the dreaded "AI error: unknown error".
    if (yarResult && yarResult._userAborted) {
      logger.debug("[YAR] User-initiated abort — suppressing delivery of aborted turn");
      return { success: true, aborted: true };
    }
    if (yarResult?.content) {
      // ── ACO: Update context utilization from ACTUAL API token count (owner:
      // shared.updateContextUtilization — full rationale comment lives there)
      _yarContextPct = shared.updateContextUtilization(this, yarResult, _yarContextPct, true);
      // ── ACO: Fire-and-forget query to provider /models endpoint ──
      // Populates _contextWindowCache for next turn's _getContextWindowForModel()
      // Runs in background — never blocks the current response
      // [KEY-TRUTH 2026-11-17] Main path records through the SAME
      // recordServedRouteSafe owner as attachment/fallback/autoloop. The inline
      // idx/fp derivation here was a second, duplicate mechanism (identical
      // served-key preference logic) — deleted, single owner restored.
      require("../../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, yarResult, _activeRouteKey);
      if (yarResult.provider && yarResult.model) {
        const _queryApiKey = this.config?.apiKeys?.find(
          (k) => k.provider === yarResult.provider || k.model === yarResult.model,
        )?.key;
        this._queryContextWindowFromAPI(yarResult.provider, yarResult.model, _queryApiKey).catch((_qwErr) =>
          logger.debug(`[relay-pm] ctx-window probe failed: ${_qwErr?.message || _qwErr}`),
        );
      }

      logger.debug(
        `[YAR] Done — provider: ${yarResult.provider} model: ${yarResult.model} tools: ${yarResult.toolsUsed?.join(",") || "none"}`,
      );
      // ── stream-death + cascade health reporting: extracted to pm-run-health-report.js [AME C462 knife-6]
      reportRunHealth({
        relay: this,
        yarResult,
        _activeRouteKey,
        _deriveFailureStatus,
      });
      shared.deliverThinking(yarResult.thinking);
      runtimeResult = {
        response: yarResult.content,
        provider: yarResult.provider || "yar",
        model: yarResult.model || "unknown",
        toolsUsed: yarResult.toolsUsed || [],
        attachments: yarResult.attachments || [],
        isSmartRouted: yarResult.isSmartRouted || false,
        routeComplexity: yarResult.routeComplexity || null,
        contextUtilization: _yarContextPct || 0,
        requiresApproval: false,
      };
    } else if (yarResult && !yarResult.content) {
      // AI returned empty content — happens when generate_image (or other media tools)
      // delivers its result via stream-chunk IPC and the AI says nothing further.
      // NEVER fall through to "⚠️ No AI configured" in this case — it's a false positive.
      const _MEDIA_TOOLS = new Set(["generate_image", "generate_video", "generate_music", "edit_image", "edit_video"]);
      const _usedMediaTool = (yarResult.toolsUsed || []).some((t) => _MEDIA_TOOLS.has(t));
      if (_usedMediaTool) {
        logger.debug(`[YAR] Media tool used, empty text response — suppressing "No AI configured" fallback`);
      }
      runtimeResult = {
        response: yarResult.content || "", // empty string — image/video/audio was delivered via IPC
        provider: yarResult.provider || "yar",
        model: yarResult.model || "unknown",
        toolsUsed: yarResult.toolsUsed || [],
        attachments: yarResult.attachments || [], // Phase 3: carry attachments for rich card delivery
        requiresApproval: false,
      };
    }
  } catch (e) {
    // [COMPLEXITY BATCH 4 commit 2] error ladder (smart-merge abort guard,
    // router/health failure records, friendlyError ladder, stall guard)
    // moved byte-verbatim to relay-pm-zone-steps/cascade.js (single owner
    // runErrorLadder). Seam re-forwards the aborted early-return verbatim
    // and rebinds runtimeResult (r65 pins see the family concat).
    const _errOut = await require("./cascade").runErrorLadder.call(this, e, ctx);
    if (_errOut.aborted) return { success: true, aborted: true };
    runtimeResult = _errOut.runtimeResult;
  }
  return { runtimeResult, _yarContextPct };
}

module.exports = { runTextZone };
