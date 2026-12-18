/**
 * ffmpeg IPC Handlers — extracted from main.js (Wave 3)
 * Handles video/audio processing via ffmpeg CLI
 *
 * BOSS DIRECTIVE 2026-09-18 (licence compliance): all handlers resolve the
 * binary via the central resolver (src/ipc/ffmpeg-resolver.js). The GPL-3.0
 * +nonfree ffmpeg-static build is NO LONGER bundled in new installs — users
 * get the free opt-in engine flow instead. Legacy bundled copies still work
 * (transitional), then user-installed ffmpeg, then system PATH.
 *
 * SECURITY (D38-F001, 2026-10-14): handlers previously built shell command
 * strings with `exec(\`"${ff}" -y -i "${inputPath}" ...\`)`. `exec` spawns a
 * shell, so a renderer-supplied path containing a double-quote (or a numeric
 * field containing `;`/`&`) executed arbitrary commands. Per the locked
 * R05/D32 contract ("NEVER build a shell command from user content") and to
 * match the already-hardened sibling media-convert-handler.js, every handler
 * now uses the array form `execFile(ff, argv)` (no shell) with validated
 * numeric/time arguments.
 *
 * Handlers:
 *   ffmpeg.info         — availability status + opt-in data (no actions)
 *   ffmpeg.optInInstall — open official ffmpeg download page (free engine)
 *   ffmpeg.invalidate   — re-scan after user installs (called post-install)
 *   ffmpeg.compress / extractAudio / thumbnail / trim / convert — actions
 */
const { execFile } = require("child_process");
const { getFfmpegStatus, resolveFfmpeg, invalidateCache } = require("./ffmpeg-resolver.js");

/** Coerce to a finite number, else fallback. Prevents numeric-field injection. */
function _num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Allow only ffmpeg time syntax (digits, colon, dot); else fallback. */
function _time(v, fallback) {
  return typeof v === "string" && /^[0-9:.]+$/.test(v) ? v : fallback;
}

/**
 * @param {import("electron").IpcMain} ipcMain
 */
function registerFfmpegHandlers(ipcMain) {
  ipcMain.handle("ffmpeg.info", async () => getFfmpegStatus());

  // Free media-engine opt-in: opens the OFFICIAL ffmpeg download page.
  // YOY never downloads or redistributes the binary itself (GPL+nonfree safe).
  ipcMain.handle("ffmpeg.optInInstall", async () => {
    const st = getFfmpegStatus();
    if (st.available) return { success: true, alreadyAvailable: true, path: st.path };
    const { shell: electronShell } = require("electron");
    const url =
      (st.optIn && st.optIn.url) ||
      (process.platform === "win32" ? "https://www.gyan.dev/ffmpeg/builds/" : "https://evermeet.cx/ffmpeg/"); // [2026-11-09] binary page, not source page
    try {
      await electronShell.openExternal(url);
      return { success: true, opened: url };
    } catch (err) {
      return { success: false, error: String((err && err.message) || err).slice(0, 200) };
    }
  });

  ipcMain.handle("ffmpeg.invalidate", async () => {
    invalidateCache();
    return getFfmpegStatus();
  });

  ipcMain.handle("ffmpeg.compress", async (e, { inputPath, outputPath, crf }) => {
    const ff = resolveFfmpeg();
    if (!ff) return { success: false, error: "ffmpeg-missing", optIn: true };
    const q = _num(crf, 23);
    return new Promise((resolve, reject) => {
      execFile(
        ff,
        ["-y", "-i", inputPath, "-crf", String(q), "-preset", "fast", outputPath],
        { windowsHide: true },
        (err, out, stderr) => {
          if (err) reject(new Error(stderr || err.message));
          else resolve({ success: true, outputPath });
        },
      );
    });
  });

  ipcMain.handle("ffmpeg.extractAudio", async (e, { inputPath, outputPath }) => {
    const ff = resolveFfmpeg();
    if (!ff) return { success: false, error: "ffmpeg-missing", optIn: true };
    const op = outputPath || String(inputPath).replace(/\.[^.]+$/, ".mp3");
    return new Promise((resolve, reject) => {
      execFile(ff, ["-y", "-i", inputPath, "-q:a", "0", "-map", "a", op], { windowsHide: true }, (err, out, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve({ success: true, outputPath: op });
      });
    });
  });

  ipcMain.handle("ffmpeg.thumbnail", async (e, { inputPath, outputPath, time }) => {
    const ff = resolveFfmpeg();
    if (!ff) return { success: false, error: "ffmpeg-missing", optIn: true };
    const t = _time(time, "00:00:05");
    const op = outputPath || String(inputPath).replace(/\.[^.]+$/, "_thumb.jpg");
    return new Promise((resolve, reject) => {
      execFile(
        ff,
        ["-y", "-i", inputPath, "-ss", t, "-vframes", "1", op],
        { windowsHide: true },
        (err, out, stderr) => {
          if (err) reject(new Error(stderr || err.message));
          else resolve({ success: true, outputPath: op });
        },
      );
    });
  });

  ipcMain.handle("ffmpeg.trim", async (e, { inputPath, outputPath, start, duration }) => {
    const ff = resolveFfmpeg();
    if (!ff) return { success: false, error: "ffmpeg-missing", optIn: true };
    const ss = _num(start, 0);
    const args = ["-y", "-i", inputPath, "-ss", String(ss)];
    if (duration !== undefined && duration !== null && duration !== "") args.push("-t", String(_num(duration, 0)));
    args.push("-c", "copy", outputPath);
    return new Promise((resolve, reject) => {
      execFile(ff, args, { windowsHide: true }, (err, out, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve({ success: true, outputPath });
      });
    });
  });

  ipcMain.handle("ffmpeg.convert", async (e, { inputPath, outputPath }) => {
    const ff = resolveFfmpeg();
    if (!ff) return { success: false, error: "ffmpeg-missing", optIn: true };
    return new Promise((resolve, reject) => {
      execFile(ff, ["-y", "-i", inputPath, outputPath], { windowsHide: true }, (err, out, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve({ success: true, outputPath });
      });
    });
  });
}

module.exports = { registerFfmpegHandlers };
