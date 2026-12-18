// scheduler/dedup-family.js — [AME C559] dedup family
//
// Verbatim lift of the DEDUP band of scheduler/index.js (119L, 3 methods):
//   _fingerprint / _findByFingerprint / _dedupTasks
// Bug-history preserved verbatim: multilingual-safe fingerprinting (CJK ranges
//   kept — a [^a-z0-9 ] filter once wiped CJK messages to "" so every CJK task
//   collided on "type:"), fuzzy re-generation for legacy NONE fingerprints,
//   30-day zombie-recurring expiry + 7-day one-shot/ DONE expiry.
//
// Deps contract (r121/C554/C555/C556/C557 idiom): ZERO module-scope captures,
// ZERO apply-time deps. Everything resolves at call time:
//   - this.store.getTasks() / this.store.removeTask(id)   (constructor-initialised)
//   - this._fingerprint                                   (this file, prototype)
//   - logger   (lazy call-time require("../logger.js"), C520 idiom — the single
//               documented insertion, in _dedupTasks only, its sole consumer)
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — fingerprint generation, fuzzy lookup, dedupe+expiry sweep.
function applyDedupFamily(TaskScheduler) {
  /** Generate a fingerprint for dedup based on message content + type */
  TaskScheduler.prototype._fingerprint = function (message, type) {
    // Normalise: lowercase, trim, collapse whitespace, remove common filler
    // Multilingual-safe: keep CJK ranges too (previously [^a-z0-9 ] wiped CJK
    // messages to empty string → all CJK tasks collided on "type:" fingerprint)
    const filler = new Set([
      "the",
      "a",
      "an",
      "my",
      "to",
      "for",
      "from",
      "and",
      "in",
      "at",
      "of",
      "check",
      "current",
      "price",
      "on",
    ]);
    const normalised = (message || "")
      .toLowerCase()
      .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af ]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .filter((w) => w && !filler.has(w))
      .slice(0, 8)
      .join(" ");
    return type + ":" + normalised;
  };

  TaskScheduler.prototype._findByFingerprint = function (fp) {
    // Exact match first
    const tasks = this.store.getTasks();
    const exact = tasks.find((t) => t.fingerprint === fp);
    if (exact) return exact;

    // Fuzzy match: re-generate fingerprints for tasks with NONE/missing
    // and compare normalized forms
    const fpNorm = fp.split(":").slice(1).join(":"); // strip type prefix for comparison
    for (const t of tasks) {
      if (t.fingerprint && t.fingerprint !== "NONE") continue; // already has valid fp
      const regenFp = this._fingerprint(t.message, t.type);
      if (regenFp === fp) return t;
      // Also compare normalized forms directly
      const regenNorm = regenFp.split(":").slice(1).join(":");
      if (regenNorm === fpNorm) return t;
    }
    return null;
  };

  /** Remove exact + fuzzy duplicates (same fingerprint) — keep the newest.
   *  Also remove expired tasks (not fired in 30 days). */
  TaskScheduler.prototype._dedupTasks = function () {
    const logger = require("../logger.js"); // [AME C559] lazy call-time require (C520 idiom)
    const tasks = this.store.getTasks();
    const now = Date.now();
    const seen = new Map();
    const toRemove = [];

    for (const t of tasks) {
      // --- Expiry check ---
      if (t.status === "DONE" || !t.active) {
        // Already done — remove if older than 7 days
        if (t.createdAt && now - t.createdAt > 7 * 24 * 60 * 60 * 1000) {
          toRemove.push(t.id);
          continue;
        }
      }
      if (t.type === "recurring" && t.active && t.createdAt) {
        // Recurring task never fired in 30 days — likely zombie
        const age = now - t.createdAt;
        const neverFired = !t.lastFiredAt || t.lastFiredAt === 0;
        if (neverFired && age > 30 * 24 * 60 * 60 * 1000) {
          logger.debug(
            '[Scheduler] Expiry: removing zombie task "' +
              (t.message || "").slice(0, 40) +
              '" (never fired in 30 days)',
          );
          toRemove.push(t.id);
          continue;
        }
      }
      if (t.type === "one-shot" && t.status === "PENDING" && t.fireAt && t.fireAt < now - 7 * 24 * 60 * 60 * 1000) {
        // One-shot pending for over 7 days past fire time — expired
        logger.debug('[Scheduler] Expiry: removing expired one-shot "' + (t.message || "").slice(0, 40) + '"');
        toRemove.push(t.id);
        continue;
      }

      // --- Dedup check ---
      const fp = t.fingerprint && t.fingerprint !== "NONE" ? t.fingerprint : this._fingerprint(t.message, t.type);
      if (seen.has(fp)) {
        toRemove.push(t.id);
      } else {
        seen.set(fp, t.id);
      }
    }

    // Remove duplicates + expired tasks
    const unique = [...new Set(toRemove)];
    for (const id of unique) {
      logger.debug("[Scheduler] Dedup/expiry: removing task " + id);
      this.store.removeTask(id);
    }
    if (unique.length) {
      logger.debug("[Scheduler] Removed " + unique.length + " duplicate/expired tasks");
    }
  };
}

module.exports = { applyDedupFamily };
