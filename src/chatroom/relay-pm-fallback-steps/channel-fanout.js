/**
 * channel-fanout.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L357-L405.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");

async function fanoutToChannels(s) {
  const { phoneResponse, _topicBadge, _yarImgUrl, _yarVidUrl } = s;
  // [BATCH4-CORE-START verbatim@45c8cce62:L357-L405]
        for (const [ch, handler] of this.messageHandlers) {
          if (ch === "desktop") continue;
          try {
            // Send media objects to yoy-link for guaranteed rendering on iOS/Android
            if (ch === "yoy-link" && this.yoyLinkRef && (_yarImgUrl || _yarVidUrl)) {
              if (_yarImgUrl) {
                await this.yoyLinkRef.send(phoneResponse, {
                  type: "image",
                  url: _yarImgUrl,
                  name: "Generated Image",
                  mime: "image/jpeg",
                });
              } else {
                await this.yoyLinkRef.send(phoneResponse, {
                  type: "video",
                  url: _yarVidUrl,
                  name: "Generated Video",
                  mime: "video/mp4",
                });
              }
            } else if (ch === "telegram" && this.telegramRef && _yarImgUrl) {
              // Send image to Telegram: fetch from relay URL → send as buffer (works for any URL)
              try {
                const _tgImgResp = await fetch(_yarImgUrl, { signal: AbortSignal.timeout(8000) });
                if (_tgImgResp.ok) {
                  const _tgImgBuf = Buffer.from(await _tgImgResp.arrayBuffer());
                  const _tgMime = _tgImgResp.headers.get("content-type") || "image/jpeg";
                  const _tgCaption = phoneResponse.replace(/\[.*?\]\(https?:\/\/[^)]+\)/g, "").trim();
                  await this.telegramRef._sendPhotoBuffer(_tgImgBuf, _tgMime, "generated.jpg", _tgCaption || undefined);
                } else {
                  await handler(_topicBadge + phoneResponse); // fallback to text if fetch fails
                }
              } catch (_tgFetchErr) {
                logger.debug("[Relay] Telegram YAR image fetch failed, sending text:", _tgFetchErr.message);
                await handler(_topicBadge + phoneResponse);
              }
            } else {
              // If a file was already delivered to this channel via _sendDocumentBuffer,
              // strip file content/code blocks from the text — just send a brief message
              // FIX 2026-08-02: disabled truncation — was cutting off post-DOCX messages to 200 chars
              await handler(_topicBadge + phoneResponse);
            }
          } catch (e) {
            logger.debug(`[Chatroom] Send to ${ch} error:`, e.message);
          }
        }

        // Reset file delivery flag after all channels processed
        this._telegramFileDelivered = false;
  // [BATCH4-CORE-END]
}

module.exports = { fanoutToChannels };
