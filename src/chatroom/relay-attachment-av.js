// relay-attachment-av.js — audio/video transcription family extracted from relay-attachment-methods.js
// Explicit dep injection keeps the extracted band independent of caller locals.

const chatroomFs = require("./chatroom-fs");

// A4 row 1627: remove the per-send temp copy (and the video _audio.wav). Best-effort: a failed
// unlink must never mask the transcript or the real error, so it is logged at debug, not thrown.
function _removeAvTempFiles(tmpPath, logger) {
  for (const _p of [tmpPath, tmpPath + "_audio.wav"]) {
    try {
      if (chatroomFs.existsSync(_p)) chatroomFs.unlinkSync(_p);
    } catch (_rmErr) {
      logger?.debug?.(`[Attachment] AV temp cleanup failed for ${_p}: ${_rmErr.message}`);
    }
  }
}
function applyAttachmentAv(proto, deps = {}) {
  const logger = deps.logger || require("../runtime/logger");
  const _readAttBuffer = deps.readAttBuffer; // probe-resolved buffer reader from the donor module

  proto._preprocessAvAttachments = async function (messageData, _failedFiles) {
    // ── Audio/video transcription ──
    const avAttachments = messageData.attachments.filter((a) => {
      const mime = (a.mimeType || "").toLowerCase();
      const name = (a.name || a.url || "").toLowerCase();
      return (
        mime.startsWith("audio/") || mime.startsWith("video/") || /\.(mp3|wav|m4a|ogg|mp4|mov|avi|mkv)$/i.test(name)
      );
    });

    if (avAttachments.length > 0) {
      const avParts = [];
      for (const _avAtt of avAttachments) {
        try {
          const _avBuf = await _readAttBuffer(_avAtt);
          if (!_avBuf) continue;
          const _avTmpPath = require("path").join(
            require("os").tmpdir(),
            `yoy_av_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          );
          chatroomFs.writeFileSync(_avTmpPath, _avBuf);
          const _isAudio = (_avAtt.mimeType || "").toLowerCase().startsWith("audio/");
          let _transcript = null;

          try {
            // For video: extract audio track first
            if (!_isAudio) {
              try {
                const _ffmpegPath = require("../ipc/ffmpeg-resolver.js").resolveFfmpeg() || "ffmpeg"; // central GPL-safe resolver
                const _audioTrack = _avTmpPath + "_audio.wav";
                require("child_process").execSync(
                  `"${_ffmpegPath}" -y -i "${_avTmpPath}" -ar 16000 -ac 1 -c:a pcm_s16le "${_audioTrack}"`,
                  { timeout: 30000, stdio: "pipe" },
                );
                if (chatroomFs.existsSync(_audioTrack)) {
                  _transcript = await this._callWhisper(_audioTrack);
                }
              } catch (_vidErr) {
                logger.debug(`[Attachment] Video transcription failed: ${_vidErr.message}`);
                _failedFiles.push({ name: _avAtt.name || "video", error: "Video transcription failed" });
              }
            } else {
              _transcript = await this._callWhisper(_avTmpPath);
            }
          } finally {
            // A4 row 1627: one leaked yoy_av_* copy per send otherwise. Never let cleanup mask a transcript.
            _removeAvTempFiles(_avTmpPath, logger);
          }

          if (_transcript?.trim()) {
            avParts.push(`--- ${_avAtt.name || "audio"} (transcript) ---\n${_transcript}`);
          }
        } catch (_avErr) {
          logger.debug(`[Attachment] AV processing failed: ${_avErr.message}`);
          _failedFiles.push({ name: _avAtt.name || "audio", error: _avErr.message });
        }
      }

      if (avParts.length > 0) {
        return {
          ...messageData,
          text: avParts.join("\n\n") + "\n\n[User asks]: " + (messageData.text || ""),
          attachmentProcessing: {
            status: _failedFiles.length ? "partial" : "complete",
            extractedCount: avParts.length,
            failed: _failedFiles,
            requiresReview: _failedFiles.length > 0,
          },
          attachments: [
            ...(messageData.attachments || []).filter((a) => {
              const mime = (a.mimeType || "").toLowerCase();
              return !mime.startsWith("audio/") && !mime.startsWith("video/");
            }),
            ..._failedFiles,
          ],
        };
      }
    }
  };
}

module.exports = { applyAttachmentAv, _removeAvTempFiles };
