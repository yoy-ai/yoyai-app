/**
 * relay-video-proxy.js — inline playable proxies for non-web video containers.
 *
 * Why: the chatroom rich card can only play what Chromium can decode (mp4/webm).
 * .mov/.avi/.mkv files used to fall back to a dead "preparing inline preview…"
 * placeholder (Boss: "every multimedia file should preview in the card").
 *
 * What: when ffmpeg is on PATH, transcode a bounded, low-bitrate H.264/AAC MP4
 * proxy into a temp cache keyed by (path, mtime, size). Callers then point the
 * <video> element at the proxy. Missing ffmpeg / failure returns null — the
 * renderer keeps its graceful fallback, nothing throws.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PROXY_EXTS = new Set([".mov", ".avi", ".mkv", ".m4v", ".wmv", ".flv"]);
const PROXY_TIMEOUT_MS = 120000; // bounded: kill ffmpeg rather than hang a card
const PROXY_MAX_SECONDS = 300; // first 5 minutes is enough for a preview

const _cacheDir = () => path.join(os.tmpdir(), "yoy-video-proxy");

function _keyFor(filePath, stat) {
  return crypto
    .createHash("sha1")
    .update(filePath + ":" + stat.mtimeMs + ":" + stat.size)
    .digest("hex")
    .slice(0, 20);
}

function _ffmpegArgs(src, out) {
  return [
    "-y",
    "-loglevel",
    "error",
    "-i",
    src,
    "-t",
    String(PROXY_MAX_SECONDS),
    "-vf",
    "scale='min(1280,iw)':-2",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "26",
    "-c:a",
    "aac",
    "-b:a",
    "96k",
    "-movflags",
    "+faststart",
    out,
  ];
}

/**
 * Returns an absolute proxy MP4 path, or null when no proxy is possible.
 * Cached: repeat calls for the same unchanged file return the same path.
 */
function videoProxyFor(filePath) {
  if (!filePath) return Promise.resolve(null);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_statErr) {
    // file missing/unreadable — no proxy, caller falls back
    return Promise.resolve(null);
  }
  const dir = _cacheDir();
  const out = path.join(dir, _keyFor(filePath, stat) + ".mp4");
  try {
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return Promise.resolve(out);
  } catch (_cacheErr) {
    console.warn("[video-proxy] cache probe failed:", _cacheErr && _cacheErr.message);
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_mkdirErr) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    let child;
    try {
      child = spawn("ffmpeg", _ffmpegArgs(filePath, out), { stdio: "ignore" });
    } catch (_spawnErr) {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch (_killErr) {
        console.warn("[video-proxy] kill after timeout failed:", _killErr && _killErr.message);
      }
      finish(null);
    }, PROXY_TIMEOUT_MS);
    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        try {
          if (fs.statSync(out).size > 0) {
            finish(out);
            return;
          }
        } catch (_statOutErr) {
          console.warn("[video-proxy] proxy stat failed:", _statOutErr && _statOutErr.message);
        }
      }
      finish(null);
    });
  });
}

module.exports = { videoProxyFor, PROXY_EXTS };
