/**
 * relay-pm-fanout.js
 * Cross-channel user-message fan-out extracted from _processMessage (row 5.0, CC 73 -> 30).
 *
 * Byte-verbatim migration of relay.js L446-479 @ git pin 439f8f021
 * (33 lines / 1409 B / sha256 43a3e4e2e1a433622833a60a over the statement body):
 *   1. v1.5.160 user image attachment selection (image && (localPath || url))
 *   2. per-channel fan-out loop (skip sender + desktop)
 *   3. Telegram photo-buffer path with caption, else plain handler()
 *   4. per-image catch -> debug log + plain handler() fallback
 *
 * State-passing contract: the zone is READ-ONLY with respect to _processMessage
 * locals — it reads channelName, messageData, userMsgText and touches only
 * this.messageHandlers / this.telegramRef. No ctx write-back is needed, so the
 * seam is (channelName, messageData, userMsgText) and the return value is void.
 * Non-undefined returns do NOT short-circuit the caller (unlike the gate chain).
 *
 * Family pattern: applyPmFanoutMethods(proto) mixin, wired at relay.js
 * bottom apply block (after applyPmInterceptMethods).
 */

const logger = require("../runtime/logger");

function applyPmFanoutMethods(proto) {
  proto._pmFanOutUserMessage = async function (channelName, messageData, userMsgText) {
    const _userImgAttachments = (messageData.attachments || []).filter(
      (a) => a.type === "image" && (a.localPath || a.url),
    );

    for (const [ch, handler] of this.messageHandlers) {
      if (ch === channelName || ch === "desktop") continue; // skip sender + desktop (already handled above)
      try {
        if (ch === "telegram" && this.telegramRef && _userImgAttachments.length > 0) {
          // Send each image to Telegram with caption
          for (const imgAtt of _userImgAttachments) {
            try {
              const _imgPath = imgAtt.localPath;
              if (_imgPath) {
                const fs = await import("fs");
                const _imgBuf = fs.default.readFileSync(_imgPath);
                const _imgMime = imgAtt.mimeType || "image/jpeg";
                const _imgName = _imgPath.split("/").pop() || "photo.jpg";
                await this.telegramRef._sendPhotoBuffer(_imgBuf, _imgMime, _imgName, userMsgText);
              } else {
                await handler(userMsgText);
              }
            } catch (_imgErr) {
              logger.debug(`[Relay] Failed to forward user image to Telegram:`, _imgErr.message);
              await handler(userMsgText);
            }
          }
        } else {
          await handler(userMsgText);
        }
      } catch (e) {
        logger.debug(`[Chatroom] Send to ${ch} error:`, e.message);
      }
    }
  };
}

module.exports = { applyPmFanoutMethods };
