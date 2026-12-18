/**
 * desktop-broadcast.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L407-L463.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const { dispatchImageEnrichment } = require("../pm-enrichment-dispatch"); // path rebased ./ -> ../ (steps dir)

async function desktopBroadcastAndEnrich(s) {
  const { channelName, messageData, ctx, aiName, aiResponse, runtimeResult } = s;
  const _yarStreamId = ctx._yarStreamId;
  const _yarResponseId = ctx._yarResponseId;
  const _requestTopicId = ctx._requestTopicId;
  // [BATCH4-CORE-START verbatim@45c8cce62:L407-L463]
        // ── DESKTOP DELIVERY SAFETY NET (2026-08-23) ─────────────────────
        // The YAR stream loop above sends stream-chunk with topicId to windows[0].
        // But the renderer's topic-isolation guard DROPS chunks whose topicId ≠ its
        // active topic (by design). If the renderer's active topic went out of sync
        // with the relay's (e.g. persisted active topic restored after restart while
        // renderer defaulted to "home"), EVERY chunk is dropped AND this dedup guard
        // skips broadcastToDesktop because _yarEverStreamed=true → desktop chatroom
        // gets NOTHING while Telegram works fine. Fix: main process tracks whether
        // the renderer ACKed any chunk for this stream. If not, fall back to a full
        // broadcast so the desktop user always sees the response somewhere.
        let _desktopSawStream = false;
        try {
          _desktopSawStream = !!(
            this._lastRendererStreamAck &&
            _yarStreamId &&
            this._lastRendererStreamAck.streamId === _yarStreamId
          );
        } catch (_) {
          /* tracking unavailable — assume streamed */ _desktopSawStream = true;
        }

        // DEDUP FIX: skip broadcastToDesktop if YAR streamed to desktop via stream-chunk/stream-done.
        // Guard 1: _yarStreamIsFirst — false if a chunk was sent while a window was open.
        // Guard 2: _yarEverStreamed  — false if NO real chunk arrived at all (true defense in depth).
        // Both must agree: only fire broadcastToDesktop when there was NO streaming whatsoever.
        // Always broadcast to desktop if the response is an error message (even if stream partially fired)
        const _isErrorResponse =
          aiResponse.startsWith("Error: ⚠️") ||
          aiResponse.startsWith("⚠️") ||
          aiResponse.startsWith("Error:") ||
          aiResponse.includes("Auto-switching") ||
          aiResponse.startsWith("Sorry, something went wrong");
        if (_isErrorResponse || (ctx._yarStreamIsFirst && !ctx._yarEverStreamed) || !_desktopSawStream) {
          await this.broadcastToDesktop({
            text: aiResponse,
            sender: aiName,
            isAI: true,
            timestamp: Date.now(),
            provider: "runtime",
            model: "direct-assist",
            latencyMs: null,
            toolCalls: [],
            failovers: [],
            responseId: _yarResponseId, // renderer deduplicates against stream-done responseId
            topicId: _requestTopicId, // TOPIC ISOLATION: renderer routes to correct chatroom
          });
        }

        // ── IMAGE ENRICHMENT (P0): extracted to pm-enrichment-dispatch.js [AME C461 knife-5]
        dispatchImageEnrichment({
          relay: this,
          aiResponse,
          messageData,
          aiName,
          _requestTopicId,
          runtimeResult,
        });
  // [BATCH4-CORE-END]
}

module.exports = { desktopBroadcastAndEnrich };
