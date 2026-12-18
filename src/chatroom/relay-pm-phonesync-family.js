// relay-pm-phonesync-family.js — AME C651
// Phone-media response build + channel SYNC fan-out + desktop-history track band,
// extracted BYTE-VERBATIM from relay-pm-pipeline.js pre-cut L533-L588
// (proto._pmBuildAndSyncPhoneResponse; sole dep: logger + proto state via this).
// Reverse byte-proof sha256(band): 600267e0264ff58bf5d4453828cc8cfd3c5e366752f6caac8c200eb93dc7bf7f

const logger = require("../runtime/logger");

function applyPmPhonesyncFamilyMethods(proto) {
  proto._pmBuildAndSyncPhoneResponse = async function (aiResponse) {
    // 5. SYNC: Send AI response to ALL channels
    // v1.5.202: Build phone response (replace local video paths with CDN URLs)
    let syncPhoneResponse = aiResponse;
    if (aiResponse.includes("🎬") && this._lastToolVideos && this._lastToolVideos.length > 0) {
      const vidMap = {};
      for (const entry of this._lastToolVideos) {
        if (entry.localPath && entry.remoteUrl) vidMap[entry.localPath] = entry.remoteUrl;
      }
      syncPhoneResponse = syncPhoneResponse.replace(/\[🎬 Generated Video\]\(([^)]+)\)/g, (match, path) => {
        // If already an HTTPS URL, keep it as-is (CDN URL already embedded in message)
        if (path.startsWith("https://") || path.startsWith("http://")) return match;
        // Otherwise map local path → CDN URL
        const remote = vidMap[path];
        return remote ? `[🎬 Generated Video](${remote})` : "🎬 *Video generated!* (View on YOY desktop)";
      });
    }
    // v1.5.202: Extract generated image URL and send to yoy-link as media object
    // More reliable than relying on markdown image parsing on phone
    let _extractedImageUrl = null;
    const _imgExtractRx = /!\[Generated Image\]\((https?:\/\/[^)]+)\)/;
    const _imgExtractMatch = syncPhoneResponse.match(_imgExtractRx);
    if (_imgExtractMatch) {
      _extractedImageUrl = _imgExtractMatch[1];
      // Keep a clickable markdown link in the text history as well so reconnect/history replay
      // still exposes the generated asset even if the media packet was missed or the phone reloads.
      const _historyLink = `\n\n[Generated Image](${_extractedImageUrl})`;
      syncPhoneResponse = syncPhoneResponse.replace(_imgExtractRx, "").trim();
      if (!syncPhoneResponse.includes(_historyLink)) syncPhoneResponse += _historyLink;
    }
    let _assistantPhoneMedia = null;
    for (const [ch, handler] of this.messageHandlers) {
      if (ch === "desktop") continue;
      try {
        if (ch === "yoy-link" && _extractedImageUrl && this.yoyLinkRef) {
          // Send image as proper media object for guaranteed phone rendering
          _assistantPhoneMedia = {
            type: "image",
            url: _extractedImageUrl,
            name: "Generated Image",
            mime: "image/jpeg",
          };
          await this.yoyLinkRef.send(syncPhoneResponse, _assistantPhoneMedia);
        } else {
          await handler(syncPhoneResponse);
        }
      } catch (e) {
        logger.debug(`[Chatroom] Send to ${ch} error:`, e.message);
      }
    }
    // ── Track AI response in desktop history (SDK streams bypass broadcastToDesktop) ──
    // This is the canonical place to record the assistant reply for phone history sync.
    try {
      this.yoyLinkRef?.trackMessage("assistant", syncPhoneResponse, _assistantPhoneMedia);
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  };
}

module.exports = { applyPmPhonesyncFamilyMethods };
