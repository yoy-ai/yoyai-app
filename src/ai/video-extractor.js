/**
 * Video Extractor — YOY video asset module.
 *
 * Boss directive 2026-11-25: a video is not a "reject if big" problem. Sample it.
 * A 2GB clip becomes N frames + one audio track; the model never sees the bytes.
 *
 * History: this module was a SCAFFOLD — extractVideoAsset() returned
 * "video extraction requires FFmpeg integration" (a stub verdict) and
 * extractVideoFrames() returned frame paths that were never created. That is the
 * "reports work it never did" class: a caller could take those paths and find
 * nothing on disk while the verdict said pending-with-frames. Both are real now.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

function inferVideoMimeType(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".avi")) return "video/x-msvideo";
  if (lower.endsWith(".mkv")) return "video/x-matroska";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".3gp")) return "video/3gpp";
  return "video/mp4";
}

function _pendingExtraction(reason) {
  return {
    status: "pending",
    transcript: null,
    frames: null,
    reason,
    truncated: false,
  };
}

/** ffmpeg binary: the repo's resolver first (bundled/GPL-safe), then PATH. */
function resolveFfmpeg() {
  try {
    const r = require("../ipc/ffmpeg-resolver.js").resolveFfmpeg();
    if (r) return r;
  } catch (_resolverErr) {
    // Resolver absent in some test trees — PATH fallback below is the contract.
    return "ffmpeg";
  }
  return "ffmpeg";
}

function resolveFfprobe() {
  const ffmpeg = resolveFfmpeg();
  if (ffmpeg && ffmpeg !== "ffmpeg") {
    const guess = path.join(path.dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
    if (fs.existsSync(guess)) return guess;
  }
  return "ffprobe";
}

/** Duration in seconds, or null when the probe cannot answer. Never throws. */
function probeDurationSec(filePath) {
  try {
    const out = execFileSync(
      resolveFfprobe(),
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", filePath],
      { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    const sec = Number(out);
    if (Number.isFinite(sec) && sec > 0) return sec;
  } catch (_probeErr) {
    // ffprobe absent or refused the container — fall through to ffmpeg's own log parse.
    if (process.env.YOY_DEBUG_VIDEO) console.debug("[video] ffprobe failed:", String(_probeErr).slice(0, 120));
  }
  try {
    const log = execFileSync(resolveFfmpeg(), ["-i", filePath], {
      encoding: "utf8",
      timeout: 20000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const m = /Duration:\s*(\d+):(\d+):(\d+\.?\d*)/.exec(String(log));
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  } catch (e) {
    // ffmpeg writes its banner to stderr and exits non-zero with no output file
    const m = /Duration:\s*(\d+):(\d+):(\d+\.?\d*)/.exec(String(e.stderr || ""));
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return null;
}

/**
 * Write `frameCount` real JPEGs sampled evenly across the clip.
 * Uses -ss before -i (fast seek) so cost is per-frame, not per-file: input size
 * stops mattering, which is the whole point.
 */
function extractVideoFrames(filePath, options = {}) {
  const frameCount = Math.max(1, Math.min(24, Number(options.frameCount) || 6));
  const outputDir = options.outputDir || path.join(process.env.TEMP || require("os").tmpdir(), "yoy-frames");

  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error("Video file not found");
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const durationSec = options.durationSec || probeDurationSec(filePath);
  if (!durationSec || !Number.isFinite(durationSec)) {
    throw new Error("Could not determine video duration (ffprobe/ffmpeg unavailable or unreadable file)");
  }

  const baseName = path.basename(filePath, path.extname(filePath)).replace(/[^\w.-]+/g, "_");
  const stamp = Date.now().toString(36);
  const frames = [];

  for (let i = 0; i < frameCount; i++) {
    // centre each sample inside its slot so frame 0 is not a black intro frame
    const at = ((i + 0.5) / frameCount) * durationSec;
    const outputPath = path.join(outputDir, `${baseName}_${stamp}_f${i}.jpg`);
    try {
      execFileSync(
        resolveFfmpeg(),
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          String(Math.max(0, at).toFixed(3)),
          "-i",
          filePath,
          "-frames:v",
          "1",
          "-q:v",
          "4",
          "-y",
          outputPath,
        ],
        { timeout: 30000, stdio: ["ignore", "ignore", "pipe"] },
      );
    } catch (_frameErr) {
      // a frame we could not decode is not a frame we claim
      console.debug(`[video] frame ${i} at ${at.toFixed(2)}s not decodable: ${_frameErr?.message || _frameErr}`);
      continue;
    }
    let bytes = 0;
    try {
      bytes = fs.statSync(outputPath).size;
    } catch (_statErr) {
      console.debug(`[video] could not stat frame ${outputPath}: ${_statErr?.message || _statErr}`);
      bytes = 0;
    }
    if (bytes > 0) frames.push({ index: i, path: outputPath, timestampSec: Number(at.toFixed(2)), bytes });
  }

  if (frames.length === 0) {
    throw new Error("ffmpeg produced no readable frames");
  }
  return { frames, durationSec };
}

function extractVideoAsset(asset = {}, options = {}) {
  const localPath = asset.transport?.localPath || asset.localPath || null;
  const frameCount = options.frameCount || 6;

  if (!localPath) {
    return _pendingExtraction("no local path available for extraction");
  }
  if (!fs.existsSync(localPath)) {
    return _pendingExtraction("file not found at local path");
  }

  let fileSize = 0;
  try {
    fileSize = fs.statSync(localPath).size;
  } catch (_) {
    return _pendingExtraction("could not read file size");
  }

  // No size ceiling: sampling cost is per-frame. maxFileSizeBytes is only honoured
  // when a caller explicitly sets one (some callers budget disk for frames).
  if (Number(options.maxFileSizeBytes) > 0 && fileSize > Number(options.maxFileSizeBytes)) {
    return _pendingExtraction(
      `caller capped this asset at ${Math.round(Number(options.maxFileSizeBytes) / 1048576)}MB (file is ${Math.round(fileSize / 1048576)}MB)`,
    );
  }

  try {
    const { frames, durationSec } = extractVideoFrames(localPath, {
      frameCount,
      outputDir: options.outputDir,
    });
    return {
      status: "ready",
      transcript: null,
      frames,
      truncated: false,
      meta: {
        durationSec: Number(durationSec.toFixed(2)),
        frameCount: frames.length,
        bytes: fileSize,
        mimeType: asset.mimeType || inferVideoMimeType(localPath),
        note: "frames sampled from disk; the clip itself is never loaded into memory",
      },
    };
  } catch (e) {
    return _pendingExtraction(e.message);
  }
}

module.exports = {
  extractVideoAsset,
  extractVideoFrames,
  probeDurationSec,
  inferVideoMimeType,
};
