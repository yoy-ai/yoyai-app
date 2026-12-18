// relay-attachment-whisper.js — Whisper transcription family extracted from relay-attachment-methods.js
// Explicit logger injection keeps the extracted band independent of caller locals.

function applyAttachmentWhisper(proto, deps = {}) {
  const logger = deps.logger || require("../runtime/logger");
  // [FIX review/CHATRO-04] This was an extraction stub ("// ... (unchanged) ...") that
  // always returned null — audio/video attachments were never transcribed and silently
  // fell through. Delegate to the real STT pipeline (transcribe_audio tool in
  // speech-tools.js: Groq whisper-large-v3-turbo → Z.AI GLM-4-Flash queue).
  proto._callWhisper = async function (audioPath) {
    try {
      if (this.toolExecutor?.executeTool) {
        const result = await this.toolExecutor.executeTool("transcribe_audio", { filePath: audioPath });
        const text = result?.text || result?.transcript || (typeof result === "string" ? result : "");
        return text || null;
      }
      logger.debug("[Attachment] No toolExecutor available — cannot transcribe " + audioPath);
      return null;
    } catch (e) {
      logger.debug("[Attachment] Whisper transcription call failed:", e.message);
      return null;
    }
  };
}

module.exports = { applyAttachmentWhisper };
