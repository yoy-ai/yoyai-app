// ============================================================================
// [2026-11-11] screen-recorder — REAL screen recording to MP4.
//
// WHY THIS EXISTS
// ---------------
// YOY could already SEE the screen (screenshot, watch_screen frame sampling)
// but could not RECORD it. That gap blocks three real jobs:
//   1. Google CASA verification video (Google requires a screen recording of
//      the OAuth consent flow + how restricted-scope data is used).
//   2. Bug reports that need motion (flicker, focus traps, drag-drop).
//   3. Demos for the store listing / investor materials.
//
// VERIFIED ON THIS HOST (2026-11-11, macOS, ffmpeg 9.0.2):
//   ffmpeg -f avfoundation -framerate 30 -capture_cursor 1 -i "2:none" -t 2
//   → 3420x2214 h264 mp4, 474 KB, signalstats YAVG 124 (real content, not black)
//
// HONEST LIMITS (measured, not guessed):
//   - macOS only. Other platforms get a clear "unsupported" answer.
//   - The shell binary needs macOS Screen Recording (TCC) permission. If the
//     permission is missing, avfoundation prints "Input/output error" — we
//     surface that verbatim instead of a generic failure.
//   - Device indices are machine-specific. The screen is "Capture screen 0",
//     which is index 2 on this host (0/1 are cameras). We PARSE the device
//     list instead of hard-coding an index.
//   - Region crop is expressed in CAPTURED PIXEL space (Retina: 2x logical),
//     because that is what avfoundation actually hands us. We say so rather
//     than silently mis-cropping.
//   - System/loopback audio needs BlackHole; we report it as unavailable
//     instead of pretending we captured the speakers.
//
// All entry points are never-throw: they return { success:false, error }.
// ============================================================================

"use strict";

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { componentBinFor } = require("./components/component-manager");

// [DEBT 2026-11-13] ONE bounded once-log owner for the swallows below: a prose
// "non-fatal" comment is not a trace, so a failed temp dir / ffprobe probe / child
// reap let record-screen report ok with nothing said why. First hit per site warns,
// later hits only count. Same return values; no retry, guard or new control flow.
const _quietCounts = Object.create(null);
function _quiet(site, e) {
  _quietCounts[site] = (_quietCounts[site] || 0) + 1;
  if (_quietCounts[site] !== 1) return;
  console.warn?.(`[screen-recorder] ${site} failed - best-effort, continuing (${(e && e.message) || e})`);
}

const MAX_SECONDS_CAP = 1800; // 30 min hard ceiling — a runaway recorder eats disk
const DEFAULT_MAX_SECONDS = 300;
const DEFAULT_FPS = 30;

// run_id -> { child, outPath, startedAt, maxSeconds, timer, audio }
const _active = new Map();
let _runSeq = 0;

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * [COMPONENTS 2026-11-29] userData root for the components tree. Never throws:
 * outside Electron (unit tests, CLI probes) there is simply no components dir.
 */
function _userDataDir() {
  try {
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") return app.getPath("userData");
  } catch (e) {
    _quiet("electron-userdata", e);
  }
  return process.env.YOY_DATA_DIR || null;
}

/** The installed FFmpeg component path, or null. User-installed beats system PATH. */
function _ffmpegComponent() {
  return componentBinFor(_userDataDir(), "ffmpeg", "ffmpeg");
}

function _ffmpegPath() {
  const candidates = [
    // User-installed component (Settings → Components) outranks every system copy.
    _ffmpegComponent(),
    process.env.YOY_FFMPEG,
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      _quiet("candidate path unreadable, try next", e);
    }
  }
  return "ffmpeg"; // last resort — PATH lookup
}

function _ffprobePath() {
  // [COMPONENTS 2026-12-05] user-installed ffprobe component (Settings →
  // Components) outranks deriving from the ffmpeg dir / system PATH.
  const comp = componentBinFor(_userDataDir(), "ffprobe", "ffprobe");
  if (comp) return comp;
  const ff = _ffmpegPath();
  if (ff === "ffmpeg") return "ffprobe";
  const probe = path.join(path.dirname(ff), "ffprobe");
  try {
    if (fs.existsSync(probe)) return probe;
  } catch (e) {
    _quiet("ffprobe not beside ffmpeg, fall back to PATH", e);
  }
  return "ffprobe";
}

function _isMac() {
  return process.platform === "darwin";
}

/**
 * Parse `ffmpeg -f avfoundation -list_devices true -i ""` output.
 * Returns { screens: [{index,label}], audio: [{index,label}], raw }.
 */
function listDevices() {
  const out = { screens: [], audio: [], raw: "" };
  if (!_isMac()) return out;
  let text = "";
  try {
    // This command ALWAYS exits non-zero (no input file) — we only want stderr.
    text = execFileSync(_ffmpegPath(), ["-f", "avfoundation", "-list_devices", "true", "-i", ""], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15000,
    });
  } catch (e) {
    // Expected: this probe exits non-zero by design, so stderr IS the payload.
    // A probe that yielded NOTHING is the real degradation — the caller then sees
    // zero devices with no reason attached. That case goes to the bounded once-log.
    text = String((e && (e.stderr || e.stdout)) || "");
    if (!text) _quiet("listDevices probe", e);
  }
  out.raw = text;

  let mode = null;
  for (const line of text.split(/\r?\n/)) {
    if (/AVFoundation video devices:/i.test(line)) {
      mode = "video";
      continue;
    }
    if (/AVFoundation audio devices:/i.test(line)) {
      mode = "audio";
      continue;
    }
    const m = line.match(/\[(\d+)\]\s+(.+?)\s*$/);
    if (!m || !mode) continue;
    const index = Number(m[1]);
    const label = m[2].trim();
    if (mode === "video") {
      if (/capture screen/i.test(label)) out.screens.push({ index, label });
    } else {
      out.audio.push({ index, label });
    }
  }
  return out;
}

function _screenIndex(devices, requested) {
  if (Number.isInteger(requested) && requested >= 0) return requested;
  if (devices.screens.length) return devices.screens[0].index;
  return null;
}

// [DEBT 2026-11-16 queue row 5.0] single owner: audio-device selection (was 3 nested branches in start(), complexity 35 > 30 gate).
function _resolveAudio(devices, args) {
  if (args.audio !== true && args.system_audio !== true) return { idx: null };
  if (args.system_audio === true) {
    const bh = devices.audio.find((d) => /blackhole/i.test(d.label));
    if (!bh) {
      return {
        idx: null,
        error:
          "system_audio requested but no BlackHole loopback device is installed. Install BlackHole, or record without audio.",
      };
    }
    return { idx: bh.index };
  }
  const idx = devices.audio.length ? devices.audio[0].index : null;
  if (idx === null) return { idx: null, error: "audio requested but no microphone device found." };
  return { idx };
}

function _defaultOutPath() {
  const dir = path.join(os.homedir(), "YOY", "workspace", "recordings");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    _quiet("fall back to tmp below", e);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return path.join(dir, `screen-${stamp}.mp4`);
}

function _elapsedMs(rec) {
  return Date.now() - rec.startedAt;
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Report exactly what this machine can record — nothing is captured.
 */
async function capabilities(opts = {}) {
  try {
    if (!_isMac()) {
      return {
        success: false,
        available: false,
        platform: process.platform,
        note: "record_screen is macOS-only (AVFoundation). No capture engine on this platform.",
      };
    }
    const devices = listDevices();
    const ffmpeg = _ffmpegPath();
    let ffmpegOk = false;
    let version = "";
    try {
      version = execFileSync(ffmpeg, ["-version"], { encoding: "utf8", timeout: 8000 }).split("\n")[0];
      ffmpegOk = true;
    } catch (e) {
      version = `unavailable: ${e.message}`;
      // The payload already says "unavailable", but only whoever inspects the tool
      // result sees it. The once-log makes the first hit visible in the log too.
      _quiet("ffmpeg -version", e);
    }
    const screens = devices.screens;
    const blackhole = devices.audio.find((d) => /blackhole/i.test(d.label)) || null;
    const mic = devices.audio.find((d) => !/blackhole/i.test(d.label)) || null;

    let tccNote = "unknown";
    if (screens.length) {
      tccNote = "screen device enumerated — Screen Recording permission appears granted";
    } else {
      tccNote = "no screen device enumerated — Screen Recording permission likely missing";
    }

    return {
      success: true,
      available: ffmpegOk && screens.length > 0,
      platform: process.platform,
      ffmpeg,
      ffmpeg_ok: ffmpegOk,
      ffmpeg_version: version,
      screen_devices: screens,
      audio_devices: devices.audio,
      microphone: mic,
      loopback: blackhole,
      system_audio_supported: !!blackhole,
      permission_note: tccNote,
      region_unit: "captured pixels (Retina 2x logical)",
      max_seconds_cap: MAX_SECONDS_CAP,
      active_run: _active.size ? [..._active.keys()][0] : null,
    };
  } catch (e) {
    return { success: false, error: `capabilities failed: ${e.message}` };
  }
}

/**
 * Start a recording. One recording at a time — a second start() while one is
 * running is refused rather than silently forking two ffmpeg children.
 */
async function start(args = {}) {
  try {
    if (!_isMac()) {
      return {
        success: false,
        error: "record_screen is macOS-only (AVFoundation). Nothing was recorded.",
      };
    }
    if (_active.size) {
      const runningId = [..._active.keys()][0];
      return {
        success: false,
        error: `a recording is already running (run_id=${runningId}). Call record_screen {action:'stop'} first.`,
        run_id: runningId,
      };
    }

    const devices = listDevices();
    const screenIdx = _screenIndex(devices, Number.isInteger(args.display) ? args.display : null);
    if (screenIdx === null) {
      return {
        success: false,
        error:
          "no screen capture device found. Grant macOS Screen Recording permission to the YOY app / terminal, then retry. (Check with record_screen {action:'capabilities'}.)",
        screen_devices: devices.screens,
      };
    }

    const audio = _resolveAudio(devices, args);
    if (audio.error) return { success: false, error: audio.error };
    const audioIdx = audio.idx;

    const fps = Math.min(60, Math.max(5, Number(args.fps) || DEFAULT_FPS));
    const maxSeconds = Math.min(MAX_SECONDS_CAP, Math.max(1, Number(args.max_seconds) || DEFAULT_MAX_SECONDS));

    let outPath = args.output_path ? String(args.output_path) : _defaultOutPath();
    if (!path.isAbsolute(outPath)) outPath = path.resolve(process.cwd(), outPath);
    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
    } catch (e) {
      return { success: false, error: `cannot create output directory: ${e.message}` };
    }

    const ffArgs = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "avfoundation",
      "-framerate",
      String(fps),
      "-capture_cursor",
      args.capture_cursor === false ? "0" : "1",
      "-i",
      `${screenIdx}:${audioIdx === null ? "none" : audioIdx}`,
    ];

    // Region crop — captured-pixel space. Values validated so a typo cannot
    // produce a filter string that ffmpeg silently ignores.
    const r = args.region;
    if (r && typeof r === "object") {
      const w = Math.floor(Number(r.width));
      const h = Math.floor(Number(r.height));
      const x = Math.max(0, Math.floor(Number(r.x) || 0));
      const y = Math.max(0, Math.floor(Number(r.y) || 0));
      if (!(w > 1 && h > 1)) {
        return { success: false, error: "region needs numeric width and height greater than 1." };
      }
      // Force even dimensions — yuv420p rejects odd sizes.
      const we = w % 2 ? w - 1 : w;
      const he = h % 2 ? h - 1 : h;
      ffArgs.push("-vf", `crop=${we}:${he}:${x}:${y}`);
    }

    ffArgs.push(
      "-t",
      String(maxSeconds),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
    );
    if (audioIdx !== null) ffArgs.push("-c:a", "aac", "-b:a", "128k");
    ffArgs.push(outPath);

    const child = spawn(_ffmpegPath(), ffArgs, { stdio: ["pipe", "ignore", "pipe"] });
    const runId = `rec-${Date.now().toString(36)}-${++_runSeq}`;
    const rec = {
      child,
      outPath,
      startedAt: Date.now(),
      maxSeconds,
      audio: audioIdx !== null,
      stderr: "",
      timer: null,
      finished: false,
    };
    _active.set(runId, rec);

    child.stderr.on("data", (buf) => {
      rec.stderr += buf.toString();
      if (rec.stderr.length > 8000) rec.stderr = rec.stderr.slice(-8000);
    });

    // W70: a spawn() with a missing/unreadable ffmpeg binary emits 'error'
    // (ENOENT) on a later tick. With no listener that becomes an uncaught
    // exception that kills the whole main process instead of failing this one
    // recording (same crash class the child-error audit guard exists for).
    child.on("error", (err) => {
      rec.finished = true;
      if (rec.timer) clearTimeout(rec.timer);
      _active.delete(runId);
      rec.spawnError = err && err.message ? String(err.message) : String(err);
    });

    // Auto-stop guard so a forgotten recording cannot fill the disk.
    rec.timer = setTimeout(
      () => {
        _finish(runId).catch((e) => _quiet("auto-stop finish", e));
      },
      maxSeconds * 1000 + 1500,
    );

    child.on("exit", () => {
      rec.finished = true;
      if (rec.timer) clearTimeout(rec.timer);
      _active.delete(runId);
    });

    // Early death detection — ffmpeg rejects a bad device within ~300ms and
    // would otherwise look like a successful start.
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (rec.finished) {
      _active.delete(runId);
      const spawnDetail = rec.spawnError
        ? `ffmpeg failed to launch: ${rec.spawnError} (tried: ${_ffmpegPath()})`
        : rec.stderr.trim() || "ffmpeg exited immediately";
      return {
        success: false,
        error: `recording failed to start: ${spawnDetail}`,
        hint: rec.spawnError
          ? "FFmpeg is not installed, so screen recording is unavailable. Open Settings → Capabilities → Components to install FFmpeg (optional, GPL build, ~25 MB) from the official publisher — no restart needed. Advanced users can instead set YOY_FFMPEG to an absolute path."
          : "Usually macOS Screen Recording permission. Run record_screen {action:'capabilities'}.",
      };
    }

    return {
      success: true,
      run_id: runId,
      path: outPath,
      screen_device: screenIdx,
      audio_device: audioIdx,
      fps,
      max_seconds: maxSeconds,
      message: `Recording started → ${outPath}. Call record_screen {action:'stop'} to finish (auto-stops at ${maxSeconds}s).`,
    };
  } catch (e) {
    return { success: false, error: `start failed: ${e.message}` };
  }
}

/**
 * Ask ffmpeg to finalize the file (writes the MP4 moov atom), then measure it.
 */
function _finish(runId) {
  return new Promise((resolve) => {
    const rec = _active.get(runId);
    if (!rec) {
      resolve({ success: false, error: `no active recording with run_id=${runId}` });
      return;
    }
    const done = (result) => resolve(result);

    const closeTimer = setTimeout(() => {
      try {
        rec.child.kill("SIGKILL");
      } catch (e) {
        _quiet("process already gone", e);
      }
      _active.delete(runId);
      done({
        success: false,
        error: "ffmpeg did not finalize within 8s — killed. File may be unplayable.",
        path: rec.outPath,
        stderr_tail: rec.stderr.slice(-500),
      });
    }, 8000);

    rec.child.once("exit", () => {
      clearTimeout(closeTimer);
      if (rec.timer) clearTimeout(rec.timer);
      _active.delete(runId);
      let bytes = 0;
      let durationSec = null;
      try {
        bytes = fs.statSync(rec.outPath).size;
      } catch (e) {
        _quiet("file missing — reported below via bytes=0", e);
      }
      // Prefer ffprobe truth over wall-clock guess.
      try {
        const out = execFileSync(
          _ffprobePath(),
          ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", rec.outPath],
          { encoding: "utf8", timeout: 10000 },
        );
        const d = Number(String(out).trim());
        if (Number.isFinite(d) && d > 0) durationSec = Math.round(d * 100) / 100;
      } catch (e) {
        // Falling back to wall-clock makes duration_sec an estimate; say so once.
        _quiet("ffprobe duration", e);
        durationSec = Math.round(_elapsedMs(rec) / 100) / 100;
      }
      done({
        success: bytes > 1024,
        path: rec.outPath,
        bytes,
        mb: Math.round((bytes / (1024 * 1024)) * 100) / 100,
        duration_sec: durationSec,
        had_audio: rec.audio,
        error: bytes > 1024 ? undefined : "recording file is empty or too small to be valid",
        stderr_tail: bytes > 1024 ? undefined : rec.stderr.slice(-500),
      });
    });

    // "q" on stdin makes ffmpeg flush and finalize cleanly (SIGINT also works
    // but can truncate the moov atom on some builds).
    try {
      if (rec.child.stdin && !rec.child.stdin.destroyed) {
        rec.child.stdin.write("q");
        rec.child.stdin.end();
      } else {
        rec.child.kill("SIGINT");
      }
    } catch {
      try {
        rec.child.kill("SIGINT");
      } catch (e) {
        _quiet("child already exited", e);
      }
    }
  });
}

async function stop(args = {}) {
  try {
    let runId = args.run_id;
    if (!runId) {
      if (!_active.size) return { success: false, error: "no recording is running." };
      runId = [..._active.keys()][0];
    }
    const r = await _finish(runId);
    return { ...r, run_id: runId };
  } catch (e) {
    return { success: false, error: `stop failed: ${e.message}` };
  }
}

async function status(args = {}) {
  try {
    if (!_active.size) return { success: true, running: false };
    const out = [];
    for (const [runId, rec] of _active.entries()) {
      if (args.run_id && args.run_id !== runId) continue;
      out.push({
        run_id: runId,
        running: !rec.finished,
        path: rec.outPath,
        elapsed_sec: Math.round(_elapsedMs(rec) / 1000),
        max_seconds: rec.maxSeconds,
        had_audio: rec.audio,
      });
    }
    return out.length ? { success: true, running: true, recordings: out } : { success: true, running: false };
  } catch (e) {
    return { success: false, error: `status failed: ${e.message}` };
  }
}

// Never leave an orphan ffmpeg behind when YOY exits.
function _killAll() {
  for (const [, rec] of _active.entries()) {
    try {
      rec.child.kill("SIGKILL");
    } catch (e) {
      _quiet("already dead", e);
    }
    if (rec.timer) clearTimeout(rec.timer);
  }
  _active.clear();
}
process.once("exit", _killAll);
process.once("SIGINT", _killAll);

module.exports = {
  capabilities,
  start,
  stop,
  status,
  listDevices,
  _active,
  _killAll,
  // exported for the components-resolver test (Settings → Components wiring)
  _ffmpegPath,
  _ffmpegComponent,
  _ffprobePath,
};
