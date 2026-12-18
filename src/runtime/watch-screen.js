"use strict";
/**
 * watch-screen.js — [W85] Screen watching: frames + audio → understanding.
 *
 * WHY THIS MODULE EXISTS (read before changing anything):
 * -----------------------------------------------------------------------------
 * ffmpeg CAN record the screen in theory (`-f avfoundation -i "2:none"`), but on
 * this machine that call HANGS FOREVER: macOS TCC attributes Screen Recording to
 * the *shell subprocess*, which has no grant, so the device open blocks and never
 * returns. A naive implementation therefore burns the whole 120s tool budget and
 * reports nothing. Verified 2026-10-20: `screencapture -x` from shell returns
 * "could not create image from display"; ffmpeg's avfoundation open blocks.
 *
 * The permission DOES exist one layer up: the Electron main process (nut.js or
 * desktopCapturer) captures screens fine — that is why take_screenshot works.
 * So this module never shells out for pixels. It asks the caller to inject an
 * in-process frame grabber (`captureFrame`). If none is injected, it fails FAST
 * with a clear reason instead of hanging.
 *
 * Audio is the mirror image: microphone capture from shell WORKS (verified:
 * ffmpeg `-f avfoundation -i ":0" -t 2` produced a 171KB wav). System/loopback
 * audio (i.e. "what the speakers are playing") needs a virtual device
 * (BlackHole/Loopback) that is not installed — reported honestly, never faked.
 *
 * Design rules baked in:
 *   1. Never block a tool call for minutes — capture is bounded, ffmpeg calls run
 *      under a watchdog that SIGKILLs on timeout.
 *   2. Never claim sight we do not have. Result always states which channels
 *      actually produced data.
 *   3. Temp dirs are per-runId and swept; frames are deduped by scene change so
 *      we spend vision tokens on distinct moments only.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

let logger;
try {
  logger = require("./logger");
} catch (_) {
  // optional: logger may not exist during early boot — console fallback is intentional
  logger = console;
}

// Reuse the video pipeline: frame analysis + transcript chunking already exist
// and are battle-tested. We only add the *screen* input source.
let vu = null;
try {
  vu = require("./video-understander");
} catch (e) {
  logger.warn?.("[watch-screen] video-understander unavailable:", e.message);
}

const LIMITS = {
  maxDurationSec: 120,
  defaultDurationSec: 8,
  minDurationSec: 2,
  maxFps: 4,
  defaultFps: 1,
  maxRawFrames: 96,
  maxKeyframes: 24,
  sceneThreshold: 0.15,
  frameScale: 768,
  captureFrameTimeoutMs: 8000,
  audioDevice: "0",
  audioTimeoutMs: 30000,
  maxAudioBytes: 50 * 1024 * 1024,
  defaultWhisperModel: (vu && vu.LIMITS && vu.LIMITS.defaultWhisperModel) || "large-v3-turbo",
};

const LOOPBACK_PATTERNS = [/blackhole/i, /loopback/i, /soundflower/i, /vb-?cable/i, /aggregate/i];
// single owner: the two hand-copied TCC grant hints had drifted apart — one canonical text now
const SCREEN_GRANT_HINT = "Grant Screen Recording to YOY (System Settings → Privacy & Security → Screen Recording), then restart YOY.";

// ── process helpers ──────────────────────────────────────────────────────────

/**
 * Size of a file, or 0 when it is missing/unreadable.
 * Single owner: three call sites used to repeat this identical try/catch,
 * each swallowing the failure with no trace at all.
 */
function fileSize(p) {
  try {
    return fs.statSync(p).size;
  } catch (e) {
    logger.debug?.(`[watch-screen] stat failed for ${path.basename(p)}: ${e.message}`);
    return 0;
  }
}

function which(bin) {
  const r = spawnSync("bash", ["-lc", `command -v ${bin} || true`], { encoding: "utf8" });
  return (r.stdout || "").trim() || null;
}

/**
 * Run a command with a hard watchdog. Unlike exec's timeout (which only sends
 * SIGTERM and can be ignored by a process blocked in a driver open), this
 * escalates to SIGKILL so a TCC-blocked device open can never wedge us.
 */
function runWatchdog(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ ok: false, killed: false, code: null, stdout: "", stderr: e.message });
    }
    let stdout = "";
    let stderr = "";
    let killed = false;
    const cap = (s) => (s.length > 20000 ? s.slice(-20000) : s);
    child.stdout?.on("data", (d) => (stdout = cap(stdout + d.toString())));
    child.stderr?.on("data", (d) => (stderr = cap(stderr + d.toString())));

    const timer = setTimeout(
      () => {
        killed = true;
        try {
          child.kill("SIGKILL");
        } catch (e) {
          // best-effort: process may have exited between the check and the kill
          logger.debug?.(`[watch-screen] SIGKILL skipped, child already exited: ${e.message}`);
        }
      },
      Math.max(1000, timeoutMs),
    );

    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, killed, code: null, stdout, stderr: cap(stderr + "\n" + e.message) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !killed, killed, code, stdout, stderr });
    });
  });
}

// ── device / permission discovery ────────────────────────────────────────────

let _deviceCache = null;

/** Parse `ffmpeg -f avfoundation -list_devices true -i ""` into {video, audio}. */
function listAvfDevices({ force = false } = {}) {
  if (_deviceCache && !force) return _deviceCache;
  if (!which("ffmpeg")) {
    _deviceCache = { video: [], audio: [], error: "ffmpeg not installed" };
    return _deviceCache;
  }
  const r = spawnSync("ffmpeg", ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
    encoding: "utf8",
    timeout: 15000,
  });
  const text = `${r.stderr || ""}${r.stdout || ""}`;
  const video = [];
  const audio = [];
  let section = null;
  for (const line of text.split(/\r?\n/)) {
    if (/AVFoundation video devices:/i.test(line)) {
      section = video;
      continue;
    }
    if (/AVFoundation audio devices:/i.test(line)) {
      section = audio;
      continue;
    }
    const m = line.match(/\]\s*\[(\d+)\]\s+(.+?)\s*$/);
    if (m && section) section.push({ index: Number(m[1]), name: m[2].trim() });
  }
  _deviceCache = { video, audio, error: null };
  return _deviceCache;
}

/** Screen capture device index (e.g. "Capture screen 0"), or null. */
function screenDeviceIndex() {
  const d = listAvfDevices();
  const hit = d.video.find((v) => /capture screen/i.test(v.name));
  return hit ? hit.index : null;
}

/** Loopback / virtual audio device used to capture system output, or null. */
function loopbackDevice() {
  const d = listAvfDevices();
  const hit = d.audio.find((a) => LOOPBACK_PATTERNS.some((re) => re.test(a.name)));
  return hit || null;
}

/** First physical microphone, or null. */
function micDevice() {
  const d = listAvfDevices();
  if (!d.audio.length) return null;
  const loop = loopbackDevice();
  const phys = d.audio.find((a) => a !== loop && !LOOPBACK_PATTERNS.some((re) => re.test(a.name)));
  return phys || d.audio[0];
}

// Shell-side screen capture is permission-blocked on macOS (see header). We probe
// once and cache the verdict so a missing TCC grant costs ~6s total, not per call.
let _shellScreenCache = null;

async function probeShellScreenPermission({ force = false } = {}) {
  if (_shellScreenCache && !force) return _shellScreenCache;
  const dev = screenDeviceIndex();
  if (dev == null) {
    _shellScreenCache = { granted: false, reason: "NO_SCREEN_DEVICE", deviceIndex: null };
    return _shellScreenCache;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-screenprobe-"));
  const out = path.join(dir, "probe.mp4");
  try {
    const r = await runWatchdog(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "avfoundation",
        "-framerate",
        "10",
        "-i",
        `${dev}:none`,
        "-t",
        "1.5",
        "-pix_fmt",
        "yuv420p",
        "-vcodec",
        "libx264",
        "-preset",
        "ultrafast",
        "-y",
        out,
      ],
      6000,
    );
    const bytes = fileSize(out);
    const granted = bytes > 1000;
    _shellScreenCache = {
      granted,
      reason: granted ? "OK" : r.killed ? "PERMISSION_DENIED" : "CAPTURE_FAILED",
      deviceIndex: dev,
      bytes,
      hint: granted ? null : SCREEN_GRANT_HINT,
    };
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      // best-effort cleanup: probe dir is tiny and TMPDIR is system-managed
      logger.debug?.(`[watch-screen] probe dir cleanup failed: ${e.message}`);
    }
  }
  return _shellScreenCache;
}

/** Honest capability report — what this machine can and cannot watch. */
async function capabilities({ probe = false } = {}) {
  const dev = listAvfDevices();
  const loop = loopbackDevice();
  const mic = micDevice();
  let screenPermission = { granted: null, reason: "NOT_PROBED" };
  if (probe) screenPermission = await probeShellScreenPermission();
  return {
    ffmpeg: which("ffmpeg"),
    ffprobe: which("ffprobe"),
    whisper: which("whisper"),
    ytDlp: which("yt-dlp"),
    screenDeviceIndex: screenDeviceIndex(),
    micDevice: mic,
    loopbackDevice: loop,
    audioDevices: dev.audio,
    videoDevices: dev.video,
    // Frames are captured in-process (Electron/nut), audio via ffmpeg.
    frameChannel: "in-process (nut.js / desktopCapturer) — shell screen capture is TCC-blocked",
    micChannel: mic ? "ffmpeg avfoundation (works from shell)" : "unavailable",
    systemAudioChannel: loop
      ? `ffmpeg avfoundation via ${loop.name}`
      : "UNAVAILABLE — install BlackHole (brew install blackhole-2ch) + a Multi-Output Device",
    shellScreenPermission: screenPermission,
  };
}

// ── workspace / tmp ──────────────────────────────────────────────────────────

function runDir(runId) {
  return path.join(os.tmpdir(), `yoy-screen-${runId}`);
}

/** Remove screen temp dirs older than maxAgeMs (best-effort, never throws). */
function sweepTmp({ maxAgeMs = 2 * 60 * 60 * 1000 } = {}) {
  const removed = [];
  let kept = 0;
  try {
    const base = os.tmpdir();
    for (const name of fs.readdirSync(base)) {
      if (!name.startsWith("yoy-screen-")) continue;
      const p = path.join(base, name);
      try {
        const st = fs.statSync(p);
        if (Date.now() - st.mtimeMs > maxAgeMs) {
          fs.rmSync(p, { recursive: true, force: true });
          removed.push(name);
        } else kept++;
      } catch (e) {
        // non-fatal: dir vanished between readdir and stat — sweep skips it
        logger.debug?.(`[watch-screen] sweep skipped this dir: ${e.message}`);
      }
    }
  } catch (e) {
    // tmpdir unreadable: nothing to sweep, not an error we can act on
    logger.debug?.(`[watch-screen] tmpdir unreadable, nothing to sweep: ${e.message}`);
  }
  return { removed, kept };
}

// ── capture channels ─────────────────────────────────────────────────────────

/**
 * Capture `count` frames at `fps` using an injected in-process grabber.
 * captureFrame(destPath) must return {success:true, path} or {success:false,error}.
 * Errors are tolerated: we keep whatever frames succeeded.
 */
async function captureFrames({ dir, count, fps, captureFrame }) {
  const framesDir = path.join(dir, "raw");
  fs.mkdirSync(framesDir, { recursive: true });
  const interval = Math.max(250, Math.round(1000 / Math.max(0.25, fps)));
  const saved = [];
  const errors = [];
  const t0 = Date.now();

  for (let i = 0; i < count; i++) {
    const dest = path.join(framesDir, `s${String(i + 1).padStart(3, "0")}.png`);
    const started = Date.now();
    let r;
    try {
      r = await Promise.race([
        captureFrame(dest),
        new Promise((res) =>
          setTimeout(() => res({ success: false, error: "capture timeout" }), LIMITS.captureFrameTimeoutMs),
        ),
      ]);
    } catch (e) {
      logger.debug(`[watch-screen] frame grab failed: ${e.message}`);
      r = { success: false, error: e.message };
    }
    const p = (r && (r.path || dest)) || dest;
    const bytes = fileSize(p);
    if (r && r.success !== false && bytes > 0) {
      if (p !== dest) {
        try {
          fs.renameSync(p, dest);
        } catch (e) {
          // best-effort: if the move fails we still count the original path
          logger.debug?.(`[watch-screen] frame rename failed, keeping original path: ${e.message}`);
        }
      }
      saved.push({ index: saved.length, path: dest, captureMs: Date.now() - started, bytes });
    } else {
      errors.push(r && r.error ? r.error : "empty capture");
    }

    if (i < count - 1) {
      // keep wall-clock cadence while accounting for capture cost
      const sleep = Math.max(0, interval - (Date.now() - started));
      if (sleep) await new Promise((res) => setTimeout(res, sleep));
    }
  }

  return {
    ok: saved.length > 0,
    captured: saved.length,
    requested: count,
    frames: saved,
    errors,
    elapsedMs: Date.now() - t0,
  };
}

/**
 * Pick distinct moments out of the raw frame sequence via ffmpeg scene detection.
 * Falls back to uniform sampling when the screen barely changed (static UI), so
 * a still screen still yields >=1 analysable frame.
 */
// ── keyframe helpers ───────────────────────────────────────────────────────

/**
 * Run ONE ffmpeg keyframe pass over the raw-frame pattern.
 * The scene-cut pass and the uniform-fallback pass differed only in the filter
 * expression, the frame cap and the output prefix, yet each repeated the same
 * 18 argv entries plus its own 60s timeout literal.
 */
function runKeyframePass(pattern, vf, maxFrames, outPattern) {
  return runWatchdog(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error",
      "-framerate", "1",
      "-i", pattern,
      "-vf", vf,
      "-vsync", "vfr",
      "-frames:v", String(maxFrames),
      "-y", outPattern,
    ],
    60000,
  );
}

/** Keyframe JPEGs in `dir`; [] when unreadable (traced at debug, not swallowed). */
function listJpgs(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort();
  } catch (e) {
    logger.debug?.(`[watch-screen] keyframe dir unreadable, treating as no frames: ${e.message}`);
    return [];
  }
}

async function selectKeyframes({ dir, frames, durationSec }) {
  if (!frames.length) return { ok: false, method: "none", count: 0, frames: [] };

  const kfDir = path.join(dir, "key");
  fs.mkdirSync(kfDir, { recursive: true });

  // Static screens produce zero scene cuts; go straight to bounded uniform picks.
  if (frames.length <= 3) {
    return { ok: true, method: "all", count: frames.length, frames: frames.map((f, i) => ({ ...f, index: i })) };
  }

  const pattern = path.join(dir, "raw", "s%03d.png");
  const r = await runKeyframePass(
    pattern,
    `select='gt(scene,${LIMITS.sceneThreshold})',scale=${LIMITS.frameScale}:-1`,
    LIMITS.maxKeyframes,
    path.join(kfDir, "k%03d.jpg"),
  );
  let files = listJpgs(kfDir);

  let method = "scene";
  if (files.length < 3) {
    // Uniform fallback: spread picks evenly across the capture window.
    try {
      fs.readdirSync(kfDir).forEach((f) => fs.rmSync(path.join(kfDir, f), { force: true }));
    } catch (e) {
      // cleanup: kfDir may already be gone; the mkdir below recreates it
      logger.debug?.(`[watch-screen] keyframe dir cleanup failed: ${e.message}`);
    }
    fs.mkdirSync(kfDir, { recursive: true });
    const n = Math.min(LIMITS.maxKeyframes, Math.max(3, Math.min(frames.length, 8)));
    const every = Math.max(1, Math.floor(frames.length / n));
    await runKeyframePass(
      pattern,
      `select='not(mod(n\\,${every}))',scale=${LIMITS.frameScale}:-1`,
      n,
      path.join(kfDir, "u%03d.jpg"),
    );
    files = listJpgs(kfDir);
    method = "uniform";
  }

  if (!files.length) {
    // ffmpeg unavailable or image2 demuxer refused the input: use raw PNGs.
    return { ok: true, method: "raw", count: frames.length, frames: frames.map((f, i) => ({ ...f, index: i })) };
  }

  const out = files.map((f, i) => {
    const p = path.join(kfDir, f);
    return {
      index: i,
      path: p,
      approxSec: files.length ? Math.round(((i + 1) / files.length) * (durationSec || 0)) : null,
      bytes: fileSize(p),
    };
  });
  return { ok: true, method, count: out.length, frames: out, ffmpegKilled: r.killed };
}

/**
 * Record microphone (or loopback device if present) for durationSec, then
 * transcribe. Audio capture from shell is permitted on macOS, so this needs no
 * injected provider — only the mic TCC grant, which we detect by output size.
 */
async function captureAudio({ dir, durationSec, useSystemAudio = false, language }) {
  if (!which("ffmpeg")) return { available: false, error: "ffmpeg not installed" };

  const loop = loopbackDevice();
  const mic = micDevice();
  const wantSystem = useSystemAudio && loop;
  const devName = wantSystem ? loop.name : mic ? mic.name : null;
  if (!devName) return { available: false, error: "no audio input device found" };

  const devIndex = (wantSystem ? loop : mic).index;
  const out = path.join(dir, "audio.wav");
  const timeout = Math.min(LIMITS.audioTimeoutMs, (durationSec + 10) * 1000);

  const r = await runWatchdog(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "avfoundation",
      "-i",
      `:${devIndex}`,
      "-t",
      String(Math.max(1, Math.round(durationSec))),
      "-ar",
      "16000",
      "-ac",
      "1",
      "-y",
      out,
    ],
    timeout,
  );

  const bytes = fileSize(out);
  if (bytes < 1000) {
    return {
      available: false,
      device: devName,
      error: r.killed ? "audio capture timed out" : "audio capture produced no data (microphone permission?)",
    };
  }
  if (bytes > LIMITS.maxAudioBytes) {
    try {
      fs.rmSync(out, { force: true });
    } catch (e) {
      // cleanup: oversized temp file — rm failure is not actionable
      logger.debug?.(`[watch-screen] oversized temp audio rm failed: ${e.message}`);
    }
    return { available: false, device: devName, error: "audio too large" };
  }

  // Transcribe with the shared Whisper path (sync; bounded by audioTimeoutMs).
  let transcript = null;
  let transcriptError = null;
  if (vu && typeof vu.transcribeSync === "function") {
    try {
      const t = await vu.transcribeSync(out, dir, language, durationSec);
      if (t && t.ok && t.text) transcript = t.text;
      else transcriptError = (t && (t.error || (t.busy ? "whisper busy" : "empty transcript"))) || "empty transcript";
    } catch (e) {
      logger.debug(`[watch-screen] audio transcript failed: ${e.message}`);
      transcriptError = e.message;
    }
  } else {
    transcriptError = "transcriber unavailable";
  }

  return {
    available: true,
    device: devName,
    kind: wantSystem ? "system" : "microphone",
    bytes,
    seconds: Math.round(durationSec),
    file: out,
    transcript: transcript || null,
    transcriptError,
  };
}

// ── main entry ───────────────────────────────────────────────────────────────

/**
 * watchScreen(opts) — "what is on my screen right now, and what can be heard".
 *
 * @param {object}   opts
 * @param {Function} opts.captureFrame  REQUIRED in-process grabber: (destPath) => {success,path}
 * @param {number}   [opts.durationSec=8]
 * @param {number}   [opts.fps=1]
 * @param {string}   [opts.question]    what the caller wants to know (focuses vision)
 * @param {boolean}  [opts.audio=false] record microphone alongside frames
 * @param {boolean}  [opts.systemAudio=false] use loopback device instead of mic
 * @param {string}   [opts.language]
 * @param {object}   [opts.apiKeys]
 * @param {string}   [opts.currentProvider]
 * @param {number}   [opts.maxFrames=8]
 */
async function watchScreen(opts = {}) {
  const t0 = Date.now();
  const runId = crypto.randomBytes(6).toString("hex");
  const dir = runDir(runId);
  const out = {
    success: false,
    runId,
    target: "screen",
    channels: {},
    timings: {},
  };

  const durationSec = Math.min(
    LIMITS.maxDurationSec,
    Math.max(LIMITS.minDurationSec, Number(opts.durationSec) || LIMITS.defaultDurationSec),
  );
  const fps = Math.min(LIMITS.maxFps, Math.max(0.25, Number(opts.fps) || LIMITS.defaultFps));
  const count = Math.min(LIMITS.maxRawFrames, Math.max(2, Math.round(durationSec * fps)));

  // Guard the one thing that can silently produce a useless result: no grabber.
  if (typeof opts.captureFrame !== "function") {
    return {
      ...out,
      error:
        "watch_screen needs an in-process screen grabber. Shell screen capture is blocked by macOS TCC on this machine — pass captureFrame (nut.js/desktopCapturer).",
      code: "NO_CAPTURE_PROVIDER",
      hint: "Call from the app process (tool-executor injects _captureScreenFrameSilent).",
    };
  }

  fs.mkdirSync(dir, { recursive: true });
  out.timings.framesMs = 0;
  out.timings.audioMs = 0;
  out.timings.visionMs = 0;

  try {
    // 1) frames
    const tf = Date.now();
    const cap = await captureFrames({ dir, count, fps, captureFrame: opts.captureFrame });
    out.channels.frames = {
      source: "in-process",
      requested: cap.requested,
      captured: cap.captured,
      elapsedMs: cap.elapsedMs,
      errors: cap.errors.slice(0, 5),
    };
    if (!cap.ok) {
      out.error = cap.errors[0] || "screen capture produced no frames";
      out.code = "CAPTURE_FAILED";
      out.hint = SCREEN_GRANT_HINT;
      out.timings.totalMs = Date.now() - t0;
      return out;
    }

    // 2) keyframes (dedupe static stretches)
    const kf = await selectKeyframes({ dir, frames: cap.frames, durationSec });
    out.channels.keyframes = { method: kf.method, count: kf.count };

    // 3) vision — reuse the video pipeline's analyser so every model benefits
    const tv = Date.now();
    let frameAnalysis = null;
    if (vu && typeof vu.analyzeFrames === "function" && kf.frames.length) {
      try {
        frameAnalysis = await vu.analyzeFrames(kf.frames, {
          question: opts.question,
          apiKeys: opts.apiKeys,
          currentProvider: opts.currentProvider,
          maxFrames: Number(opts.maxFrames) || 8,
        });
      } catch (e) {
        logger.debug(`[watch-screen] frame analysis unavailable: ${e.message}`);
        frameAnalysis = { available: false, error: e.message, analyses: [] };
      }
    } else {
      frameAnalysis = { available: false, error: "vision analyser unavailable", analyses: [] };
    }
    out.timings.visionMs = Date.now() - tv;
    out.frameAnalysis = frameAnalysis;
    out.timings.framesMs = Date.now() - tf;

    // 4) audio (optional, never fatal)
    if (opts.audio) {
      const ta = Date.now();
      try {
        out.channels.audio = await captureAudio({
          dir,
          durationSec,
          useSystemAudio: !!opts.systemAudio,
          language: opts.language,
        });
      } catch (e) {
        logger.debug(`[watch-screen] audio capture unavailable: ${e.message}`);
        out.channels.audio = { available: false, error: e.message };
      }
      out.timings.audioMs = Date.now() - ta;
    } else {
      out.channels.audio = { available: false, skipped: true, reason: "audio not requested" };
    }

    // 5) synthesised summary the LLM can read directly
    const observations = frameAnalysis && frameAnalysis.available ? vu.digestObservations(frameAnalysis) : "";
    out.observations = observations;
    out.transcript = (out.channels.audio && out.channels.audio.transcript) || null;

    const parts = [];
    if (observations) parts.push(`SCREEN (${kf.count} distinct frames over ${durationSec}s):\n${observations}`);
    else if (frameAnalysis && frameAnalysis.error) parts.push(`SCREEN: no visual analysis (${frameAnalysis.error})`);
    if (out.transcript) parts.push(`AUDIO (${out.channels.audio.kind}):\n${out.transcript}`);
    out.summary = parts.join("\n\n");

    out.success = true;
    out.timings.totalMs = Date.now() - t0;
    logger.info?.(
      `[watch-screen] run=${runId} dur=${durationSec}s fps=${fps} frames=${cap.captured}→${kf.count}(${kf.method}) vision=${frameAnalysis && frameAnalysis.available} audio=${!!(out.channels.audio && out.channels.audio.available)} in ${out.timings.totalMs}ms`,
    );
    return out;
  } catch (e) {
    out.error = e.message;
    out.code = "WATCH_SCREEN_FAILED";
    out.timings.totalMs = Date.now() - t0;
    return out;
  }
}

function poll(runId) {
  const dir = runDir(runId);
  if (!fs.existsSync(dir)) return { success: false, error: "unknown runId" };
  const listing = {};
  try {
    for (const sub of ["raw", "key"]) {
      const p = path.join(dir, sub);
      listing[sub] = fs.existsSync(p) ? fs.readdirSync(p).length : 0;
    }
  } catch (e) {
    return { success: false, error: e.message };
  }
  return { success: true, runId, dir, frames: listing };
}

function cleanup(runId) {
  const dir = runDir(runId);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return { success: true, cleaned: dir };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

module.exports = {
  watchScreen,
  watch: watchScreen,
  capabilities,
  poll,
  cleanup,
  sweepTmp,
  listAvfDevices,
  screenDeviceIndex,
  micDevice,
  loopbackDevice,
  probeShellScreenPermission,
  selectKeyframes,
  captureAudio,
  LIMITS,
};
