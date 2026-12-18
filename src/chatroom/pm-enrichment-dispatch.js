/**
 * PM fallback Z2 — IMAGE ENRICHMENT (P0) dispatch block.
 * Extracted verbatim from relay-pm-fallback.js _pmFallbackFlow (AME C461 knife-5).
 * Documented transforms (this → relay ×3, runtimeResult param): config / broadcastToDesktop / messageHandlers.
 * Fire-and-forget semantics preserved: any failure = silent no-image,
 * enrichment must never break delivery.
 */
"use strict";

function dispatchImageEnrichment({ relay, aiResponse, messageData, aiName, _requestTopicId, runtimeResult }) {
  // ── IMAGE ENRICHMENT (P0): fire-and-forget follow-up image ──────────
  // Six-layer gate (intent→search→hard-filter→score→threshold→deliver).
  // NEVER blocks/delays the reply; any failure = silent no-image.
  try {
    const _ieMod = require("../ai/image-enrichment");
    _ieMod
      .maybeEnrich({
        replyText: aiResponse,
        userText: (messageData && messageData.text) || "",
        apiKeys: (relay.config && relay.config.apiKeys) || [],
        currentProvider: (runtimeResult && runtimeResult.provider) || "",
      })
      .then((_ieMd) => {
        if (!_ieMd) return;
        const _ieText = _ieMd.trim();
        // Desktop chatroom: renders as its own assistant message (markdown img)
        // 2026-11-06: silent swallow hid chatroom delivery failures — image
        // appeared on Telegram only ("蘇咗喺 telegram"). Desktop is PRIMARY:
        // retry once, then log loudly instead of vanishing.
        const _ieDesktop = () =>
          Promise.resolve(
            relay.broadcastToDesktop({
              text: _ieText,
              sender: aiName,
              isAI: true,
              timestamp: Date.now(),
              provider: "image-enrichment",
              model: "pixabay",
              toolCalls: [],
              failovers: [],
              topicId: _requestTopicId, // follow-up routes to the SAME topic
            }),
          );
        _ieDesktop()
          .catch((e1) => {
            console.error("[image-enrichment] desktop delivery failed, retrying:", (e1 && e1.message) || e1);
            return _ieDesktop();
          })
          .catch((e2) => {
            console.error("[image-enrichment] desktop delivery FAILED after retry:", (e2 && e2.message) || e2);
          });
        // Phone channels — Telegram adapter converts ![alt](url) → photo card
        for (const [ch, handler] of relay.messageHandlers) {
          if (ch === "desktop") continue;
          Promise.resolve(handler(_ieText)).catch((err) => {
            console.error(`[image-enrichment] ${ch} delivery failed:`, (err && err.message) || err);
          });
        }
      })
      .catch((err) => {
        console.error("[image-enrichment] enrichment pipeline error:", (err && err.message) || err);
      });
  } catch (_e) {
    // expected: enrichment is fire-and-forget and must never break reply
    // delivery. But a sync failure here (broken require of ../ai/image-enrichment,
    // most commonly) meant enrichment died PERMANENTLY with zero trail —
    // the chatroom silently never got follow-up images again. One bounded
    // diagnostic line keeps the no-image fallback while leaving a trail.
    console.error("[image-enrichment] dispatch aborted:", (_e && _e.message) || _e);
  }
}

module.exports = { dispatchImageEnrichment };
