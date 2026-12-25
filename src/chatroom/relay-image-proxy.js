/**
 * relay-image-proxy.js — inline previewable JPEG proxies for HEIC/HEIF photos.
 *
 * Why: the chatroom rich card renders photos with <img>, but Chromium cannot
 * decode HEIC/HEIF (the default iPhone photo format). A dropped .heic used to
 * show nothing (no rich card at all). Boss: "every multimedia file should
 * preview in the card".
 *
 * What: convert a bounded HEIC/HEIF to JPEG once, into a temp cache keyed by
 * (path, mtime, size). macOS `sips` is the primary decoder (builtin, ~50ms);
 * ffmpeg is the fallback. Missing both / failure returns null — the caller
 * keeps its graceful fallback, nothing throws.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PROXY_EXTS = new Set([".heic", ".heif"]);
const PROXY_TIMEOUT_MS = 30000; // bounded: kill the converter rather than hang a card
const PROXY_MAX_DIM = 2048; // enough for a full-width card + lightbox

const _cacheDir = () => path.join(os.tmpdir(), "yoy-image-proxy");

function _keyFor(filePath, stat) {
  return crypto
    .createHash("sha1")
    .update(filePath + ":" + stat.mtimeMs + ":" + stat.size)
    .digest("hex")
    .slice(0, 20);
}

function _sipsArgs(src, out) {
  return ["-s", "format", "jpeg", "-s", "formatOptions", "85", "-Z", String(PROXY_MAX_DIM), src, "--out", out];
}

function _ffmpegArgs(src, out) {
  return ["-y", "-loglevel", "error", "-i", src, "-frames:v", "1", "-q:v", "4", out];
}

function _run(cmd, args) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: "ignore" });
    } catch (_spawnErr) {
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch (_killErr) {
        console.warn("[image-proxy] kill after timeout failed:", _killErr && _killErr.message);
      }
      finish(false);
    }, PROXY_TIMEOUT_MS);
    child.on("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0);
    });
  });
}

/**
 * Returns an absolute JPEG proxy path, or null when no proxy is possible.
 * Cached: repeat calls for the same unchanged file return the same path.
 */
async function imageProxyFor(filePath) {
  if (!filePath) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_statErr) {
    // file missing/unreadable — no proxy, caller falls back
    return null;
  }
  const dir = _cacheDir();
  const out = path.join(dir, _keyFor(filePath, stat) + ".jpg");
  try {
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return out;
  } catch (_cacheErr) {
    console.warn("[image-proxy] cache probe failed:", _cacheErr && _cacheErr.message);
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_mkdirErr) {
    return null;
  }
  const ok = (await _run("sips", _sipsArgs(filePath, out))) || (await _run("ffmpeg", _ffmpegArgs(filePath, out)));
  if (!ok) return null;
  try {
    if (fs.statSync(out).size > 0) return out;
  } catch (_statOutErr) {
    console.warn("[image-proxy] proxy stat failed:", _statOutErr && _statOutErr.message);
  }
  return null;
}

module.exports = { imageProxyFor, PROXY_EXTS };
