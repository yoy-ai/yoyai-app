"use strict";
/**
 * Atomic file write utility — write-to-temp-then-rename.
 *
 * Root cause this solves (2026-10-16/17):
 *   A plain `fs.writeFileSync(target, ...)` truncates `target` to 0 bytes BEFORE
 *   writing. Under concurrent load (multiple sessions / parallel test workers /
 *   overlapping async writes), another reader can read the 0-byte or half-written
 *   file → "Unexpected end of JSON input".
 *
 *   This was the proven root cause of the r02 topic + relay history flakes. The
 *   same file class (hot JSON state stores) is fixed here by writing to a temp
 *   file in the SAME directory and then `rename(2)`-ing it over the target.
 *
 *   `rename(2)` on POSIX (same filesystem) is atomic: a concurrent reader only
 *   ever observes either the OLD complete file or the NEW complete file —
 *   never a partial write. `rename` also works atomically on Windows for the
 *   replace case since Node uses MoveFileEx with MOVEFILE_REPLACE_EXISTING.
 *
 *   One Windows-only gap closed 2026-12-07: two writers replacing the SAME file
 *   at once can have one rename refused (EPERM / EBUSY). A refused replace is
 *   retried briefly - see "rename retry" below.
 *
 * Usage:
 *   const { writeFileAtomicSync, writeJsonAtomicSync } = require(".../atomic-write");
 *   writeJsonAtomicSync("/path/to/state.json", obj);
 *
 *   // awaitable siblings — same guarantees, for hot paths that must not block:
 *   const { writeFileAtomic, writeJsonAtomic } = require(".../atomic-write");
 *   await writeJsonAtomic("/path/to/checkpoint.json", cp);
 */
const fs = require("fs");
const path = require("path");

// [W1110-A135] Bounded observability for the two recoverable failures below.
// Both used to be an empty catch with no trail. A silent mkdir failure and a
// temp-file cleanup failure are exactly how "0 tmp residue" quietly stops being
// true: the temp file is the only on-disk trace that an atomic write died, and
// nothing was ever logged about it.
//
// warn-once per process on purpose: this util is on the hot path of ~100
// connector/state saves, so a persistent failure (read-only volume, exhausted
// quota) must not turn every save into a log line.
//
// The caught error object is never inspected — only the paths we already hold.
const _atomicWriteFailures = { mkdir: 0, tmpCleanup: 0, renameRefused: 0, renameExhausted: 0 };
// SINGLE OWNER of the trail: both twins carried this block verbatim (4 copies),
// so the wording drifted in 4 places. `kind` keys the counter, so mkdir and
// temp-cleanup keep INDEPENDENT warn-once flags.
const _TRAIL = {
  mkdir: (dir) => "[atomic-write] mkdir failed for " + dir + " — write attempted anyway",
  tmpCleanup: (tmp) => "[atomic-write] temp cleanup failed; residue left at " + tmp,
  renameRefused: (target) =>
    "[atomic-write] rename onto " + target + " was refused and retried (another writer or a reader held the file)",
  renameExhausted: (target) =>
    "[atomic-write] rename onto " + target + " kept being refused - write abandoned, temp removed",
};
const _noteFailure = (kind, target) => {
  if (++_atomicWriteFailures[kind] === 1)
    console.warn(_TRAIL[kind](target) + " (warned once per process; further failures only counted)");
};

// [2026-12-07 rename retry] Unique temps fixed the SHARED-temp race (r02 / W1116), but
// two writers with two different temps can still lose on Windows: both rename onto
// the same destination at once and the OS refuses one of them (EPERM / EBUSY /
// EACCES - the destination is briefly held by the other replace, by a reader or by a
// scanner). The refusal is transient and the temp is already complete on disk, so the
// rename is retried a bounded number of times with a short backoff. Nothing else
// about the write changes: the temp stays in place between attempts, and when the
// retries run out the LAST error is thrown exactly as before (temp removed first).
//
// Scope is deliberately narrow: only a replace collision is retried, i.e. the
// destination already exists as a regular file. A refusal onto a missing path or a
// directory is not transient (the A5 / A135-3 shape) and still fails at once.
//
// Measured before this existed (Windows, origin/main a691001e5): "N concurrent
// awaiters" rejected 4 with EPERM, the concurrent-reader test crashed on EPERM, and
// the 8-writer digest test failed 1-2 runs out of 3.
const RENAME_RETRY_DELAYS_MS = Object.freeze([1, 2, 5, 10, 20, 40, 80]);
/**
 * Base delay +/- 50% jitter. Writers that were refused together (they all hit the
 * same held window) would otherwise retry together and be refused together again.
 */
function retryDelayMs(attempt) {
  return RENAME_RETRY_DELAYS_MS[attempt] * (0.5 + Math.random());
}
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
// Bounded main-thread sleep for the sync twin. Atomics.wait is refused on a browser
// main thread (a renderer that loads this util); fall back to a short busy wait there.
const _SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  try {
    Atomics.wait(_SLEEP_CELL, 0, 0, ms);
  } catch (_) {
    // expected where Atomics.wait is refused (a browser main thread): the bounded busy wait below is the fallback
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // spin: bounded by RENAME_RETRY_DELAYS_MS, only reached under rename contention
    }
  }
}
/**
 * Reads e.code WITHOUT letting a hostile getter throw out of the failure path
 * (A135-5: the caught error must never produce a secondary error). Anything
 * unreadable is simply "not retryable".
 */
function isRenameRefusal(e) {
  try {
    return RENAME_RETRY_CODES.has(e && e.code);
  } catch (_) {
    return false;
  }
}
function renameRetryDue(attempt, e, collision) {
  return collision && attempt < RENAME_RETRY_DELAYS_MS.length && isRenameRefusal(e);
}
function isReplaceCollisionSync(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch (_) {
    return false; // missing or unreadable destination: not a replace collision, do not retry
  }
}
async function isReplaceCollision(filePath) {
  try {
    return (await fs.promises.stat(filePath)).isFile();
  } catch (_) {
    return false; // same class as the sync twin
  }
}
function renameSyncWithRetry(tmp, filePath) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.renameSync(tmp, filePath);
    } catch (e) {
      if (!renameRetryDue(attempt, e, isReplaceCollisionSync(filePath))) {
        if (attempt > 0) _noteFailure("renameExhausted", filePath);
        throw e;
      }
      if (attempt === 0) _noteFailure("renameRefused", filePath);
      sleepSync(retryDelayMs(attempt));
    }
  }
}
async function renameAsyncWithRetry(tmp, filePath) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.promises.rename(tmp, filePath);
    } catch (e) {
      // Only a refused REPLACE is transient. The destination is inspected on failure
      // only, so the happy path makes no extra syscall.
      const collision = await isReplaceCollision(filePath);
      if (!renameRetryDue(attempt, e, collision)) {
        if (attempt > 0) _noteFailure("renameExhausted", filePath);
        throw e;
      }
      if (attempt === 0) _noteFailure("renameRefused", filePath);
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
    }
  }
}

/**
 * Atomically write `data` to `filePath`.
 * @param {string} filePath - target file
 * @param {string|Buffer} data - content
 * @param {string} [encoding="utf8"] - encoding (ignored for Buffer)
 * @param {{mode?:number, fsync?:boolean, mkdir?:boolean}} [opts] - write options
 *   (`mode` only; the temp name stays owned here so callers cannot re-invent it)
 */
function writeFileAtomicSync(filePath, data, encoding = "utf8", opts = {}) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmp = path.join(dir, `.${base}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  // opts.mkdir=false: caller owns its dir — never create it implicitly
  if (opts.mkdir !== false)
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (_) {
      _noteFailure("mkdir", dir); // non-fatal: the write below fails on its own if dir is unusable
    }
  const writeOpts = typeof opts.mode === "number" ? { encoding, mode: opts.mode } : encoding;
  try {
    const fd = opts.fsync ? fs.openSync(tmp, "w") : null;
    try {
      fs.writeFileSync(fd === null ? tmp : fd, data, writeOpts);
      if (fd !== null) fs.fsyncSync(fd);
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    renameSyncWithRetry(tmp, filePath);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      _noteFailure("tmpCleanup", tmp);
    }
    throw e;
  }
}

/**
 * Atomically write a JSON-serialised object to `filePath`.
 * @param {string} filePath - target file
 * @param {*} obj - value to serialise
 * @param {number} [spacing=2] - JSON.stringify indent
 */
function writeJsonAtomicSync(filePath, obj, spacing = 2, opts = {}) {
  return writeFileAtomicSync(filePath, JSON.stringify(obj, null, spacing), "utf8", opts);
}

/**
 * Awaitable twin of writeFileAtomicSync — identical guarantees, no sync I/O.
 *
 * WHY THIS EXISTS (debt queue row 5.0, filed 18:33)
 * ------------------------------------------------
 * Until now this module exported only *Sync. Any async hot path therefore could
 * not use the owner at all and hand-rolled `tmp + rename` instead —
 * src/runtime/file-agent/ingestion-coordinator.js:329 shared ONE
 * `<dir>/.ingestion-checkpoint.json.tmp` across every concurrent
 * saveCheckpoint(), i.e. the r02 rename race again: two writers, one temp, the
 * rename loser dies ENOENT.
 *
 * The mechanical "swap it for the sync call" fix was correctly REJECTED: that
 * path deliberately awaits (B2, 2026-08-22 — "async write, never blocks the
 * main process"), so the sync call would trade a rare rename race for blocking
 * the event loop on every checkpoint save. The missing piece was this function,
 * not a call-site edit.
 *
 * The temp name, mode passthrough, mkdir behaviour and self-cleanup are
 * deliberately NOT re-derived here: same expression, same opts contract, same
 * failure counters as the sync twin. Two copies of "what makes a temp unique"
 * is exactly the duplication that produced this bug class in the first place —
 * if the naming rule ever changes it must change in one place.
 *
 * @param {string} filePath - target file
 * @param {string|Buffer} data - content
 * @param {string} [encoding="utf8"] - encoding (ignored for Buffer)
 * @param {{mode?:number, fsync?:boolean, mkdir?:boolean}} [opts] - write options
 * @returns {Promise<void>}
 */
async function writeFileAtomic(filePath, data, encoding = "utf8", opts = {}) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  // Same unique-temp rule as the sync twin: pid + timestamp + randomness, so
  // concurrent WRITERS (not just concurrent readers) never share a temp path.
  const tmp = path.join(dir, `.${base}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  // opts.mkdir=false: caller owns its dir — never create it implicitly
  if (opts.mkdir !== false)
    try {
      await fs.promises.mkdir(dir, { recursive: true });
    } catch (_) {
      _noteFailure("mkdir", dir); // same class as the sync twin, so it shares that counter
    }
  const hasMode = typeof opts.mode === "number";
  const writeOpts = hasMode ? { encoding, mode: opts.mode } : encoding;
  try {
    if (opts.fsync) {
      // mode must be applied at CREATION time, i.e. on open(), not on the write.
      const fh = await fs.promises.open(tmp, "w", hasMode ? opts.mode : 0o666);
      try {
        await fh.writeFile(data, writeOpts);
        await fh.sync();
      } finally {
        await fh.close();
      }
    } else {
      await fs.promises.writeFile(tmp, data, writeOpts);
    }
    await renameAsyncWithRetry(tmp, filePath);
  } catch (e) {
    try {
      await fs.promises.unlink(tmp);
    } catch (_) {
      _noteFailure("tmpCleanup", tmp);
    }
    throw e;
  }
}

/**
 * Awaitable twin of writeJsonAtomicSync.
 * @param {string} filePath - target file
 * @param {*} obj - value to serialise
 * @param {number} [spacing=2] - JSON.stringify indent
 */
async function writeJsonAtomic(filePath, obj, spacing = 2, opts = {}) {
  return writeFileAtomic(filePath, JSON.stringify(obj, null, spacing), "utf8", opts);
}

module.exports = { writeFileAtomicSync, writeJsonAtomicSync, writeFileAtomic, writeJsonAtomic };
