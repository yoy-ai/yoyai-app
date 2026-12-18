/**
 * screencapture-native.js — macOS native capture tier for take_screenshot.
 *
 * [P3-140 2026-10-31] WHY THIS EXISTS
 *
 * Fleet evidence, live on the MacBook (Brian + DavidParker, 2026-10-31):
 *
 *   04:21:21Z take_screenshot {"app":"Preview"}          → ZERO capturable displays
 *   08:17:41Z perceive        (Stripe dashboard)         → same, capture failed
 *   09:20:03Z take_screenshot {"app":"Google Chrome"}    → same
 *   09:20:42Z perceive        (Supabase sign-in)         → same
 *   09:23:43Z take_screenshot {"app":"Google Chrome"}    → same
 *
 * Every row carried the same diagnosis: "4-5 capturable window(s) DO exist, so
 * this is NOT a permission problem: the display is asleep, the Mac is locked, or
 * YOY has no console session. Wake it (`caffeinate -u -t 5`), then retry."
 * Brian obeyed it three times in three minutes and stayed blind.
 *
 * The diagnosis was wrong, and it was measured wrong. Ground truth from the same
 * machine, minutes after those rows, in Electron 34.4.0:
 *
 *   desktopCapturer.getSources({types:["screen"]})   → 0 sources
 *   desktopCapturer.getSources({types:["window"]})   → 5 sources, but every
 *                                                      thumbnail is 0x0 / 0 bytes
 *   systemPreferences.getMediaAccessStatus("screen") → "granted"
 *   /usr/sbin/screencapture -x -t png …              → 3420x2214 RGBA PNG, 141 KB
 *
 * So: permission was granted, the display was awake and unlocked, the window
 * list proves nothing (it enumerates with EMPTY thumbnails even when capture is
 * broken), and the OS could still capture the screen perfectly — only Electron's
 * desktopCapturer was dead. "Windows exist ⇒ not a permission problem ⇒ wake the
 * display" inverted all three facts and produced three wasted turns.
 *
 * The fix is not another sentence: it is a tier that still works when Electron's
 * capture path does not. Native `screencapture` returns full retina pixels, it is
 * what the region/zoom path already needs, and it is one execFile away.
 *
 * Contract: success means a real, non-empty PNG on disk — never "the process
 * exited 0". A zero-byte or non-PNG file is reported as a failure with the
 * measured reason, because a silent empty capture would put the agent back in
 * front of a blind vision pass (P3-77: a dead capability must say it is dead).
 */
const fs = require("fs");
const boundary = require("../runtime/util/boundary-fs");
const { execFile } = require("child_process");

const SCREENCAPTURE_BIN = "/usr/sbin/screencapture";
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Anything under 1 KB cannot be a real screen frame; macOS writes a 0-byte file
// when the capture is refused, and a header-only file on some TCC failures.
const MIN_USABLE_BYTES = 1024;

/**
 * Read the PNG header without loading the image. Returns null when the file is
 * not a usable PNG, so callers can name the real reason instead of assuming.
 */
function inspectPng(filePath) {
  let buf;
  try {
    const st = boundary.stat(filePath);
    if (!st.isFile() || st.size < MIN_USABLE_BYTES) {
      return {
        ok: false,
        reason:
          st.size === 0
            ? "the capture file is 0 bytes (macOS refused the frame)"
            : `the capture file is only ${st.size} bytes`,
        bytes: st.size,
      };
    }
    // 8-byte magic + IHDR length/type + 8 bytes of width/height
    const fd = boundary.open(filePath, "r");
    try {
      buf = Buffer.alloc(33);
      fs.readSync(fd, buf, 0, 33, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
      return { ok: false, reason: "the capture file is not a PNG", bytes: st.size };
    }
    return {
      ok: true,
      bytes: st.size,
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  } catch (e) {
    return { ok: false, reason: `the capture file is unreadable (${e.message})`, bytes: 0 };
  }
}

function _run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === "number" ? err.code : err ? -1 : 0,
          killed: !!(err && err.killed),
          stderr: String(stderr || "").trim(),
          stdout: String(stdout || "").trim(),
        });
      });
    } catch (e) {
      resolve({ ok: false, code: -1, killed: false, stderr: e.message, stdout: "" });
    }
  });
}

/**
 * Capture the whole screen with the OS binary.
 *
 * @param {object} opts
 * @param {string} opts.destPath   absolute path to write the PNG to
 * @param {string} [opts.platform] defaults to process.platform
 * @param {number} [opts.timeoutMs] hard kill (default 8000; the tool's own guard is 10s)
 * @param {Function} [opts.runner]   injection seam for tests: (cmd,args,timeoutMs)=>Promise
 * @returns {Promise<{success:boolean,path?:string,via?:string,bytes?:number,width?:number,height?:number,error?:string}>}
 */
async function captureWithScreencapture(opts = {}) {
  const platform = opts.platform || process.platform;
  const destPath = opts.destPath;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 8000;
  const runner = typeof opts.runner === "function" ? opts.runner : _run;

  if (platform !== "darwin") {
    return {
      success: false,
      error: `native screencapture is macOS-only (this host is ${platform})`,
    };
  }
  if (!destPath) {
    return { success: false, error: "native screencapture needs a destination path" };
  }

  // Never hand back a stale frame from an earlier attempt.
  try {
    fs.rmSync(destPath, { force: true });
  } catch (e) {
    return {
      success: false,
      error: `could not clear the previous capture file first (${e.message})`,
    };
  }

  const res = await runner(SCREENCAPTURE_BIN, ["-x", "-t", "png", destPath], timeoutMs);

  const head = res.ok
    ? "`screencapture -x` exited 0 but "
    : res.killed
      ? `\`screencapture -x\` was killed after ${timeoutMs} ms and `
      : `\`screencapture -x\` failed (exit ${res.code}) and `;

  if (!res.ok && !res.killed) {
    const detail = res.stderr ? `: ${res.stderr}` : "";
    return { success: false, error: `${head}produced no frame${detail}` };
  }

  const info = inspectPng(destPath);
  if (!info.ok) {
    return {
      success: false,
      error: `${head}left no usable frame — ${info.reason}`,
    };
  }
  return {
    success: true,
    path: destPath,
    via: "screencapture",
    bytes: info.bytes,
    width: info.width,
    height: info.height,
  };
}

module.exports = {
  SCREENCAPTURE_BIN,
  MIN_USABLE_BYTES,
  inspectPng,
  captureWithScreencapture,
};
