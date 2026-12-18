/**
 * yar-fallback-run.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L87-L177 (documented path rebases: require("../../runtime/sdk/record-served-route-safe")).
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");
const { BrowserWindow } = require("electron");
const { toStreamDoneText } = require("../stream-done-text");

async function runYarFallback(channelName, messageData, ctx) {
  const _yarConfig = ctx._yarConfig;
  const _semanticContextHint = ctx._semanticContextHint;
  const _cleanedUserText = ctx._cleanedUserText;
  const _requestHistoryRef = ctx._requestHistoryRef;
  const _requestTopicContext = ctx._requestTopicContext;
  const _yarT0 = ctx._yarT0;
  const _yarStreamId = ctx._yarStreamId;
  const _yarResponseId = ctx._yarResponseId;
  const _yarOnStream = ctx._yarOnStream;
  const _yarOnStep = ctx._yarOnStep;
  const _yarContextPct = ctx._yarContextPct;
  const _yarContextTier = ctx._yarContextTier;
  let runtimeResult = null; // step-local; entry merges via || runtimeResult
  // [BATCH4-CORE-START verbatim@45c8cce62:L87-L177]
        logger.debug("[Relay] Fallback: runtimeResult null — attempting YAR direct call");
        try {
          const _secCfgFb = this._loadSecurityConfig() || {};
          this.yar.updateConfig({ ..._yarConfig, enhancements: _secCfgFb.enhancements || {}, security: _secCfgFb });
          // FIX-1: Timeout on fallback path too
          const fbResult = await (this.refineLoop || this.yar).run({
            text: _semanticContextHint
              ? `[Context hint: ${_semanticContextHint}]

${_cleanedUserText}`
              : _cleanedUserText,
            attachments: [],
            history: _requestHistoryRef || this.history || [],
            topicContext: _requestTopicContext, // TOPIC ISOLATION: request-bound topic for system prompt
            threadId: _requestTopicContext?.id || this.currentTopicId || null, // Tier 2: per-thread token attribution
            source: channelName,
            onStream: _yarOnStream,
            onStep: _yarOnStep,
            thinkDepth: this._clampThinkDepth(messageData.thinkDepth || 0),
            deepThinking: messageData.deepThinking || false, // [Smart Clarify]
            contextUtilization: _yarContextPct || 0, // ACO: real token utilization
            contextProfile: messageData.contextProfile || "balanced",
            compressionTier: _yarContextTier || "full", // ACO: compression tier
          });

          // [KEY-TRUTH 2026-11-08] Fallback path must ALSO record the served key —
          // without this every fallback turn left lastServed stale (wrong key shown).
          require("../../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, fbResult, null);

          // ── Desktop trim/timeout notice (fallback path) ────────────────────
          const _fbTrimMarker =
            fbResult?.content && ctx._yarEverStreamed
              ? fbResult.content.match(/\*…response trimmed — ask me to continue if needed\.\*/) ||
                fbResult.content.match(/⏱ \*Task hit the.*limit/) ||
                fbResult.content.match(/⏱ This task hit the.*time limit/)
              : null;
          if (_fbTrimMarker && ctx._yarStreamDone) {
            const _twFb = BrowserWindow.getAllWindows?.() || [];
            if (_twFb.length > 0) {
              _twFb[0].webContents.send("stream-chunk", {
                streamId: _yarStreamId,
                chunk: "\n\n" + _fbTrimMarker[0],
                isFirst: false,
              });
            }
          }
          // Flush stream-done for the fallback path so the streaming bubble is finalised
          if (ctx._yarStreamDone) {
            const _fbW = BrowserWindow.getAllWindows?.() || [];
            if (_fbW.length > 0)
              _fbW[0].webContents.send("stream-done", {
                streamId: _yarStreamId,
                responseId: _yarResponseId,
                // C157b: fullText was missing — when the fallback ran with zero
                // stream-chunks (non-streaming provider reply), this stream-done
                // hit the renderer's no-bubble branch: it registered the responseId
                // dedup + _lastStreamedText but rendered nothing, and the follow-up
                // full-text new-chat broadcast was then eaten as a "duplicate" ->
                // the whole AI reply silently vanished from the desktop chatroom.
                // Carrying fullText lets the handler's no-bubble rescue path render
                // the real reply (same contract as relay-pm-pipeline.js main path).
                fullText: toStreamDoneText(fbResult?.content || null), // boundary-normalised (#4281 rework)
                model: fbResult?.model || null,
                provider: fbResult?.provider || null,
                latencyMs: Date.now() - _yarT0,
                usage: fbResult?.usage || null,
                streamComplete: fbResult?.stream_complete,
                streamStatus: fbResult?.stream_status,
              });
            ctx._resetYarStreamDone();
          }
          if (fbResult?.content) {
            if (fbResult.thinking?.trim()) {
              try {
                const _tw = BrowserWindow.getAllWindows?.() || [];
                if (_tw.length > 0) _tw[0].webContents.send("stream-thinking", { thinking: fbResult.thinking });
              } catch (_) {
                if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
              }
            }
            runtimeResult = {
              response: fbResult.content,
              provider: fbResult.provider || "yar",
              model: fbResult.model || "qwen",
              toolsUsed: fbResult.toolsUsed || [],
              requiresApproval: false,
            };
          }
        } catch (fbErr) {
          logger.debug("[Relay] Fallback YAR call failed:", fbErr.message);
        }
  // [BATCH4-CORE-END]
  // [pm-truth 2026-12-12] EPILOGUE (outside the pin range). A fallback that ran
  // and produced nothing must leave a trace: the core catch only logger.debug()s
  // the reason, so no-ai-message.js would otherwise blame a "temporary API
  // issue". Advisory flag only - zero behaviour change on the happy path.
  if (!runtimeResult) require("../attempt-outcome").noteFallbackMiss(this);
  return runtimeResult;
}

module.exports = { runYarFallback };
