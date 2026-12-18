/**
 * FileAgent AudioWorker
 * Handles: .mp3 .wav .m4a .aac .ogg .flac .opus .wma
 *
 * Strategy:
 *   1. ffmpeg: extract duration, bitrate, codec metadata (always — local)
 *   2. Transcription: OpenAI Whisper API if user has OpenAI key configured
 *      → falls back to filename-only metadata with clear "not transcribed" note
 *   3. LLM: extract people/places/topics from transcript (if available)
 *
 * Transcription is the most valuable extraction for audio.
 * Without Whisper, the file is still indexed by name/date/duration.
 */

const { execFileSync } = require("child_process");
const path = require("path");
const logger = require("../../logger.js");
const boundary = require("../../util/boundary-fs");
const { withTimeout } = require("./with-timeout");

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus", "wma", "mp4a"]);

function supports(filePath) {
  return AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase().replace(".", ""));
}

// ── ffmpeg metadata ──────────────────────────────────────────────────────────

function getAudioMeta(filePath) {
  try {
    // execFileSync: no shell interpolation — paths with quotes/&/spaces are safe args,
    // and windowsHide stops the console flash on Windows.
    const raw = execFileSync(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { timeout: 10000, windowsHide: true, encoding: "utf8" },
    );
    const info = JSON.parse(raw);
    const format = info.format || {};
    const streams = info.streams || [];
    const audio = streams.find((s) => s.codec_type === "audio") || {};

    return {
      duration_seconds: Math.round(parseFloat(format.duration) || 0),
      bitrate_kbps: Math.round((parseInt(format.bit_rate, 10) || 0) / 1000),
      codec: audio.codec_name || null,
      sample_rate: audio.sample_rate || null,
      channels: audio.channels || null,
      format_name: format.format_long_name || null,
      // Embedded tags (artist, album, title, date from ID3/FLAC tags)
      embedded_title: format.tags?.title || null,
      embedded_artist: format.tags?.artist || null,
      embedded_album: format.tags?.album || null,
      embedded_date: format.tags?.date || format.tags?.year || null,
    };
  } catch (_) {
    return { duration_seconds: 0 };
  }
}

// ── OpenAI Whisper transcription ────────────────────────────────────────────

async function transcribeWithOpenAI(filePath, apiKey) {
  const FormData = require("form-data");
  const https = require("https");
  const form = new FormData();

  form.append("file", boundary.createReadStream(filePath));
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json"); // includes segments + language

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "api.openai.com",
        path: "/v1/audio/transcriptions",
        method: "POST",
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${apiKey}`,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => {
          body += d;
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const data = JSON.parse(body);
            if (data.error) return reject(new Error(data.error.message));
            resolve(data);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    form.pipe(req);
  });
}

// ── Main extract ─────────────────────────────────────────────────────────────

async function extract(filePath, baseRecord, opts = {}) {
  const { selectModel, config } = opts;

  // 1. ffmpeg metadata (always)
  const meta = getAudioMeta(filePath);

  const record = {
    ...baseRecord,
    workerType: "audio",
    duration_seconds: meta.duration_seconds,
    duration_human: formatDuration(meta.duration_seconds),
    audio_codec: meta.codec,
    bitrate_kbps: meta.bitrate_kbps,
    embedded_title: meta.embedded_title,
    embedded_artist: meta.embedded_artist,
    embedded_date: meta.embedded_date,
    file_date: meta.embedded_date || baseRecord.file_date,
  };

  // 2. Whisper transcription (if OpenAI key available)
  let transcript = null;
  const openaiKey =
    config?.apiKeys?.find?.((k) => k?.provider === "openai" || k?.service === "openai")?.key || config?.openaiKey;

  if (openaiKey) {
    try {
      logger.debug(`[AudioWorker] Transcribing via Whisper: ${path.basename(filePath)}`);
      const result = await withTimeout(transcribeWithOpenAI(filePath, openaiKey), 120000, "Whisper timeout");
      transcript = result.text || null;
      record.language = result.language || null;
      record.transcript_full = transcript;

      // Excerpt — first 500 chars for display
      record.transcript_excerpt = transcript?.slice(0, 500) || null;
      logger.debug(`[AudioWorker] ✅ Transcript: ${transcript?.length || 0} chars`);
    } catch (e) {
      logger.debug(`[AudioWorker] Whisper unavailable: ${e.message}`);
      record.transcript_note = "Audio not transcribed — Whisper timeout or API error";
    }
  } else {
    record.transcript_note = "Audio not transcribed — add OpenAI API key to enable transcription";
  }

  // 3. LLM metadata extraction from transcript (if available)
  if (transcript && selectModel && config) {
    try {
      const selected = selectModel(config);
      if (selected) {
        const { generateText } = require("ai");
        const prompt = `Extract structured metadata from this audio transcript.

FILENAME: ${record.filename}
DURATION: ${record.duration_human}
${record.embedded_title ? `TITLE: ${record.embedded_title}` : ""}
${record.embedded_artist ? `ARTIST: ${record.embedded_artist}` : ""}
TRANSCRIPT (first 3000 chars):
${transcript.slice(0, 3000)}

Return ONLY valid JSON:
{
  "what_about": "one sentence: what this audio is about",
  "summary": "2-3 sentence summary of key content",
  "people_names": ["names of people mentioned or speaking"],
  "company_names": ["organisations or brands mentioned"],
  "locations": ["places mentioned"],
  "document_dates": ["dates mentioned in YYYY-MM-DD format if possible"],
  "numbers": [{ "value": 0, "unit": "unit", "context": "what it refers to" }],
  "key_moments": [{ "summary": "what was discussed", "position": "early|middle|late" }],
  "tags": ["5-8 topic tags, lowercase"],
  "language": "en"
}`;

        const result = await withTimeout(
          generateText({ model: selected.model, prompt, maxOutputTokens: 700 }),
          30000,
          "timeout",
        );
        const jsonMatch = (result.text || "").match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const extracted = JSON.parse(jsonMatch[0]);
          return { ...record, ...extracted };
        }
      }
    } catch (e) {
      logger.debug(`[AudioWorker] LLM extraction skipped: ${e.message}`);
    }
  }

  // Fallback metadata without transcript
  const nameBase = meta.embedded_title || path.basename(filePath, path.extname(filePath));
  return {
    ...record,
    what_about: meta.embedded_title
      ? `${meta.embedded_title}${meta.embedded_artist ? ` by ${meta.embedded_artist}` : ""}`
      : `Audio file: ${nameBase} (${record.duration_human})`,
    tags: [
      "audio",
      path.extname(filePath).replace(".", ""),
      ...(meta.embedded_artist ? [meta.embedded_artist.toLowerCase()] : []),
    ],
  };
}

function formatDuration(secs) {
  if (!secs) return "unknown";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

module.exports = { supports, extract };
