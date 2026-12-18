/**
 * relay-pm-desktopui-family.js - AME C657 knife (Lane 1 chatroom)
 *
 * WHAT MOVED
 * ----------
 * Post-sanitize Desktop-UI broadcast band, byte-verbatim zero-dedent from
 * relay-pm-pipeline.js pre-cut L484..514 (31L / 1368B, sha256 27e33a708ec16ffb).
 * Sole reads: didStream (method-local live-in, passed as param), aiResponse,
 * engineResult, aiName, _requestTopicId (ctx destructure live-ins), ctx
 * (_yarEverStreamed only), this.telemetry, this.broadcastToDesktop, Date.now().
 * Pure sink: no live-outs. Telemetry event is fire-and-forget inside the
 * guard; broadcastToDesktop is awaited then discarded, exactly as host.
 * No module imports needed (no logger/path/fs in band).
 *
 * Seam in host: 2 lines (banner comment + positional call), applied after the
 * C653 memoryupdate sibling. Guard suites: r62 re-pin (G1 zone, G5 geometry),
 * r65 L200 re-pin; r122 G1/G2 behavioural (one-turn-one-bubble skip preserved
 * verbatim).
 */

"use strict";

function applyPmDesktopuiFamilyMethods(proto) {
  // [AME C657] pre-cut relay-pm-pipeline.js L484..514, byte-verbatim, zero-dedent
  proto._pmShowOnDesktopUi = async function (didStream, aiResponse, engineResult, aiName, _requestTopicId, ctx) {
    // 6. Show on Desktop UI (include engine metadata)
    // Skip if streaming was used - UI already has the text via stream-chunk events
    // C122: also skip when YAR already painted this turn (one turn, one bubble) —
    // covers the engine-zero-chunks edge where didStream alone cannot see YAR.
    if (!didStream && !ctx._yarEverStreamed) {
      if (this.telemetry) {
        this.telemetry.logEvent(
          "ai_response_received",
          {
            provider: engineResult?.provider || null,
            model: engineResult?.model || null,
            textLength: aiResponse ? aiResponse.length : 0,
            containsToolCalls: Array.isArray(engineResult?.toolCalls) && engineResult.toolCalls.length > 0,
            containsImages: /https?:\/\/[^\s]+|data:image\//i.test(aiResponse || ""),
          },
          { process: "relay" },
        );
      }
      await this.broadcastToDesktop({
        text: aiResponse,
        sender: aiName,
        isAI: true,
        timestamp: Date.now(),
        provider: engineResult?.provider || null,
        model: engineResult?.model || null,
        latencyMs: engineResult?.latencyMs || null,
        toolCalls: engineResult?.toolCalls || [],
        failovers: engineResult?.failovers || [],
        topicId: _requestTopicId, // TOPIC ISOLATION: renderer routes to correct chatroom
      });
    }
  };
}

module.exports = { applyPmDesktopuiFamilyMethods };
