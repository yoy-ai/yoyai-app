/**
 * Media Convert IPC - R2: transcode mov/avi/mkv/wmv -> mp4 (H.264/AAC)
 * so chatroom rich cards can play them inline. One-shot; output in tmpdir.
 * ffmpeg resolution: central resolver (src/ipc/ffmpeg-resolver.js):
 *   legacy bundled static -> opt-in/user ffmpeg -> system PATH. GPL-safe:
 *   new installs ship WITHOUT the GPL+nonfree ffmpeg-static binary.
 */
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");

const { resolveFfmpeg, invalidateCache } = require("./ffmpeg-resolver.js");
const boundary = require("../runtime/util/boundary-fs");
function _resolveFfmpeg() {
  // Central resolver: bundled-legacy -> opt-in/user locations -> system PATH.
  // Falls back to bare "ffmpeg" name so execFile uses PATH as last resort.
  return resolveFfmpeg() || "ffmpeg";
}

function register(ipcMain, deps) {
  if (!ipcMain || typeof ipcMain.handle !== "function") return;
  ipcMain.handle("media:to-mp4", async (_e, params) => {
    try {
      const src = params && params.src;
      if (!src || !boundary.exists(src)) return { success: false, error: "source-missing" };
      const ext = path.extname(src).toLowerCase();
      if (![".mov", ".avi", ".mkv", ".wmv", ".m4v", ".flv"].includes(ext)) {
        return { success: false, error: "unsupported-ext" };
      }
      const out = path.join(os.tmpdir(), "yoy-conv-" + crypto.randomUUID() + ".mp4");
      const ff = _resolveFfmpeg();
      await new Promise((resolve, reject) => {
        execFile(
          ff,
          [
            "-y",
            "-i",
            src,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            out,
          ],
          { timeout: 180000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
          (err, _so, se) => {
            if (err) return reject(new Error(String(se || err.message || "").slice(0, 400)));
            resolve();
          },
        );
      });
      if (!boundary.exists(out) || boundary.stat(out).size === 0) return { success: false, error: "convert-failed" };
      const posixOut = out.split(path.sep).join("/");
      const url = "file://" + (process.platform === "win32" && /^[a-zA-Z]:/.test(posixOut) ? "/" : "") + encodeURI(posixOut).replace(/#/g, "%23");
      return { success: true, path: out, url };
    } catch (err) {
      return { success: false, error: String((err && err.message) || err).slice(0, 300) };
    }
  });
}

module.exports = { register };
