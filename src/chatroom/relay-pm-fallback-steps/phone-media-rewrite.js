/**
 * phone-media-rewrite.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L289-L335.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */

function buildPhoneMedia(aiResponse) {
  // [BATCH4-CORE-START verbatim@45c8cce62:L289-L335]
        // For non-desktop channels (phones): replace data URI images with remote HTTPS URLs
        // Data URIs can be 1-3MB — too large for WebSocket/HTTP relay delivery to phones
        let phoneResponse = aiResponse;
        if (aiResponse.includes("data:image/")) {
          const remoteMap = {};
          if (this._lastToolImages) {
            for (const entry of this._lastToolImages) {
              if (entry && typeof entry === "object" && entry.dataUri && entry.remoteUrl) {
                remoteMap[entry.dataUri.slice(0, 60)] = entry.remoteUrl;
              }
            }
          }
          phoneResponse = aiResponse.replace(
            /!\[([^\]]*)\]\((data:image\/[^;]+;base64,[A-Za-z0-9+/=]+)\)/g,
            (match, alt, dataUri) => {
              const remoteUrl = remoteMap[dataUri.slice(0, 60)];
              if (remoteUrl) return `![${alt}](${remoteUrl})`;
              return `🖼️ *Image generated!* (View full image on YOY desktop)`;
            },
          );
        }
        // v1.5.202: For non-desktop: replace local video paths with CDN URLs
        if (phoneResponse.includes("🎬") && this._lastToolVideos && this._lastToolVideos.length > 0) {
          const vidRemoteMap = {};
          for (const entry of this._lastToolVideos) {
            if (entry.localPath && entry.remoteUrl) vidRemoteMap[entry.localPath] = entry.remoteUrl;
          }
          phoneResponse = phoneResponse.replace(/\[🎬 Generated Video\]\(([^)]+)\)/g, (match, path) => {
            const remote = vidRemoteMap[path];
            return remote ? `[🎬 Generated Video](${remote})` : "🎬 *Video generated!* (View on YOY desktop)";
          });
        }
        // ✅ v1.5.203: Extract generated media from YAR response for proper media object delivery to phones
        // act.js now injects HTTPS CDN URLs (not data URIs) so this regex reliably catches them
        const _yarImgRx = /!\[Generated Image\]\((https?:\/\/[^)]+)\)/;
        const _yarImgM = phoneResponse.match(_yarImgRx);
        const _yarImgUrl = _yarImgM ? _yarImgM[1] : null;
        if (_yarImgUrl) {
          // Strip inline markdown image — keep plain-text link for history replay on reconnect
          phoneResponse = phoneResponse.replace(_yarImgRx, "").trim();
          if (!phoneResponse.includes(`[Generated Image](${_yarImgUrl})`)) {
            phoneResponse += `\n\n[Generated Image](${_yarImgUrl})`;
          }
        }
        const _yarVidRx = /\[🎬 Generated Video\]\((https?:\/\/[^)]+)\)/;
        const _yarVidM = phoneResponse.match(_yarVidRx);
        const _yarVidUrl = _yarVidM ? _yarVidM[1] : null;
  // [BATCH4-CORE-END]
  return { phoneResponse, _yarImgUrl, _yarVidUrl };
}

module.exports = { buildPhoneMedia };
