/**
 * Audio Extractor - YOY Audio Transcription Module
 * Handles audio-to-text extraction for multimodal asset pipeline
 * v2: Now actually calls Whisper API for transcription
 */

const fs = require("fs");
const path = require("path");
const axios = require("axios");
const logger = require('../runtime/logger.js');

function inferAudioMimeType(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".flac")) return "audio/flac";
  return "audio/mpeg";
}

// Single owner for the "skipped" result shape — every early-exit returns via this.
const _skip = (reason, extra = {}) => ({
  status: "skipped",
  transcript: null,
  reason,
  truncated: false,
  ...extra,
});

/**
 * Extract transcript from audio asset using Whisper API.
 * Now async — calls OpenAI Whisper when API key is provided.
 * Falls back gracefully when no key is available.
 */
async function extractAudioAsset(asset = {}, options = {}) {
  const localPath = asset.transport?.localPath || asset.localPath || null;
  const maxDuration = options.maxDurationSeconds || 600;

  if (!localPath) {
    return _skip("no local path available for extraction");
  }

  if (!fs.existsSync(localPath)) {
    return _skip("file not found at local path");
  }

  let fileSize = 0;
  try {
    const stats = fs.statSync(localPath);
    fileSize = stats.size;
  } catch (e) {
    return _skip("could not read file size");
  }

  const maxFileSize = options.maxFileSizeBytes || 25 * 1024 * 1024;
  if (fileSize > maxFileSize) {
    return _skip(
      `file too large for transcription (${Math.round(fileSize / 1024 / 1024)}MB, max 25MB)`,
    );
  }

  // Try multiple STT providers: OpenAI Whisper → Groq Whisper → Google Speech
  const providers = [
    { name: "openai", key: options.whisperApiKey, endpoint: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1" },
    { name: "groq", key: options.groqApiKey, endpoint: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3" },
    { name: "google", key: options.googleApiKey, endpoint: null, model: null }, // Google uses different API format
  ];

  for (const provider of providers) {
    if (!provider.key) continue;
    if (provider.name === "google") continue; // TODO: Google Speech API integration

    try {
      logger.debug(`[AudioExtractor] Transcribing ${path.basename(localPath)} via ${provider.name} (${Math.round(fileSize / 1024)}KB)...`);
      const result = await transcribeAudioWithWhisper(localPath, provider.key, {
        maxChars: options.maxTranscriptChars || 8000,
        timeout: options.transcriptionTimeout || 60000,
        endpoint: provider.endpoint,
        model: provider.model,
      });

      logger.debug(
        `[AudioExtractor] ✅ Transcribed via ${provider.name}: ${result.text?.length || 0} chars${result.truncated ? " (truncated)" : ""}`,
      );
      return {
        status: "transcribed",
        transcript: result.text || "",
        truncated: !!result.truncated,
        originalLength: result.originalLength || result.text?.length || 0,
        provider: provider.name,
        fileSizeBytes: fileSize,
        fileName: path.basename(localPath),
      };
    } catch (err) {
      logger.warn(`[AudioExtractor] ⚠️ ${provider.name} transcription failed: ${err.message} — trying next provider`);
    }
  }

  // All providers failed or no keys configured
  logger.debug("[AudioExtractor] No STT provider available — skipping transcription");
  return _skip("no STT API key configured — audio transcription requires OpenAI or Groq API key", {
    fileSizeBytes: fileSize,
    fileName: path.basename(localPath),
  });
}

async function transcribeAudioWithWhisper(filePath, apiKey, options = {}) {
  const maxChars = options.maxChars || 8000;
  const endpoint = options.endpoint || "https://api.openai.com/v1/audio/transcriptions";
  const model = options.model || "whisper-1";

  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error("Audio file not found");
  }

  if (!apiKey) {
    throw new Error("Whisper API key required for transcription");
  }

  const fileBuffer = fs.readFileSync(filePath);
  const mimeType = inferAudioMimeType(filePath);

  const formData = new (require("form-data"))();
  formData.append("file", fileBuffer, {
    filename: path.basename(filePath),
    contentType: mimeType,
  });
  formData.append("model", model);
  if (options.language) {
    formData.append("language", options.language);
  }
  if (options.prompt) {
    formData.append("prompt", options.prompt);
  }

  const response = await axios.post(endpoint, formData, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...formData.getHeaders(),
    },
    timeout: options.timeout || 60000,
  });

  const transcript = response.data?.text || "";

  if (transcript.length > maxChars) {
    return {
      text: transcript.slice(0, maxChars),
      truncated: true,
      originalLength: transcript.length,
    };
  }

  return {
    text: transcript,
    truncated: false,
    originalLength: transcript.length,
  };
}

module.exports = {
  extractAudioAsset,
  inferAudioMimeType,
 };
