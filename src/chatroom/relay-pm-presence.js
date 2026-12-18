/**
 * relay-pm-presence.js
 * Desktop UI presence publishing extracted from _processMessage (row 5.0 CC knife).
 *
 * Byte-verbatim zero-dedent migration of relay.js L279..318 @ pin 1e9ac59d4
 * (40 lines): the two renderer-side presence effects that run before the topic
 * routing band — (a) the "AI is thinking..." typing indicator for ALL sources
 * (desktop included; the renderer dedups via a 600ms window), and (b) the
 * inbound user-message echo into the desktop chatroom for non-desktop,
 * non-merged messages, so the user sees both sides of the conversation.
 *
 * State-passing contract: (channelName, messageData) in, void out; reads
 * this._currentMessageText inside the mixin — that field is set by the host
 * band immediately above the cut, exactly as before. A non-undefined return
 * does NOT short-circuit the caller.
 *
 * Family pattern: applyPmPresenceMethods(proto) mixin, wired in
 * relay-apply-mixins.js after applyPmContextResetMethods.
 */

const { BrowserWindow } = require("electron"); // single electron owner for this module
const logger = require("../runtime/logger");

function applyPmPresenceMethods(proto) {
  proto._pmPresencePublish = async function _pmPresencePublish(channelName, messageData) {
    // ── Desktop UI: Show typing indicator for ALL sources ──────────────────
    // When a message arrives (desktop OR Telegram/Discord) and relay starts
    // processing, notify the renderer so it shows the "AI is thinking..."
    // indicator. Desktop-origin used to be excluded — but the renderer's local
    // send-path indicator only fires for messages sent through the desktop UI's
    // own send button; ANY path that lands here directly (incl. desktop) gets
    // the indicator. Renderer dedups via 600ms window (see index-inline-1.js).
    try {
      const _wins = BrowserWindow.getAllWindows?.() || [];
      if (_wins.length > 0) {
        _wins[0].webContents.send("relay-processing-started", {
          channel: channelName,
          text: this._currentMessageText.substring(0, 60),
        });
      }
    } catch (e) {
      logger.debug("[Relay] processing-started indicator skipped:", e?.message || e);
    }

    // ── Desktop UI: Echo the user's inbound message as a chat bubble ──────
    // Mirror messages from Telegram/Discord/etc (with their attachments) into
    // the desktop chatroom, so the user sees both sides of the conversation —
    // full parity with how Telegram shows the user's own media inline.
    // Skip merged messages: their supplements are already echoed by the
    // SmartMerge branch in receiveMessage().
    if (channelName !== "desktop" && !messageData._isMerged) {
      try {
        await this.broadcastToDesktop({
          role: "user",
          channel: channelName,
          text: this._currentMessageText,
          sender: `[${channelName}]`,
          isAI: false,
          timestamp: Date.now(),
          attachments: messageData.attachments || undefined,
        });
      } catch (_) {
        logger.warn("[Relay] Failed to broadcast user message to desktop chatroom");
      }
    }
  };
}

module.exports = { applyPmPresenceMethods };
