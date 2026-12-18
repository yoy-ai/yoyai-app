/**
 * topic-badge.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L337-L355.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");

function buildTopicBadge(ctx) {
  const _requestTopicId = ctx._requestTopicId;
  // [BATCH4-CORE-START verbatim@45c8cce62:L337-L355]
        // ── TOPIC BADGE for remote channels (Telegram etc.) ──────────
        // v1.5.217: Remote channels share ONE active topic with desktop (remote-control
        // design). To prevent accidental cross-topic contamination, every AI reply
        // sent to a remote channel is prefixed with the topic it was answered in.
        // Desktop is exempt (its UI already shows the active topic in the sidebar).
        let _topicBadge = "";
        try {
          const _badgeTopicId = _requestTopicId || this._activeTopicId || "home";
          let _badgeName = _badgeTopicId;
          if (this.topicManager?.listTopics) {
            const _bt = this.topicManager.listTopics().find((t) => t.id === _badgeTopicId);
            if (_bt?.name) _badgeName = _bt.name;
          }
          if (_badgeName === "home") _badgeName = "Home";
          _topicBadge = `📍 ${_badgeName} · \n`;
        } catch (_) {
          // 2026-11-13 debt: catch body was comment-only (errors vanished) — bounded trail, no behaviour change.
          logger.debug("[Relay] topic badge build failed (best-effort):", _?.message || _);
        }
  // [BATCH4-CORE-END]
  return _topicBadge;
}

module.exports = { buildTopicBadge };
