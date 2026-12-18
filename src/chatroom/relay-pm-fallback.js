/**
 * relay-pm-fallback.js
 * Z2 fallback flow (P5) extracted from _processMessage (AME C61, split
 * spec step 3 second knife: AME/specs/relay-processmessage-split-spec.md).
 *
 * Zone relay.js L3690-4205 @ pin e6032cfa (516 lines / 26,351B / sha16
 * 07d180edd5b995ff): YAR direct fallback run (desktop trim/timeout notice +
 * stream-done flush), placeholder-response guard, no-available-AI
 * messaging, YAR image/video media enrichment, rich-card extraction,
 * broadcast-dedup gate, topic badge, error ladder to runtimeResult.
 * 511 of 516 lines byte-verbatim; 5 lines carry the documented
 * live-binding refinement below (guard r63 G2 pins them exactly).
 *
 * Contract (AST-derived C61 - supersedes r61 census 5-locals subset):
 * params channelName + messageData; ctx carries 18 try-scope locals:
 * runtimeResult (LET - zone rebinds it; host never reads after zone),
 * _hasAttachments, _yarConfig, _semanticContextHint, _cleanedUserText,
 * _requestHistoryRef (shared array identity - zero-copy), _requestTopicContext,
 * _requestTopicId, _yarT0, _yarStreamId, _yarResponseId, _yarOnStream,
 * _yarOnStep (closure refs - identity preserved), plus 3 GETTERS +
 * 1 reset method for the P3-closure-mutable flags:
 *   get _yarEverStreamed / get _yarStreamDone / get _yarStreamIsFirst
 *   _resetYarStreamDone()
 * WHY GETTERS: host P3 onStream/onStep closures write the 3 flags DURING
 * the fallback await (chunk arrives -> _yarEverStreamed = true etc.).
 * P5 reads them AFTER the await (stream-done flush, broadcast-dedup gate).
 * An entry-copied ctx would freeze stale values -> missed stream-done
 * flush + desktop double-broadcast. Getters read the live host binding
 * at use time; the single zone write (post-flush reset) routes back via
 * ctx._resetYarStreamDone().
 *
 * Zone control flow: 13 internal catches, no zone-level return, no
 * break/continue escaping - falls through to P6 unconditionally.
 * Delegate contract: VOID (no result forwarding).
 *
 * Mojibake: 4 pre-existing sequence(s) inside zone @ pin -
 * preserved byte-exact (verbatim red line; NOT falsely repaired).
 *
 * Module deps: logger (../runtime/logger), BrowserWindow (electron),
 * _extractRichCard (./relay-utils - host retains it for its own L629 use,
 * so this require is a second consumer, not a migration).
 *
 * Family pattern: applyPmFallbackMethods(proto) mixin
 * (C57 pm-intercept / C58 pm-routing / C60 pm-pipeline sibling).
 */


/**
 * Apply the Z2 fallback flow (P5) to ChatroomRelay prototype.
 * @param {object} proto - ChatroomRelay.prototype
 */
const { runYarFallback } = require("./relay-pm-fallback-steps/yar-fallback-run");
const { ensureNoAiMessage } = require("./relay-pm-fallback-steps/no-ai-message");
const { applyPlaceholderGuard } = require("./relay-pm-fallback-steps/placeholder-guard");
const { polishAndRemember } = require("./relay-pm-fallback-steps/response-polish");
const { buildPhoneMedia } = require("./relay-pm-fallback-steps/phone-media-rewrite");
const { buildTopicBadge } = require("./relay-pm-fallback-steps/topic-badge");
const { fanoutToChannels } = require("./relay-pm-fallback-steps/channel-fanout");
const { desktopBroadcastAndEnrich } = require("./relay-pm-fallback-steps/desktop-broadcast");
const { commitHistory } = require("./relay-pm-fallback-steps/history-commit");
const { richCardFallback } = require("./relay-pm-fallback-steps/rich-card-fallback");

function applyPmFallbackMethods(proto) {
  /**
   * Fallback flow (P5): YAR direct run + guards + no-provider messaging.
   * Void delegate - always falls through to the system-prompt pipeline.
   * @param {string} channelName
   * @param {object} messageData
   * @param {object} ctx - 18 inbound locals + 3 live getters + reset (header)
   */
  proto._pmFallbackFlow = async function (channelName, messageData, ctx) {
    const _hasAttachments = ctx._hasAttachments;
    let runtimeResult = ctx.runtimeResult; // let: zone rebinds (host never reads after)
      // Fallback — try YAR ONLY if runtimeResult was never set (primary path completely failed / null).
      // CRITICAL: do NOT fallback when runtimeResult.response is empty-string — that is intentional
      // (e.g. image/video/music generation: AI uses a tool and returns no text). Falling back in that
      // case fires a second yar.run() = second API call = double token cost.
      if (!runtimeResult && this.yar && !_hasAttachments) {
        runtimeResult = (await runYarFallback.call(this, channelName, messageData, ctx)) || runtimeResult;
      }

      // Final fallback — still nothing, show helpful message
      if (!runtimeResult?.response) {
        runtimeResult = ensureNoAiMessage.call(this, runtimeResult);
      }

      // â"€â"€ Global placeholder guard — never send template text to user â"€â"€
      // Catches "[Insert X here]", "(actual value)", "Brave Search: ... [loading]" etc.
      // from ANY path (RFTE, old engine, Qwen direct). Last line of defence.
      if (runtimeResult?.response) {
        applyPlaceholderGuard(runtimeResult);
      }

      if (runtimeResult?.response && !runtimeResult.requiresApproval) {
        const { aiName, aiResponse } = polishAndRemember.call(this, channelName, messageData, runtimeResult);

        const { phoneResponse, _yarImgUrl, _yarVidUrl } = buildPhoneMedia.call(this, aiResponse);

        const _topicBadge = buildTopicBadge.call(this, ctx);

        await fanoutToChannels.call(this, { phoneResponse, _topicBadge, _yarImgUrl, _yarVidUrl });

        await desktopBroadcastAndEnrich.call(this, { channelName, messageData, ctx, aiName, aiResponse, runtimeResult });

        // ── TOPIC ISOLATION: Save response to the CORRECT topic ───────
        await commitHistory.call(this, { ctx, aiResponse, phoneResponse, _yarImgUrl, _yarVidUrl });

        richCardFallback.call(this, runtimeResult);

        return {
          success: true,
          response: aiResponse,
          provider: "runtime",
          model: "direct-assist",
          latencyMs: null,
          toolCalls: [],
          failovers: [],
          runtimeTaskId: runtimeResult.task?.id || null,
        };
      }

  };
}

module.exports = { applyPmFallbackMethods };
