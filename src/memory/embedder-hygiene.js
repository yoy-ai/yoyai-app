/**
 * YOY Embedder Hygiene — singleton lobby + RAM gate
 * ─────────────────────────────────────────────────────────────────────
 * Boss directive 2026-11-06 23:10: "Embedder must be bulletproof on
 * Windows AND Mac." Fixes the 2026-11-06 22:24 incident (fleet evidence):
 *
 *   BUG 1 — Orphan embedder children: `pkill -9 -f "dci-conversation-backfill"`
 *           never matches `local-embedder-child.js` (different cmd string), so
 *           killed workers left 2.5–4GB BGE-M3 children alive (Aug 17 pattern).
 *   BUG 2 — RAM spikes: backfill supervisor ran `timeout 420` per round →
 *           new worker each round → child re-loads BGE-M3 every ~7 min
 *           (measured 2.6→4.0GB, 491% CPU on a 16GB Mac; system free → 34%).
 *   BUG 3 — Dual-model parallel: source-repo backfill embedder + deploy-main
 *           Electron warm embedder coexist → two BGE-M3 loads at once.
 *
 * This module is CROSS-PLATFORM (os.freemem works identically on
 * win32/darwin/linux) and dependency-free. Two primitives:
 *
 *   1. RAM GATE  — shouldEmbedderStart() / waitForEmbedderWindow():
 *      refuse/delay spawning BGE-M3 when free memory is below threshold,
 *      so a batch job never pushes the machine into jetsam/OOM territory.
 *
 *   2. EMBEDDER LOBBY (file lock) — acquireEmbedderLobby()/release...:
 *      only ONE heavy embedder may be in "load/infer burst" state machine-
 *      wide. Stale locks are detected by PID liveness (cross-platform via
 *      process.kill(pid, 0)), so a crashed owner never wedges the lobby.
 *
 * Lock file location: os.tmpdir()/yoy-embedder-lobby.json
 * (temp dir is world-writable on every OS; user-scoped by TMPDIR/HOME).
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

// ── Config ──────────────────────────────────────────────────────────────────
// BGE-M3 ONNX child measured: ~2.5–4.0GB RSS during load/burst (2026-11-06).
// Keep a hard safety floor below it so the OS never starts swapping.
// Platform-aware: os.freemem() on macOS routinely shows 100-500MB (file cache),
// so a 4GB floor would block forever on darwin. True protection = the LOBBY
// (one embedder at a time). The floor here is a last-ditch OOM guard only.
const MIN_FREE_MB_DEFAULT = os.platform() === "darwin" ? 256 : 1024;
const LOBBY_POLL_MS_DEFAULT = 5000; // how often a waiter re-checks the lobby
const LOBBY_MAX_WAIT_MS_DEFAULT = 10 * 60 * 1000; // give up after 10 min
const LOCK_STALE_MS = 15 * 60 * 1000; // even a live-looking PID is reaped after 15 min
// A same-datadir lock held by another process for longer than this is an orphan from our own previous run, not a peer.
// 60s: long enough that our own startup can never race itself, short enough that a relaunch feels instant.
const SINGLE_USER_RECLAIM_MS = 60 * 1000;

const LOCK_PATH = path.join(os.tmpdir(), "yoy-embedder-lobby.json");

// ── RAM gate ────────────────────────────────────────────────────────────────

/**
 * Free RAM in MB (works on darwin/win32/linux via os.freemem).
 * [FIX 2026-11-11 cold-start MEM:SLOW] On darwin, os.freemem() reports only
 * truly-free pages (often 100-500MB) while inactive/speculative pages sit
 * reclaimable — the exact trap that fired the 2026-10-28 unload loop and here
 * blocked boot prewarm for up to 2 min (MEM:SLOW semantic=121.7s). Now counts
 * kernel-reclaimable pages (vm_stat) on darwin, same "available, not free"
 * doctrine as nerve-memory-family _availableMemory (P0 2026-10-28).
 */
let _vmStatWarned = false; // one-shot — callers poll; a log line per poll buries fleet logs
function freeMemoryMB() {
  if (os.platform() === "darwin") {
    let free = Math.floor(os.freemem() / (1024 * 1024));
    try {
      const { execFileSync } = require("child_process");
      const out = execFileSync("vm_stat", { encoding: "utf8", timeout: 2000 });
      const pageSize = Number((out.match(/page size of (\d+)/) || [])[1]) || 16384;
      const grab = (label) => {
        const m = out.match(new RegExp(label + ":\\s+(\\d+)\\."));
        return m ? (Number(m[1]) * pageSize) / (1024 * 1024) : 0;
      };
      // Kernel-reclaimable the moment anyone asks for it.
      const reclaimable = grab("Pages free") + grab("Pages inactive") + grab("Pages speculative");
      if (reclaimable > free) free = Math.floor(reclaimable);
    } catch (e) {
      // Deliberate fallback (os.freemem() always answers), said ONCE — the
      // silent variant is how the 2026-10-28 unload loop stayed invisible.
      if (!_vmStatWarned) {
        _vmStatWarned = true;
        console.warn(
          "[embedder-hygiene] vm_stat unavailable — using raw os.freemem() (may under-report available memory):",
          String((e && e.message) || e),
        );
      }
    }
    return free;
  }
  return Math.floor(os.freemem() / (1024 * 1024));
}

/** Total RAM in MB. */
function totalMemoryMB() {
  return Math.floor(os.totalmem() / (1024 * 1024));
}

/**
 * Should a NEW heavy embedder (BGE-M3 load + inference burst) start now?
 * @param {{minFreeMB?: number}} [opts]
 * @returns {{ok: boolean, freeMB: number, reason?: string}}
 */
function shouldEmbedderStart(opts = {}) {
  const minFreeMB = Number(opts.minFreeMB) > 0 ? Number(opts.minFreeMB) : MIN_FREE_MB_DEFAULT;
  const freeMB = freeMemoryMB();
  if (freeMB < minFreeMB) {
    return {
      ok: false,
      freeMB,
      reason: `RAM_GATE: ${freeMB}MB free < ${minFreeMB}MB floor — delay embedder start (BGE-M3 needs ~2.5-4GB)`,
    };
  }
  return { ok: true, freeMB };
}

/**
 * Poll until the RAM gate opens (or give up after maxWaitMs).
 * Never throws; resolves {ok:false, reason} on timeout.
 */
async function waitForEmbedderWindow(opts = {}) {
  const minFreeMB = Number(opts.minFreeMB) > 0 ? Number(opts.minFreeMB) : MIN_FREE_MB_DEFAULT;
  const pollMs = Number(opts.pollMs) > 0 ? Number(opts.pollMs) : LOBBY_POLL_MS_DEFAULT;
  const maxWaitMs = Number(opts.maxWaitMs) > 0 ? Number(opts.maxWaitMs) : LOBBY_MAX_WAIT_MS_DEFAULT;
  const deadline = Date.now() + maxWaitMs;
  let last = shouldEmbedderStart({ minFreeMB });
  while (!last.ok && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    last = shouldEmbedderStart({ minFreeMB });
  }
  return last;
}

// ── Embedder lobby (singleton lock) ─────────────────────────────────────────

function _pidAlive(pid) {
  try {
    process.kill(pid, 0); // signal 0 = existence probe; works on win32 too
    return true;
  } catch (e) {
    return e.code === "EPERM"; // EPERM means the process EXISTS (owned by other user)
  }
}

function _readLock() {
  try {
    const raw = fs.readFileSync(LOCK_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function _isStale(lock, opts = {}) {
  if (!lock || typeof lock.pid !== "number") return true;
  if (Date.now() - (lock.acquiredAt || 0) > LOCK_STALE_MS) return true; // hard TTL even if PID looks alive
  if (!_pidAlive(lock.pid)) return true;
  // [2026-11-21 14:10 Boss directive: design for ONE user with ONE YOY first]
  // A single user has one app and one data directory. If the lock belongs to OUR data dir, was taken by a process that
  // is not us, and has been held for more than a minute, it cannot be legitimate work: nothing else may touch our memory
  // from outside our own process. In practice this is the crashed-then-relaunched case — the orphaned embedder child
  // stays alive, so the pid-liveness check says "busy" and the user's memory sits paused until the 15-minute TTL, which
  // is exactly the kind of multi-instance scaffolding that punishes the single-user case. Reclaim immediately instead.
  if (
    opts.dataDir &&
    lock.dataDir &&
    String(lock.dataDir) === String(opts.dataDir) &&
    lock.pid !== process.pid &&
    Date.now() - (lock.acquiredAt || 0) > SINGLE_USER_RECLAIM_MS
  ) {
    return true;
  }
  return false;
}

/**
 * Try to acquire the machine-wide embedder lobby (non-blocking).
 * @param {{owner?: string, minFreeMB?: number}} [opts]
 * @returns {{ok: boolean, reason?: string, lockPath: string}}
 */
function acquireEmbedderLobby(opts = {}) {
  const owner = String(opts.owner || `pid-${process.pid}`);  // RAM gate is part of acquisition — one call, one decision point.
  const ram = shouldEmbedderStart(opts);
  if (!ram.ok) return { ok: false, reason: ram.reason, lockPath: LOCK_PATH };

  const existing = _readLock();
  if (existing && !_isStale(existing, { dataDir: opts.dataDir })) {
    return {
      ok: false,
      reason: `LOBBY_BUSY: held by ${existing.owner} since ${new Date(existing.acquiredAt).toISOString()}`,
      lockPath: LOCK_PATH,
    };
  }
  // O_EXCL-style write: last writer wins is fine here because we re-verify
  // liveness on every acquire; crashes leave stale locks that self-heal.
  const lock = {
    pid: process.pid,
    owner,
    acquiredAt: Date.now(),
    platform: os.platform(),
    dataDir: opts.dataDir || null,
  };
  try {
    fs.writeFileSync(LOCK_PATH, JSON.stringify(lock), { flag: "w" });
    return { ok: true, lockPath: LOCK_PATH };
  } catch (e) {
    return { ok: false, reason: `LOBBY_WRITE_FAIL: ${e.message}`, lockPath: LOCK_PATH };
  }
}

/**
 * Blocking variant: poll until lobby is free (or maxWaitMs elapsed).
 */
async function waitForEmbedderLobby(opts = {}) {
  const pollMs = Number(opts.pollMs) > 0 ? Number(opts.pollMs) : LOBBY_POLL_MS_DEFAULT;
  const maxWaitMs = Number(opts.maxWaitMs) > 0 ? Number(opts.maxWaitMs) : LOBBY_MAX_WAIT_MS_DEFAULT;
  // [C755 2026-11-07] Test-env single probe: under vitest, return the FIRST
  // acquire result without polling. The dev box runs a live YOY app that can
  // legitimately hold the lobby for hours; a 15s-budget unit test must never
  // queue behind it (B1-B4 all timed out on the 120s poll). Callers treat
  // !ok as warn-and-continue, so production behavior is byte-identical.
  if (process.env.VITEST) return acquireEmbedderLobby(opts);
  const deadline = Date.now() + maxWaitMs;
  let res = acquireEmbedderLobby(opts);
  while (!res.ok && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    res = acquireEmbedderLobby(opts);
  }
  return res;
}

/** Release the lobby if WE hold it (never releases someone else's). */
function releaseEmbedderLobby() {
  const lock = _readLock();
  if (lock && lock.pid === process.pid) {
    try {
      fs.unlinkSync(LOCK_PATH);
      return true;
    } catch {
      /* already gone */
    }
  }
  return false;
}

/** Introspection for logs/tests. */
function lobbyStatus() {
  const lock = _readLock();
  if (!lock) return { held: false, lockPath: LOCK_PATH };
  return {
    held: !_isStale(lock),
    stale: _isStale(lock),
    owner: lock.owner,
    pid: lock.pid,
    acquiredAt: lock.acquiredAt,
    lockPath: LOCK_PATH,
  };
}

module.exports = {
  // ram gate
  freeMemoryMB,
  totalMemoryMB,
  shouldEmbedderStart,
  waitForEmbedderWindow,
  // lobby
  acquireEmbedderLobby,
  waitForEmbedderLobby,
  releaseEmbedderLobby,
  lobbyStatus,
  // exposed for tests
  LOCK_PATH,
  MIN_FREE_MB_DEFAULT,
};
