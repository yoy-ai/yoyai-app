/**
 * DCI Memory — Write Queue
 * Serializes all file writes. No concurrent access. Safe for production.
 * Uses a simple promise chain — each write waits for the previous to complete.
 *
 * [HARDENED 2026-09-10] Atomic overwrite + single .bak rotation.
 * Crash mid-write previously corrupted topic cards / facts JSON permanently
 * (store layer had ZERO backup — chat side had 3, memory had none).
 * Now: tmp write → fsync → rename (POSIX atomic), with .bak of the previous version.
 *
 * [2026-11-09] silent-catch answers (Bible §5, audit sweep): mkdir + tmp-cleanup
 * EMPTY catches now carry voice. mkdir recursive does NOT throw on existing dirs,
 * so its catch only ever saw REAL failures (EACCES/ENOSPC/ENOTDIR) which silently
 * surfaced later as a misleading ENOENT from openSync. Both sites: warn (+ rethrow
 * for mkdir — its sole caller writeFileAtomicSync already throws on failure).
 */

const fs = require("fs");
const path = require("path");
// Single owner of the temp-name + write/fsync + rename + self-cleanup mechanism.
// Aliased on purpose: the static method below is also named writeFileAtomicSync,
// so a bare require() would shadow-confuse the call site into recursing.
const { writeFileAtomicSync: writeFileAtomicOwner } = require("../runtime/util/atomic-write");

class WriteQueue {
  constructor() {
    this._chain = Promise.resolve();
  }

  /**
   * Enqueue a write operation. Returns a promise that resolves when complete.
   * @param {Function} op - () => result or Promise<result>
   * @returns {Promise<any>}
   */
  enqueue(op) {
    const run = this._chain.then(() => op());
    // Don't let a failed op break the chain for subsequent writes
    this._chain = run.catch((err) => {
      console.warn(`[WriteQueue] queued op failed; chain kept alive — ${String(err && err.message).slice(0, 200)}`);
    });
    return run;
  }

  // ── File operation wrappers ──

  appendFileSync(filePath, data) {
    return this.enqueue(() => fs.appendFileSync(filePath, data));
  }

  /**
   * Atomic serialized overwrite.
   * tmp file → fsync → rename (POSIX atomic). Previous version kept as .bak.
   */
  writeFileSync(filePath, data, opts = {}) {
    return this.enqueue(() => WriteQueue.writeFileAtomicSync(filePath, data, opts));
  }

  /**
   * Static atomic write — safe to call without an instance (e.g. summarizer).
   * Unique tmp name (pid+ts) avoids collisions; rename is the only visible step.
   * On failure the original file is untouched (tmp is cleaned up).
   */
  static writeFileAtomicSync(filePath, data, opts = {}) {
    // mkdir stays HERE on purpose: WriteQueue.mkdir warns AND RETHROWS on a real
    // failure (ENOTDIR/EACCES), which is what stopped the misleading-ENOENT
    // masquerade. The owner's mkdir only warns-once and continues, so passing it
    // through would silently downgrade that guarantee.
    const dir = path.dirname(filePath);
    WriteQueue.mkdir(dir);
    // Single .bak rotation — the owner has no backup concept, so it stays local.
    if (opts.backup !== false) {
      try {
        if (fs.existsSync(filePath)) fs.copyFileSync(filePath, filePath + ".bak");
      } catch {
        /* best-effort backup */
      }
    }
    // Temp name, full-write+fsync, rename and self-cleanup are NOT re-derived
    // here any more — they are the single owner's (see require above).
    //
    // fsync:true is not optional. The hand-rolled version always fsynced, and
    // facts / topic cards are re-derivable from nothing if the write is lost;
    // the owner DEFAULTS fsync OFF, so a bare delegation would have silently
    // traded crash-durability for tidiness while every suite stayed green.
    //
    // String(data) preserves the old coercion: writeFileSync rejects a number,
    // which the previous Buffer.from(String(...)) path accepted.
    const payload = Buffer.isBuffer(data) ? data : String(data);
    const encoding = Buffer.isBuffer(data) ? undefined : opts.encoding || "utf8";
    writeFileAtomicOwner(filePath, payload, encoding, { fsync: true, mkdir: false });
  }

  // Async convenience wrapper (fsp-style call sites)
  static writeFileAtomic(filePath, data, opts = {}) {
    return Promise.resolve().then(() => WriteQueue.writeFileAtomicSync(filePath, data, opts));
  }

  static readFile(filePath) {
    try {
      return fs.readFileSync(filePath, "utf-8");
    } catch {
      return null;
    }
  }

  static exists(filePath) {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  }

  static mkdir(dirPath) {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
    } catch (err) {
      // silent-catch answer (audit 2026-11-09): recursive mkdir does NOT throw
      // on an existing dir, so this catch only sees REAL failures (EACCES /
      // ENOSPC / ENOTDIR). Previously they vanished here and resurfaced as a
      // misleading ENOENT from openSync. Warn + rethrow — the sole caller is
      // writeFileAtomicSync, whose failure path already throws to its caller.
      console.warn(`[WriteQueue] mkdir failed: ${dirPath} — ${err.message}`);
      throw err;
    }
  }

  static statSize(filePath) {
    try {
      return fs.statSync(filePath).size;
    } catch {
      return 0;
    }
  }
}

module.exports = { WriteQueue };
