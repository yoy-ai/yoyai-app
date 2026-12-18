// ═══ Whisper video-transcript r8 helpers ═════════════════════════
// Carved from video-understander.js (p30 monster-gate: carve a seam, never ratchet).
// Ghost guard + Cantonese-native whisper args for the video transcript path.

let _ghostGuard = null;
try {
  _ghostGuard = require("./sdk/stttts/stt-ghost-guard");
} catch (_) {
  _ghostGuard = null; // guard file missing → pass text through (never block transcripts)
}

function cleanTranscriptSafe(text) {
  return _ghostGuard ? _ghostGuard.cleanTranscript(text) : text;
}

function buildWhisperPlan(audioPath, tmpDir, language, defaultWhisperModel) {
  const args = [
    audioPath,
    "--model",
    defaultWhisperModel,
    "--output_format",
    "txt",
    "--output_dir",
    tmpDir,
    "--fp16",
    "False",
  ];
  // [STT-r8 2026-11-07] Cantonese handling — openai-whisper large-v3 has the
  // ISO-639-3 "yue" token, so pass it through natively (NO zh downgrade on this
  // engine, unlike local whisper-cli) + Traditional-Cantonese initial prompt,
  // the same trick that fixed dictation writing Cantonese as Mandarin-style text.
  const _l = String(language || "").toLowerCase();
  const _isYue = _l === "yue" || _l.startsWith("yue-") || _l === "zh-hk" || _l.startsWith("zh-hant-hk");
  if (_isYue) {
    args.push("--language", "yue");
    args.push("--initial_prompt", "以下係香港廣東話口語逐字稿，用繁體中文書寫，唔係普通話。");
  } else if (language) {
    args.push("--language", language);
  }
  return { args, model: defaultWhisperModel };
}

module.exports = { buildWhisperPlan, cleanTranscriptSafe };
