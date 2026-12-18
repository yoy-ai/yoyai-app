"use strict";
// [AME C417] Whisper single-flight guard + temp-dir sweeper + target parsing,
// extracted VERBATIM from video-understander.js (zone sha1 670dc3fb5efaa3ff).
// Self-contained: fs/os/path only. video-understander.js re-exports the
// public symbols (sweepTmp/whisperJobStatus/parseTarget) unchanged.
const fs = require("fs");
const os = require("os");
const path = require("path");
// ── Whisper single-flight guard ────────────────────────────────────────────────
// WHY: whisper large-v3-turbo peaks at ~25% of 16 GB RAM (~4 GB) per job. Two
// concurrent jobs drive the machine into swap, which stalls the Node event loop
// and truncates outbound HTTPS streams mid-token. Measured on this host
// 2026-10-20: one job = 25.1% MEM / 189% CPU. Cap concurrent transcription so
// the video tool can never be the thing that pushes the machine over.
const WHISPER_LOCK = path.join(os.tmpdir(), "yoy-video-whisper.lock");
const LOCK_RESERVE_MS = 10 * 60 * 1000;

function _pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function whisperJobStatus() {
  try {
    if (!fs.existsSync(WHISPER_LOCK)) return null;
    const job = JSON.parse(fs.readFileSync(WHISPER_LOCK, "utf8"));
    if (job.pid && _pidAlive(job.pid)) return job;
    // reservation window before the child pid is known
    if (!job.pid && Date.now() < (job.expiresAt || 0)) return job;
    fs.rmSync(WHISPER_LOCK, { force: true });
    return null;
  } catch (_) {
    return null;
  }
}

function acquireWhisperLock(runId, tmpDir) {
  const max = Math.max(1, Number(process.env.YOY_WHISPER_MAX_CONCURRENT) || 1);
  const active = whisperJobStatus();
  if (active && active.runId !== runId && max <= 1) {
    return { ok: false, active };
  }
  try {
    fs.writeFileSync(
      WHISPER_LOCK,
      JSON.stringify({ runId, tmpDir, pid: null, startedAt: Date.now(), expiresAt: Date.now() + LOCK_RESERVE_MS }),
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// bounded once-log: the lock helpers used to swallow every failure in
// comment-only catches — a corrupt or unwritable lock file silently shortened
// the single-flight reservation window with no signal. Surface the FIRST
// failure per process, then stay quiet (never spam).
let _lockWarned = false;
const _lockWarnOnce = (op, e) => {
  if (_lockWarned) return;
  _lockWarned = true;
  console.warn?.(`[video-whisper-tmp] lock ${op} failed (once): ${e?.message || e}`);
};

// ONE owner for "read the lock file if it belongs to runId": stamp and release
// each carried their own readFileSync/JSON.parse/runId-check copy. ENOENT is
// a normal condition (no lock / already swept) and stays silent; anything
// else warns once.
const _readOwnLock = (runId) => {
  try {
    const cur = JSON.parse(fs.readFileSync(WHISPER_LOCK, "utf8"));
    return cur.runId === runId ? cur : null;
  } catch (e) {
    if (e && e.code !== "ENOENT") _lockWarnOnce("read", e);
    return null;
  }
};

function stampWhisperLock(runId, pid) {
  const cur = _readOwnLock(runId);
  if (!cur) return;
  try {
    fs.writeFileSync(WHISPER_LOCK, JSON.stringify({ ...cur, pid, expiresAt: Date.now() + LOCK_RESERVE_MS }));
  } catch (e) {
    // best-effort: a failed stamp only shortens the reservation window
    _lockWarnOnce("stamp", e);
  }
}

function releaseWhisperLock(runId) {
  if (!fs.existsSync(WHISPER_LOCK)) return;
  if (!_readOwnLock(runId)) return;
  try {
    fs.rmSync(WHISPER_LOCK, { force: true });
  } catch (e) {
    // best-effort: the sweeper also removes stale locks
    _lockWarnOnce("release", e);
  }
}

// ── Temp-dir sweeper ──────────────────────────────────────────────────────────
// WHY: every run leaked its tmpDir forever (measured 2026-10-20: 9 dirs / 160 MB
// accumulated because cleanup() had no caller). Each dir holds a ~23 MB wav plus
// frames. Sweep on entry to understand() so the footprint stays bounded without
// needing a cron/scheduler.
const TMP_TTL_MS = 2 * 60 * 60 * 1000;
const TMP_MAX_DIRS = 8;

function _dirHasLiveJob(dir) {
  const jobPath = path.join(dir, "job.json");
  try {
    if (!fs.existsSync(jobPath)) return false;
    const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
    return _pidAlive(job.pid);
  } catch (_) {
    return false;
  }
}

// ONE owner for "delete this tmp dir, never throw". The age sweep and the
// count trim each carried their own try/rmSync/removed.push copy of this —
// same 6 lines twice, and an empty catch that hid which dir failed.
const _rmDir = (d) => {
  try {
    fs.rmSync(d, { recursive: true, force: true });
    return true;
  } catch (_) {
    return false;
  }
};

function sweepTmp(opts = {}) {
  const maxAgeMs = Number(opts.maxAgeMs) || Number(process.env.YOY_VIDEO_TMP_TTL_MS) || TMP_TTL_MS;
  const maxDirs = Math.max(2, Number(opts.maxDirs) || Number(process.env.YOY_VIDEO_TMP_MAX_DIRS) || TMP_MAX_DIRS);
  const keep = new Set((opts.keep || []).filter(Boolean).map((p) => path.resolve(p)));
  const root = os.tmpdir();
  const removed = [];
  let dirs;
  try {
    dirs = fs
      .readdirSync(root)
      .filter((n) => n.startsWith("yoy-video-") && n !== "yoy-video-whisper.lock")
      .map((n) => {
        const p = path.join(root, n);
        try {
          const st = fs.statSync(p);
          return st.isDirectory() ? { p, mtime: st.mtimeMs } : null;
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return { removed, kept: 0 };
  }
  const now = Date.now();
  const survivors = [];
  for (const d of dirs) {
    if (keep.has(path.resolve(d.p)) || _dirHasLiveJob(d.p)) {
      survivors.push(d);
      continue;
    }
    if (now - d.mtime > maxAgeMs && _rmDir(d.p)) {
      removed.push(d.p);
      continue;
    }
    survivors.push(d);
  }
  survivors.sort((a, b) => b.mtime - a.mtime); // newest first
  for (let i = maxDirs; i < survivors.length; i++) {
    const d = survivors[i];
    if (keep.has(path.resolve(d.p)) || _dirHasLiveJob(d.p)) continue;
    if (_rmDir(d.p)) removed.push(d.p);
  }
  return { removed, kept: survivors.length };
}

// Equivalent to watch\?(?:.*&)?v= but without the nested quantifier flagged by
// security/detect-unsafe-regex — alternation order keeps leftmost-greedy parity
// (verified 15/15 inputs byte-identical match+capture, incl. double-v= URLs).
const YT_RE = /(?:youtube\.com\/(?:watch\?(?:.*&v=|v=)|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;

function parseTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) return { kind: "invalid", reason: "empty input" };
  if (fs.existsSync(raw)) return { kind: "file", path: path.resolve(raw) };
  const m = raw.match(YT_RE);
  if (m) return { kind: "url", url: `https://www.youtube.com/watch?v=${m[1]}`, videoId: m[1] };
  if (/^[A-Za-z0-9_-]{11}$/.test(raw))
    return { kind: "url", url: `https://www.youtube.com/watch?v=${raw}`, videoId: raw };
  if (/^https?:\/\//i.test(raw)) return { kind: "url", url: raw };
  return { kind: "invalid", reason: "not a URL, YouTube ID or existing file" };
}

module.exports = {
  sweepTmp,
  whisperJobStatus,
  parseTarget,
  acquireWhisperLock,
  stampWhisperLock,
  releaseWhisperLock,
};
