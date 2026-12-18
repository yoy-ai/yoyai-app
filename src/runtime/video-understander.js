/**
 * Video Understander — let YOY actually WATCH a video and answer questions about it.
 *
 * WHY (Boss directive 2026-10-20): GAIA task a1e91b78 asked
 *   "In the video https://www.youtube.com/watch?v=L1vXCYZAYYM, what is the highest
 *    number of bird species to be on camera simultaneously?"
 * The agent had NO video capability — it read the page title and guessed "3".
 *
 * TWO-CHANNEL DESIGN:
 *   AUDIO  : yt-dlp captions (~5s, free)  ->  fallback Whisper large-v3-turbo
 *   VISION : ffmpeg scene-change keyframes -> multimodal model consumes them
 *
 * Verified 2026-10-20 on the real GAIA video (121s, no captions):
 *   transcript via Whisper identified "giant petrel" + "Adelie penguin" +
 *   "emperor [penguin] chicks" = 3 species = the correct GAIA answer.
 *
 * Rules baked in: never block a tool call for minutes (detached job + poll),
 * captions before Whisper, hard caps on duration/frames/bytes, temp dirs only.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

// best-effort: the logger module is optional — fall back to console
let logger;
try {
  logger = require("./logger");
} catch (e) {
  logger = console;
}
let logFailWarned = false; // bounded-once flag: logger failures surface once, never spam

// [COMPONENTS 2026-12-05] bounded best-effort sink for ffprobe component probes
// (house pattern from screen-recorder.js — same shape, no import coupling).
const _quietCounts = Object.create(null);
function _quiet(site, e) {
  _quietCounts[site] = (_quietCounts[site] || 0) + 1;
  if (_quietCounts[site] !== 1) return;
  console.warn?.(`[video-understander] ${site} failed - best-effort, continuing (${(e && e.message) || e})`);
}

const { buildWhisperPlan, cleanTranscriptSafe } = require("./whisper-video-r8");

const LIMITS = {
  maxDurationSec: 3 * 60 * 60,
  captionTimeoutMs: 25000,
  audioTimeoutMs: 180000,
  maxAudioBytes: 600 * 1024 * 1024,
  maxFrames: 24,
  frameSceneThreshold: 0.3,
  defaultWhisperModel: "large-v3-turbo",
  maxTranscriptChars: 120000,
};

function which(bin) {
  const r = spawnSync("bash", ["-lc", `command -v ${bin} || true`], { encoding: "utf8" });
  return (r.stdout || "").trim() || null;
}

// [COMPONENTS 2026-12-05] ffprobe resolution: the user-installed component
// (Settings → Components) outranks PATH. probeDuration() needs it on a clean
// Mac where no Homebrew ffprobe exists — otherwise video duration probing,
// and with it every file-kind understand() run, silently degrades.
function _componentFfprobe() {
  try {
    let root = null;
    try {
      const { app } = require("electron");
      if (app && typeof app.getPath === "function") root = app.getPath("userData");
    } catch (e) {
      _quiet("ffprobe-component.electron", e);
    }
    if (!root) root = process.env.YOY_DATA_DIR || null;
    if (!root) return null;
    const { componentBinFor } = require("./components/component-manager");
    return componentBinFor(root, "ffprobe", "ffprobe");
  } catch (e) {
    _quiet("ffprobe-component.bin", e);
    return null;
  }
}

function _ffprobeCmd() {
  return _componentFfprobe() || "ffprobe";
}

function capabilities() {
  return {
    ytDlp: which("yt-dlp"),
    ffmpeg: which("ffmpeg"),
    ffprobe: _componentFfprobe() || which("ffprobe"),
    whisper: which("whisper"),
  };
}

function run(cmd, args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false,
      timer = null;
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, code: -2, out, err: e.message });
    }
    // Single owner of "settle exactly once" — timeout, spawn error and close race for it.
    const settle = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch (e) {
        logger.debug?.("[video-understander] kill failed:", e.message);
      }
      settle({ ok: false, code: -1, out, err: err + `\n[timeout ${timeoutMs}ms]` });
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      out += d.toString();
      if (out.length > 2000000) out = out.slice(-1000000);
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
      if (err.length > 200000) err = err.slice(-100000);
    });
    child.on("error", (e) => settle({ ok: false, code: -2, out, err: err + "\n" + e.message }));
    child.on("close", (code) => settle({ ok: code === 0, code, out, err }));
  });
}

function runBg(cmd, args, logPath) {
  const fd = fs.openSync(logPath, "a");
  const child = spawn(cmd, args, { windowsHide: true, detached: true, stdio: ["ignore", fd, fd] });
  child.on("error", (e) => {
    logger.warn?.("[video-understander] background job failed to start:", e.message);
  });
  child.unref();
  try {
    fs.closeSync(fd);
  } catch (e) {
    logger.debug?.("[video-understander] fd close:", e.message);
  }
  return child.pid;
}

// ── [AME C417] Whisper single-flight + tmp sweeper + target parse extracted
// VERBATIM to ./video-whisper-tmp.js (zone sha1 670dc3fb5efaa3ff). Re-exported below to
// keep every call site and the public surface byte-for-byte identical.
const {
  sweepTmp,
  whisperJobStatus,
  parseTarget,
  acquireWhisperLock,
  stampWhisperLock,
  releaseWhisperLock,
} = require("./video-whisper-tmp");

async function probe(url) {
  const r = await run(
    "yt-dlp",
    ["--skip-download", "--no-warnings", "--print", "%(title)s\t%(duration)s\t%(uploader)s", url],
    { timeoutMs: 45000 },
  );
  if (!r.ok) {
    return { ok: false, error: (r.err || "").split("\n").filter(Boolean).slice(-2).join(" | ") };
  }
  const [title, duration, uploader] = (r.out || "").trim().split("\t");
  return { ok: true, title: title || "", durationSec: Number(duration) || 0, uploader: uploader || "" };
}

function cleanVtt(raw) {
  const lines = [];
  for (const ln of String(raw || "").split(/\r?\n/)) {
    const s = ln.trim();
    if (!s) continue;
    if (s === "WEBVTT" || /^Kind:/.test(s) || /^Language:/.test(s)) continue;
    if (/^\d+$/.test(s)) continue;
    if (s.includes("-->")) continue;
    lines.push(
      s
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .trim(),
    );
  }
  const out = [];
  for (const s of lines) {
    if (!s) continue;
    if (out.length && (s === out[out.length - 1] || out[out.length - 1].endsWith(s))) continue;
    out.push(s);
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

async function fetchCaptions(url, tmpDir, langs = "en.*,en,zh.*,zh-Hant.*,zh-Hans.*") {
  const r = await run(
    "yt-dlp",
    [
      "--skip-download",
      "--no-warnings",
      "--write-auto-subs",
      "--write-subs",
      "--sub-langs",
      langs,
      "--sub-format",
      "vtt",
      "-o",
      path.join(tmpDir, "cap.%(ext)s"),
      url,
    ],
    { timeoutMs: LIMITS.captionTimeoutMs },
  );
  const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".vtt"));
  if (!files.length) return { ok: false, error: "no captions available" };
  files.sort((a, b) => a.length - b.length);
  const text = cleanVtt(fs.readFileSync(path.join(tmpDir, files[0]), "utf8"));
  if (!text || text.length < 20) return { ok: false, error: "captions empty" };
  return { ok: true, text, file: files[0], chars: text.length, stderr: (r.err || "").slice(-200) };
}

async function downloadAudio(url, tmpDir, durationSec) {
  const audioPath = path.join(tmpDir, "audio.wav");
  const timeoutMs = Math.min(LIMITS.audioTimeoutMs, 30000 + (durationSec || 300) * 120);
  const r = await run(
    "yt-dlp",
    [
      "-f",
      "bestaudio/best",
      "-x",
      "--audio-format",
      "wav",
      "--no-warnings",
      "-o",
      path.join(tmpDir, "audio.%(ext)s"),
      url,
    ],
    { timeoutMs },
  );
  if (!fs.existsSync(audioPath)) return { ok: false, error: (r.err || "audio download failed").slice(-400) };
  const size = fs.statSync(audioPath).size;
  if (size > LIMITS.maxAudioBytes) return { ok: false, error: `audio too large: ${(size / 1e6).toFixed(0)}MB` };
  return { ok: true, path: audioPath, bytes: size };
}

// [W82 2026-10-20] whisper CLI names its output after the INPUT basename
// (e2e.mp4 -> e2e.txt). The previous code hard-coded "<tmpDir>/audio.txt",
// which only matched the URL flow where audio is downloaded as audio.<ext>.
// Any LOCAL file therefore reported "whisper produced no output" even though
// whisper had actually transcribed it correctly.
function whisperTxtPathFor(inputPath, tmpDir) {
  const base = path.basename(String(inputPath || "")).replace(/\.[^.]+$/, "");
  return path.join(tmpDir, `${base}.txt`);
}

function readWhisperText(job, tmpDir) {
  const candidates = [];
  if (job && job.txtPath) candidates.push(job.txtPath);
  if (job && job.inputPath) candidates.push(whisperTxtPathFor(job.inputPath, tmpDir));
  candidates.push(path.join(tmpDir, "audio.txt"));
  try {
    const extra = fs
      .readdirSync(tmpDir)
      .filter((f) => f.endsWith(".txt"))
      .map((f) => path.join(tmpDir, f))
      .sort((a, b) => {
        try {
          return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
        } catch (e) {
          // A .txt candidate can vanish between listing and stat — keep order stable
          logger.debug?.("[video-understander] transcript stat failed:", e.message);
          return 0;
        }
      });
    candidates.push(...extra);
  } catch (e) {
    logger.warn?.("[video-understander] tmp dir unreadable, nothing to salvage:", e.message);
  }
  for (const c of candidates) {
    try {
      if (!c || !fs.existsSync(c)) continue;
      const t = fs.readFileSync(c, "utf8").replace(/\s+/g, " ").trim();
      if (t) return t;
    } catch (e) {
      logger.warn?.("[video-understander] unreadable transcript candidate skipped:", e.message);
    }
  }
  return null;
}

// Single owner of the whisper "busy" refusal shape — transcribeSync and
// startTranscribeJob both refused with a byte-identical object (debt: 2 -> 1).
function whisperBusyResult(lock) {
  return {
    busy: true,
    activeRunId: (lock.active || {}).runId || null,
    error: `whisper busy — another transcription is running (run_id=${(lock.active || {}).runId || "?"})`,
  };
}

// Single owner of the whisper plan + lock preamble: transcribeSync and
// startTranscribeJob each rebuilt the same plan and re-derived the same lock id.
function planAndLockWhisper(audioPath, tmpDir, language) {
  const { args, model } = buildWhisperPlan(audioPath, tmpDir, language, LIMITS.defaultWhisperModel);
  const lockId = path.basename(tmpDir).replace(/^yoy-video-/, "");
  return { args, model, lockId, lock: acquireWhisperLock(lockId, tmpDir) };
}

async function transcribeSync(audioPath, tmpDir, language, durationSec) {
  const { args, model, lockId, lock } = planAndLockWhisper(audioPath, tmpDir, language);
  const timeoutMs = Math.min(900000, 60000 + (durationSec || 300) * 1000);
  if (!lock.ok) return { ok: false, ...whisperBusyResult(lock) };
  let r;
  try {
    r = await run("whisper", args, { timeoutMs });
  } finally {
    releaseWhisperLock(lockId);
  }
  const text = readWhisperText({ txtPath: whisperTxtPathFor(audioPath, tmpDir), inputPath: audioPath }, tmpDir);
  if (!text) return { ok: false, error: (r.err || "whisper produced no output").slice(-500) };
  const _clean = cleanTranscriptSafe(text); // ghost guard (whisper-video-r8.js)
  if (!_clean) return { ok: false, error: "whisper transcript was pure hallucination (ghost guard)" };
  return { ok: true, text: _clean, model, chars: _clean.length };
}

// Single owner of the sync-transcribe outcome shape. The URL path and the local-file
// path were byte-identical copies that had already drifted (url labelled a failure
// "whisper", file labelled it "none"), so failSource keeps each call site's label.
async function transcribeInto(out, inputPath, tmpDir, opts, durationSec, failSource) {
  const tr = await transcribeSync(inputPath, tmpDir, opts.language, durationSec);
  if (!tr.ok) {
    out.channels.transcript = { source: failSource, error: tr.error };
    return "";
  }
  out.channels.transcript = { source: "whisper", model: tr.model, chars: tr.chars };
  if (!tr.chars) out.channels.transcript.empty = true;
  return tr.text;
}

function startTranscribeJob(audioPath, tmpDir, language) {
  const { args, model, lockId, lock } = planAndLockWhisper(audioPath, tmpDir, language);
  if (!lock.ok) return whisperBusyResult(lock);
  const logPath = path.join(tmpDir, "whisper.log");
  const pid = runBg("whisper", args, logPath);
  stampWhisperLock(lockId, pid);
  const txtPath = whisperTxtPathFor(audioPath, tmpDir);
  fs.writeFileSync(
    path.join(tmpDir, "job.json"),
    JSON.stringify({ pid, model, startedAt: Date.now(), inputPath: audioPath, txtPath }),
  );
  return { pid, logPath, txtPath };
}

function pollTranscribeJob(tmpDir) {
  const jobPath = path.join(tmpDir, "job.json");
  if (!fs.existsSync(jobPath)) return { state: "unknown" };
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
  } catch (e) {
    logger.warn?.("[video-understander] unreadable job.json:", e.message);
    return { state: "unknown" };
  }
  const textRaw = readWhisperText(job, tmpDir);
  if (textRaw) {
    const text = cleanTranscriptSafe(textRaw); // [STT-r8] guard on polled transcripts
    if (text) return { state: "done", text, chars: text.length, model: job.model };
    return { state: "failed", error: "whisper transcript was pure hallucination (ghost guard)" };
  }
  let alive = false;
  try {
    process.kill(job.pid, 0);
    alive = true;
  } catch (e) {
    // expected: kill(pid, 0) throws when the process is already dead
    logger.debug?.("[video-understander] liveness probe:", e.message);
  }
  if (!alive) {
    const lp = path.join(tmpDir, "whisper.log");
    const log = fs.existsSync(lp) ? fs.readFileSync(lp, "utf8").slice(-500) : "";
    return { state: "failed", error: "whisper exited without transcript", log };
  }
  return { state: "running", pid: job.pid, elapsedMs: Date.now() - job.startedAt };
}

async function downloadVideo(url, tmpDir, durationSec) {
  const out = path.join(tmpDir, "video.%(ext)s");
  const r = await run(
    "yt-dlp",
    ["-f", "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b", "--no-warnings", "-o", out, url],
    { timeoutMs: Math.min(300000, 30000 + (durationSec || 300) * 300) },
  );
  const files = fs.readdirSync(tmpDir).filter((f) => /^video\.(mp4|webm|mkv)$/.test(f));
  if (!files.length) return { ok: false, error: (r.err || "video download failed").slice(-300) };
  return { ok: true, path: path.join(tmpDir, files[0]) };
}

// Single owner of the ffmpeg frame-extraction invocation. The scene pass and the
// second (uniform) pass each rebuilt the same -i/-vf/-frames:v/-y arg shape.
function grabFrames(videoPath, filter, count, outPattern, extra = []) {
  return run("ffmpeg", ["-i", videoPath, "-vf", filter, ...extra, "-frames:v", String(count), outPattern, "-y"], {
    timeoutMs: 120000,
  });
}

async function extractKeyframes(videoPath, tmpDir, durationSec) {
  const framesDir = path.join(tmpDir, "frames");
  fs.mkdirSync(framesDir, { recursive: true });
  await grabFrames(
    videoPath,
    `select='gt(scene,${LIMITS.frameSceneThreshold})',scale=768:-1`,
    LIMITS.maxFrames,
    path.join(framesDir, "f%03d.jpg"),
    ["-vsync", "vfr"],
  );
  let files = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg"));
  let method = "scene";
  if (files.length < 3 && durationSec > 0) {
    const n = Math.min(LIMITS.maxFrames, Math.max(3, Math.round(durationSec / 8)));
    const every = Math.max(1, Math.floor(durationSec / n));
    await grabFrames(videoPath, `fps=1/${every},scale=768:-1`, n, path.join(framesDir, "u%03d.jpg"));
    files = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg"));
    method = "uniform";
  }
  const sorted = files.sort();
  const frames = sorted.map((f, i) => {
    const p = path.join(framesDir, f);
    return {
      index: i,
      path: p,
      approxSec: durationSec && sorted.length ? Math.round(((i + 1) / sorted.length) * durationSec) : null,
      bytes: fs.statSync(p).size,
    };
  });
  return { ok: frames.length > 0, method, count: frames.length, frames };
}

// ── [W80] VISION CHANNEL ───────────────────────────────────────────────────────
// v1 of this module returned frame *paths* and nothing else. A path is not
// sight: unless the caller happens to be a vision model AND the harness wires
// the bytes through, YOY still cannot answer "how many X are on camera".
// So we analyse the frames SERVER-SIDE with the configured vision model and
// hand back text observations. That works for every model, vision or not.

function getVisionClient(apiKeys, currentProvider) {
  try {
    const vc = require("../tools/vision-client");
    const info = vc.detectVisionProvider(apiKeys, currentProvider);
    if (!info || !info.key) return null;
    const client = new vc.VisionClient({
      apiKey: info.key,
      model: info.model,
      provider: info.provider,
      baseUrl: info.baseUrl,
      maxTokens: 400,
      timeout: 30000,
      logger,
    });
    return client.isConfigured() ? client : null;
  } catch (e) {
    // no local vision client → caller falls back to the cloud/transcript path
    logger.debug?.("[video-understander] local vision client unavailable:", e.message);
    return null;
  }
}

function visionAvailable(apiKeys, currentProvider) {
  const c = getVisionClient(apiKeys, currentProvider);
  if (!c) return { available: false, model: null };
  return { available: true, model: (c.getProvider && c.getProvider().model) || null };
}

function framePrompt(question) {
  if (question) {
    return (
      "You are analysing ONE frame from a video to answer this question:\n" +
      `QUESTION: ${question}\n\n` +
      "Report ONLY what is factually visible in THIS single frame.\n" +
      "- If the question asks for a COUNT, list every distinct matching subject you can actually see and give the number.\n" +
      "- If the frame is irrelevant to the question, reply exactly: NOT_RELEVANT\n" +
      "- Never guess what is off-screen. Never invent species/names.\n" +
      "Format (one line): SUBJECTS: <comma-separated or none> | COUNT: <n or -> | DETAIL: <max 20 words>"
    );
  }
  return (
    "Describe this video frame factually and tersely (max 30 words). " +
    "Include: main subjects and how many, setting, any on-screen text. No speculation."
  );
}

/**
 * Analyse extracted frames with the configured vision model.
 * Never throws — a vision failure must not kill the transcript channel.
 */
async function analyzeFrames(frames, opts = {}) {
  const list = (Array.isArray(frames) ? frames : [])
    .filter((f) => f && f.path)
    .filter((f) => {
      try {
        return fs.existsSync(f.path);
      } catch (e) {
        logger.debug?.("[video-understander] frame probe failed:", f.path, e.message);
        return false;
      }
    });
  const client = getVisionClient(opts.apiKeys, opts.currentProvider);
  if (!client) {
    return { available: false, error: "no vision-capable API key configured", analyses: [] };
  }
  if (!list.length) return { available: true, error: null, analyses: [] };

  const maxFrames = Math.max(1, Math.min(LIMITS.maxFrames, Number(opts.maxFrames) || 8));
  const targets = list.slice(0, maxFrames);
  const concurrency = Math.max(1, Math.min(4, Number(opts.concurrency) || 3));
  const prompt = framePrompt(opts.question);
  const results = new Array(targets.length);
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const i = cursor++;
      const f = targets[i];
      const mime = /\.png$/i.test(f.path) ? "image/png" : "image/jpeg";
      let r;
      try {
        r = await client.analyzeImageWithPrompt(f.path, prompt, { imageMime: mime });
      } catch (e) {
        logger.debug(`[video] frame analyze failed: ${e.message}`);
        r = { text: "", error: e.message };
      }
      results[i] = {
        index: i,
        approxSec: f.approxSec ?? null,
        ok: !r.error,
        observation: (r.text || "").trim(),
        error: r.error || null,
      };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));

  const usable = results.filter((r) => r && r.ok && r.observation && r.observation !== "NOT_RELEVANT");
  return {
    available: true,
    error: null,
    model: (client.getProvider && client.getProvider().model) || null,
    framesAnalysed: targets.length,
    observations: usable.length,
    analyses: results,
  };
}

function digestObservations(frameAnalysis) {
  const rows = (frameAnalysis && frameAnalysis.analyses) || [];
  if (!rows.length) return "";
  return rows
    .map((r) => {
      const t = r.approxSec != null ? `${r.approxSec}s` : `#${r.index + 1}`;
      const body = r.ok ? r.observation : `(vision error: ${r.error})`;
      return `${t}: ${body}`;
    })
    .join("\n");
}

/** Keyword-overlap transcript focus — cheap way to give the answerer the right lines. */
function focusTranscript(transcript, question, maxChars = 4000) {
  const text = String(transcript || "");
  if (!text) return "";
  const terms = String(question || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3);
  if (!terms.length) return text.slice(0, maxChars);
  const sentences = text.split(/(?<=[.!?])\s+/);
  const scored = sentences.map((s, i) => {
    const low = s.toLowerCase();
    let score = 0;
    for (const t of terms) if (low.includes(t)) score += 1;
    return { i, s, score };
  });
  const hits = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  if (!hits.length) return text.slice(0, maxChars);
  return hits
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
    .join(" ")
    .slice(0, maxChars);
}

/**
 * ask() — one call: watch the video AND answer a question about it.
 * Returns an evidence pack (transcript focus + frame observations) plus a
 * pre-chewed `answerable_from` digest so even a text-only model can answer.
 */
async function ask(input, question, opts = {}) {
  if (!question) return { success: false, error: "question is required for ask()" };
  const r = await understand(input, { ...opts, wantFrames: true, question });
  if (!r.success) return r;
  const fa = r.frameAnalysis || { available: false, analyses: [] };
  r.question = question;
  r.answerable_from = {
    transcriptFocus: focusTranscript(r.transcript, question),
    frameObservations: digestObservations(fa),
  };
  return r;
}

function chunkTranscript(text, maxChars = 6000) {
  const words = String(text || "").split(/\s+/);
  const chunks = [];
  let cur = [];
  let curLen = 0;
  for (const w of words) {
    cur.push(w);
    curLen += w.length + 1;
    if (curLen >= maxChars) {
      chunks.push(cur.join(" "));
      cur = [];
      curLen = 0;
    }
  }
  if (cur.length) chunks.push(cur.join(" "));
  return chunks;
}

/**
 * Understand a video (YouTube URL / 11-char ID / local file / any yt-dlp URL).
 * @param {string} input
 * @param {object} opts { language, wantFrames, detached }
 */
// Single owner of the per-run temp dir. understand/poll/cleanup each rebuilt the
// same path from runId; a prefix change in one place would silently orphan the others.
function runDirFor(runId) {
  return path.join(os.tmpdir(), `yoy-video-${runId}`);
}

// Single owner of the duration probe: url -> yt-dlp probe + cap check,
// file -> ffprobe. Sets title/durationSec/uploader on out.
// Returns durationSec, or null when the run is fatal (out already carries the error).
async function probeDuration(target, out) {
  let durationSec = 0;
  if (target.kind === "url") {
    const meta = await probe(target.url);
    if (!meta.ok) {
      out.success = false;
      out.error = `probe failed: ${meta.error}`;
      return null;
    }
    out.title = meta.title;
    out.durationSec = meta.durationSec;
    out.uploader = meta.uploader;
    durationSec = meta.durationSec;
    if (durationSec > LIMITS.maxDurationSec) {
      out.success = false;
      out.error = `video too long: ${Math.round(durationSec / 60)}min (cap ${LIMITS.maxDurationSec / 60}min)`;
      return null;
    }
  } else {
    out.title = path.basename(target.path);
    const pr = await run(
      _ffprobeCmd(),
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", target.path],
      { timeoutMs: 20000 },
    );
    durationSec = Number((pr.out || "").trim()) || 0;
    out.durationSec = Math.round(durationSec);
  }

  return durationSec;
}

// Single owner of the transcript fallback chain: captions -> audio download ->
// whisper (sync or detached job). Returns transcript text ('' when none).
async function gatherTranscript(target, tmpDir, opts, durationSec, t0, out, runId) {
  let transcript = "";
  if (target.kind === "url") {
    const cap = await fetchCaptions(target.url, tmpDir, opts.languages);
    if (cap.ok) {
      transcript = cap.text;
      out.channels.transcript = { source: "captions", chars: cap.chars, file: cap.file };
      if (!cap.chars) out.channels.transcript.empty = true;
      out.timings.captionsMs = Date.now() - t0;
    } else {
      const dl = await downloadAudio(target.url, tmpDir, durationSec);
      if (!dl.ok) {
        out.channels.transcript = { source: "none", error: dl.error, captionError: cap.error };
      } else if (opts.detached) {
        const job = startTranscribeJob(dl.path, tmpDir, opts.language);
        if (job.busy) {
          out.channels.transcript = {
            source: "whisper",
            state: "busy",
            error: job.error,
            activeRunId: job.activeRunId,
          };
          out.busy = true;
          out.next_step = job.activeRunId
            ? `Another transcription is already running. Call watch_video with run_id="${job.activeRunId}" to collect it, then retry.`
            : "Another transcription is already running. Retry shortly.";
        } else {
          out.channels.transcript = { source: "whisper", state: "running", ...job, pollWith: { runId } };
        }
      } else {
        transcript = await transcribeInto(out, dl.path, tmpDir, opts, durationSec, "whisper");
      }
      out.timings.audioMs = Date.now() - t0;
    }
  } else {
    transcript = await transcribeInto(out, target.path, tmpDir, opts, durationSec, "none");
  }

  return transcript;
}

// Single owner of the keyframes pipeline: download video when remote, extract
// keyframes, run vision analysis. Writes out.channels.frames / out.frameAnalysis.
async function collectFrames(target, tmpDir, opts, durationSec, out) {
  if (opts.wantFrames !== false) {
    const tv = Date.now();
    let videoPath = target.kind === "file" ? target.path : null;
    if (!videoPath) {
      const dv = await downloadVideo(target.url, tmpDir, durationSec);
      if (dv.ok) videoPath = dv.path;
      else out.channels.frames = { source: "none", error: dv.error };
    }
    if (videoPath) {
      const kf = await extractKeyframes(videoPath, tmpDir, durationSec);
      out.channels.frames = { source: "ffmpeg", method: kf.method, count: kf.count, frames: kf.frames };
      // [W80] Turn pixels into words. Frame paths alone are not "seeing".
      if (kf.ok && kf.count > 0) {
        const ta = Date.now();
        try {
          out.frameAnalysis = await analyzeFrames(kf.frames, {
            question: opts.question || null,
            apiKeys: opts.apiKeys,
            currentProvider: opts.currentProvider,
            maxFrames: opts.maxFrames,
          });
        } catch (e) {
          logger.debug(`[video] frame analysis unavailable: ${e.message}`);
          out.frameAnalysis = { available: false, error: e.message, analyses: [] };
        }
        out.timings.visionMs = Date.now() - ta;
      }
    }
    out.timings.framesMs = Date.now() - tv;
  }
}

async function understand(input, opts = {}) {
  const t0 = Date.now();
  const target = parseTarget(input);
  if (target.kind === "invalid") return { success: false, error: target.reason };

  const runId = crypto.randomBytes(6).toString("hex");
  const tmpDir = runDirFor(runId);
  fs.mkdirSync(tmpDir, { recursive: true });

  // Bound the disk footprint: drop stale run dirs before adding a new one.
  let swept = null;
  try {
    swept = sweepTmp({ keep: [tmpDir] });
  } catch (e) {
    logger.debug?.("[video-understander] tmp sweep skipped:", e.message);
    // best-effort: sweeping is housekeeping — never fail a video run for it
  }

  const out = {
    success: true,
    runId,
    tmpDir,
    target: target.kind === "url" ? target.url : target.path,
    channels: {},
    timings: {},
  };

  const durationSec = await probeDuration(target, out);
  if (durationSec === null) return out;

  const transcript = await gatherTranscript(target, tmpDir, opts, durationSec, t0, out, runId);

  if (transcript) {
    out.transcript = transcript.slice(0, LIMITS.maxTranscriptChars);
    out.transcriptChunks = chunkTranscript(out.transcript).length;
  }
  // [W84] Make "we heard nothing" explicit. A silent video used to return
  // chars=0 with no signal, so the model treated an empty transcript as
  // evidence and hallucinated. Never let absence look like confirmation.
  out.speechDetected = Boolean(transcript && transcript.trim().length);
  if (!out.speechDetected) {
    out.speechNote =
      "No speech detected in the audio track. Do NOT answer from speech — use frameAnalysis (visual evidence) only, and say so if the visuals are also inconclusive.";
  }

  await collectFrames(target, tmpDir, opts, durationSec, out);

  if (swept && swept.removed && swept.removed.length) {
    out.tmpSwept = { removed: swept.removed.length, kept: swept.kept };
  }
  out.timings.totalMs = Date.now() - t0;
  try {
    logger.info?.(
      `[video-understander] ${out.target} dur=${out.durationSec}s transcript=${(out.channels.transcript || {}).source} frames=${(out.channels.frames || {}).count || 0} in ${out.timings.totalMs}ms`,
    );
  } catch (e) {
    // bounded once-log: a logging failure must never break understand(), but must be visible
    if (!logFailWarned) {
      logFailWarned = true;
      logger.warn?.(`[video-understander] summary log failed (once): ${e.message}`);
    }
  }
  return out;
}

function poll(runId) {
  const tmpDir = runDirFor(runId);
  if (!fs.existsSync(tmpDir)) return { success: false, error: "unknown runId" };
  return { success: true, runId, ...pollTranscribeJob(tmpDir) };
}

function cleanup(runId) {
  const tmpDir = runDirFor(runId);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { success: true, cleaned: tmpDir };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

module.exports = {
  _ffprobeCmd,
  understand,
  ask,
  analyzeFrames,
  transcribeSync,

  visionAvailable,
  digestObservations,
  focusTranscript,
  sweepTmp,
  whisperJobStatus,
  poll,
  cleanup,
  capabilities,
  parseTarget,

  chunkTranscript,
  LIMITS,
};
