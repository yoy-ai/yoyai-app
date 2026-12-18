/**
 * FileAgent VideoWorker
 * Handles: .mp4 .mov .avi .mkv .webm .m4v .wmv .flv .3gp
 *
 * Strategy:
 *   1. ffmpeg: duration, resolution, codec, embedded tags
 *   2. ffmpeg: extract audio track → Whisper API transcription (if OpenAI key)
 *   3. ffmpeg: extract keyframes (1 per 30s, max 8) → save as temp JPGs
 *   4. Vision model: analyse keyframes → scene description, people, activities
 *   5. LLM synthesis: combine transcript + vision → final metadata
 *
 * Most video intelligence lives in the audio. Keyframes capture visual context.
 */

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../../logger.js");
const boundary = require("../../util/boundary-fs");
const { withTimeout } = require("./with-timeout");

const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv", "flv", "3gp", "ts", "mts", "m2ts"]);

const FFMPEG_CANDIDATES =
  process.platform === "win32"
    ? [
        path.join(process.env.ProgramFiles || "C:\\Program Files", "ffmpeg", "bin", "ffmpeg.exe"),
        path.join(process.env.APPDATA || "", "yoyai", "system", "bin", "ffmpeg.exe"),
        "ffmpeg",
      ]
    : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg", "ffmpeg"];
const FFMPEG =
  FFMPEG_CANDIDATES.find((p) => {
    try {
      const probe = require("child_process").spawnSync(p, ["-version"], {
        stdio: "pipe",
        timeout: 2000,
        windowsHide: true,
      });
      // spawnSync sets .error for ENOENT and returns a non-zero .status on
      // failure -- it does not throw. Verify the probe for real, otherwise the
      // first candidate always wins and a dead path silently disables video.
      return !probe.error && probe.status === 0;
    } catch {
      return false;
    }
  }) || "ffmpeg";
const FFPROBE = FFMPEG.replace(/ffmpeg(?=[^/]*$)/, "ffprobe");

// ── audited fs owner ────────────────────────────────────────────────────────
// Every path reaching fs through this owner is INTERNALLY DERIVED, never
// agent-supplied: tmpDir comes from fs.mkdtempSync of an os.tmpdir() prefix and
// the audio/frame files under it are minted by this worker; the transcript
// upload re-reads that same tmpdir output. The 6 non-literal-fs lint sites are
// routed through ONE audited owner with a documented same-line reason instead
// of scattered suppressions (house pattern: kb-fs.js PR #3162; ffmpeg-resolver
// PR #3428). Rule stays ON for src/runtime/**.
const _videoFs = {
  existsSync(fp) {
    return boundary.exists(fp);
  },
  statSync(fp) {
    return boundary.stat(fp);
  },
  readFileSync(fp) {
    return boundary.read(fp);
  },
  createReadStream(fp) {
    return boundary.createReadStream(fp);
  },
};

function supports(filePath) {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase().replace(".", ""));
}

// ── ffmpeg video metadata ────────────────────────────────────────────────────

function getVideoMeta(filePath) {
  try {
    const raw = spawnSync(
      FFPROBE,
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
      {
        timeout: 15000,
        windowsHide: true,
      },
    ).stdout.toString();
    const info = JSON.parse(raw);
    const format = info.format || {};
    const streams = info.streams || [];
    const video = streams.find((s) => s.codec_type === "video") || {};
    const audio = streams.find((s) => s.codec_type === "audio") || {};

    return {
      duration_seconds: Math.round(parseFloat(format.duration) || 0),
      width: video.width || null,
      height: video.height || null,
      fps: video.r_frame_rate
        ? (() => {
            const [n, d] = video.r_frame_rate.split("/").map(Number);
            return (d ? n / d : n || 0).toFixed(1);
          })()
        : null,
      video_codec: video.codec_name || null,
      audio_codec: audio.codec_name || null,
      has_audio: !!audio.codec_name,
      embedded_title: format.tags?.title || null,
      embedded_date: format.tags?.date || null,
    };
  } catch (_) {
    return { duration_seconds: 0, has_audio: false };
  }
}

// ── Extract audio track for Whisper ─────────────────────────────────────────

function extractAudioTrack(videoPath, outDir) {
  const audioPath = path.join(outDir, "audio_extract.mp3");
  try {
    spawnSync(FFMPEG, ["-i", videoPath, "-vn", "-acodec", "mp3", "-ab", "64k", "-ar", "16000", "-y", audioPath], {
      timeout: 120000,
      windowsHide: true,
    });
    if (_videoFs.existsSync(audioPath) && _videoFs.statSync(audioPath).size > 1000) return audioPath;
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
  return null;
}

// ── Extract keyframes ────────────────────────────────────────────────────────

function extractKeyframes(videoPath, duration, outDir, maxFrames = 6) {
  if (!duration || duration < 5) return [];
  const interval = Math.max(15, Math.floor(duration / maxFrames));
  const frames = [];

  for (let t = Math.min(5, duration * 0.1); t < duration && frames.length < maxFrames; t += interval) {
    const framePath = path.join(outDir, `frame_${Math.round(t)}s.jpg`);
    try {
      spawnSync(
        FFMPEG,
        [
          "-ss",
          String(Math.round(t)),
          "-i",
          videoPath,
          "-frames:v",
          "1",
          "-q:v",
          "3",
          "-vf",
          "scale=640:-1",
          "-y",
          framePath,
        ],
        { timeout: 15000, windowsHide: true },
      );
      if (_videoFs.existsSync(framePath) && _videoFs.statSync(framePath).size > 5000) {
        frames.push({ path: framePath, timeSeconds: Math.round(t) });
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return frames;
}

// ── Vision analysis of keyframes ────────────────────────────────────────────

async function analyseFrames(frames, videoRecord, selectModel, config) {
  if (!frames.length || !selectModel || !config) return null;
  const selected = selectModel(config);
  if (!selected) return null;

  try {
    const { generateText } = require("ai");

    // Use first 3 most visually interesting frames
    const sample = frames.slice(0, 3);

    const content = [
      {
        type: "text",
        text: `These are keyframes from a video: "${videoRecord.filename}" (${videoRecord.duration_human || ""}).
Analyse these frames and return ONLY valid JSON:
{
  "scene": "overall scene description across all frames",
  "setting": "outdoor | indoor | mixed",
  "season": "winter | summer | spring | autumn | indoor | unknown",
  "people_count": 0,
  "activities": ["activities visible across frames"],
  "locations": ["specific visible locations, landmarks, signs"],
  "company_names": ["visible logos, brands, business names"],
  "visible_text": ["readable text in frames — signs, titles, overlays"],
  "mood": "joyful | serious | casual | celebratory | work | travel | unknown",
  "tags": ["5-8 visual tags"]
}`,
      },
      ...sample.map((f) => {
        const buf = _videoFs.readFileSync(f.path);
        return { type: "image", image: `data:image/jpeg;base64,${buf.toString("base64")}` };
      }),
    ];

    const result = await withTimeout(
      generateText({ model: selected.model, messages: [{ role: "user", content }], maxOutputTokens: 600 }),
      60000,
      "Vision keyframe analysis timeout",
    );

    const jsonMatch = (result.text || "").match(/\{[\s\S]*\}/);
    return jsonMatch ? JSON.parse(jsonMatch[0]) : null;
  } catch (e) {
    logger.debug(`[VideoWorker] Frame analysis skipped: ${e.message}`);
    return null;
  }
}

// ── OpenAI Whisper (same as audio worker) ───────────────────────────────────

async function transcribeAudio(audioPath, apiKey) {
  const { transcribeWithOpenAI } = (() => {
    // Inline require to avoid circular
    const FormData = require("form-data");
    const https = require("https");
    return {
      transcribeWithOpenAI: (fp, key) =>
        new Promise((resolve, reject) => {
          const form = new FormData();
          form.append("file", _videoFs.createReadStream(fp));
          form.append("model", "whisper-1");
          form.append("response_format", "verbose_json");
          const req = https.request(
            {
              hostname: "api.openai.com",
              path: "/v1/audio/transcriptions",
              method: "POST",
              headers: { ...form.getHeaders(), Authorization: `Bearer ${key}` },
            },
            (res) => {
              let body = "";
              res.on("data", (d) => {
                body += d;
              });
              res.on("end", () => {
                try {
                  const d = JSON.parse(body);
                  d.error ? reject(new Error(d.error.message)) : resolve(d);
                } catch (e) {
                  reject(e);
                }
              });
            },
          );
          req.on("error", reject);
          form.pipe(req);
        }),
    };
  })();
  return transcribeWithOpenAI(audioPath, apiKey);
}

// ── Main extract ─────────────────────────────────────────────────────────────

async function extract(filePath, baseRecord, opts = {}) {
  const { selectModel, config } = opts;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-video-"));

  try {
    // 1. ffmpeg metadata
    const meta = getVideoMeta(filePath);
    const record = {
      ...baseRecord,
      workerType: "video",
      duration_seconds: meta.duration_seconds,
      duration_human: formatDuration(meta.duration_seconds),
      video_width: meta.width,
      video_height: meta.height,
      video_fps: meta.fps,
      video_codec: meta.video_codec,
      has_audio: meta.has_audio,
      file_date: meta.embedded_date || baseRecord.file_date,
    };

    let transcript = null;
    let visionData = null;

    // 2. Audio transcription (parallel with keyframe extraction)
    const openaiKey =
      config?.apiKeys?.find?.((k) => k?.provider === "openai" || k?.service === "openai")?.key || config?.openaiKey;

    const [transcriptResult, frames] = await Promise.all([
      // Audio track → Whisper
      (async () => {
        if (!meta.has_audio || !openaiKey) return null;
        try {
          const audioPath = extractAudioTrack(filePath, tmpDir);
          if (!audioPath) return null;
          logger.debug(`[VideoWorker] Transcribing audio: ${path.basename(filePath)}`);
          const result = await withTimeout(
            transcribeAudio(audioPath, openaiKey),
            120000,
            "Whisper transcription timeout",
          );
          return result.text || null;
        } catch (e) {
          logger.debug(`[VideoWorker] Transcription skipped: ${e.message}`);
          return null;
        }
      })(),
      // Keyframe extraction
      (async () => {
        try {
          return extractKeyframes(filePath, meta.duration_seconds, tmpDir, 6);
        } catch (_) {
          return [];
        }
      })(),
    ]);

    transcript = transcriptResult;
    if (transcript) {
      record.transcript_excerpt = transcript.slice(0, 500);
      record.transcript_full = transcript;
    } else if (meta.has_audio) {
      record.transcript_note = openaiKey
        ? "Transcription failed — audio may be corrupt"
        : "Not transcribed — add OpenAI API key to enable";
    }

    // 3. Vision: keyframe analysis
    if (frames.length > 0) {
      visionData = await analyseFrames(frames, record, selectModel, config);
    }

    // 4. LLM synthesis: combine transcript + vision into final metadata
    if ((transcript || visionData) && selectModel && config) {
      try {
        const selected = selectModel(config);
        if (selected) {
          const { generateText } = require("ai");
          const prompt = `Synthesise metadata for a video file from the information below.

FILENAME: ${record.filename}
DURATION: ${record.duration_human}
RESOLUTION: ${meta.width}x${meta.height}
${transcript ? `TRANSCRIPT EXCERPT:\n${transcript.slice(0, 2000)}\n` : ""}
${visionData ? `VISUAL ANALYSIS:\n${JSON.stringify(visionData, null, 2)}\n` : ""}

Return ONLY valid JSON:
{
  "what_about": "one sentence: what this video is about",
  "summary": "2-3 sentence summary of content",
  "people_names": ["names mentioned or visible"],
  "company_names": ["organisations, brands"],
  "locations": ["places mentioned or visible"],
  "document_dates": ["any dates mentioned YYYY-MM-DD"],
  "numbers": [{ "value": 0, "unit": "", "context": "" }],
  "activities": ["activities shown or discussed"],
  "key_moments": [{ "summary": "what happens", "position": "early|middle|late" }],
  "setting": "outdoor | indoor | mixed",
  "season": "winter | summer | spring | autumn | indoor | unknown",
  "mood": "joyful | serious | casual | celebratory | work | travel | unknown",
  "tags": ["6-10 searchable tags, lowercase"]
}`;

          const result = await Promise.race([
            generateText({ model: selected.model, prompt, maxOutputTokens: 700 }),
            new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 30000)),
          ]);
          const jsonMatch = (result.text || "").match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            return { ...record, ...JSON.parse(jsonMatch[0]) };
          }
        }
      } catch (e) {
        logger.debug(`[VideoWorker] LLM synthesis skipped: ${e.message}`);
      }
    }

    // Fallback: vision-only or filename-only
    if (visionData) {
      return {
        ...record,
        what_about: visionData.scene || `Video: ${record.filename}`,
        activities: visionData.activities || [],
        locations: visionData.locations || [],
        tags: visionData.tags || ["video"],
        setting: visionData.setting || "unknown",
        mood: visionData.mood || "unknown",
      };
    }

    return {
      ...record,
      what_about: `Video: ${path.basename(filePath, path.extname(filePath))} (${record.duration_human})`,
      tags: ["video", path.extname(filePath).replace(".", "")],
    };
  } finally {
    // Cleanup temp dir
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
}

function formatDuration(secs) {
  if (!secs) return "unknown";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

module.exports = { supports, extract };
