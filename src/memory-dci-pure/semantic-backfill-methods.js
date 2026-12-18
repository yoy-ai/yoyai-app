"use strict";

// AME u268 seam-1 (f0648) - backfillLessons lifted from
// src/memory-dci-pure/semantic.js class DCISemantic body (JSDoc + method).
// Dummy-class mixin: attachSemanticBackfill(DCISemantic.prototype) copies the
// methods onto the real prototype. Zone deps stay this.* instance refs.
//
// [2026-11-16 debt beat, queue row 5.0] backfillLessons was a single 187L body at
// sonarjs/cognitive-complexity 50 (cap 30). Split into ONE-OWNER phases: scan ->
// keys -> warm-up gate -> embed -> classify -> pace. Three real duplications died:
// the embedder liveness chain (3 inline copies), the setTimeout promise wrapper (4
// copies) and fs/path re-required inside 4 helpers. The r203 187L zone pin is
// re-pinned in this same commit - semantic-consts sanctions editing pinned code
// WITH an explicit re-pin, never silently.

const fs = require("fs");
const path = require("path");

const {
  EMBED_DELAY_MS,
  LESSON_BACKFILL_ABORT_STREAK,
  LESSON_ITEM_MAX_STRIKES,
  LESSON_ITEM_QUARANTINE_MS,
  LESSON_QUARANTINE_FILE,
  LESSON_EMBEDDER_WARMUP_MS,
  EMBEDDER_LEVEL_RE,
} = require("./semantic-consts.js"); // seam-2 fix: zone refs this const (unbound since seam-1 lift)

const delayMs = (ms) => new Promise((r) => setTimeout(r, ms)); // one owner: was 4 inline copies

// Embedder liveness - ONE owner. This 3-part chain used to be inlined 3x, so one
// liveness rule had three chances to disagree with itself.
function embedderIsReady() {
  const e = global.localEmbedder;
  return !!(e && e.isReady && e.isReady());
}

// --- [2026-11-04] Poison-item ledger (lives next to vectors/, per data dir) ---
// [row 5.0] path.join cannot fail for a truthy string dir — the old try/catch was a silent sink defending a non-failure.
const _embedQuarantineFile = (dir) => (dir ? path.join(dir, LESSON_QUARANTINE_FILE) : null);

/** Read {key:{n,at,err}} - never throws; a corrupt ledger must not stop backfill. */
function loadEmbedQuarantine(dir, log) {
  const f = _embedQuarantineFile(dir);
  if (!f) return {};
  try {
    if (!fs.existsSync(f)) return {};
    const parsed = JSON.parse(fs.readFileSync(f, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    // [row 5.0] Corrupt ledger used to return {} in silence — every strike died with it, so poisoned items re-embedded forever.
    if (log) log.warn(`embed quarantine: unreadable/corrupt ${f} — starting empty (${e.message})`);
    return {};
  }
}

function saveEmbedQuarantine(dir, map, log) {
  const f = _embedQuarantineFile(dir);
  if (!f) return;
  try {
    fs.writeFileSync(f, JSON.stringify(map, null, 0), "utf8");
  } catch (e) {
    if (log) log.warn(`embed quarantine: cannot persist ${f} — strike ledger not saved this run (${e.message})`);
  }
}

class SemanticBackfillMethods {
  /** [2026-11-04] Block until the local embedder is usable, or timeout.
   * Backfill fires ~1-3s before the ONNX child finishes booting; without this the
   * first three files fail with "child not running", trip the 3-strike abort and
   * the whole batch is deferred - every launch, forever (1,511 stuck lessons). */
  async _waitForEmbedder(timeoutMs) {
    if (embedderIsReady()) return true;
    try {
      // [2026-12-18, port of window #1153] ONE kick, through ensureRunning(). initialize() does nothing once the
      // embedder is initialized - which an idle spin-down leaves it, so a backfill that arrived on a spun-down
      // child waited out the whole warm-up for nothing. ensureRunning() starts a child on demand (the same
      // single-flight start embed() rides); initialize() stays as the fallback for an embedder without it.
      const kick = global.localEmbedder;
      if (kick && typeof kick.ensureRunning === "function") {
        kick
          .ensureRunning()
          .catch((_initErr) =>
            this._log?.debug(
              "[Semantic] embedder init kick failed: " + String(_initErr?.message || _initErr).slice(0, 160),
            ),
          );
      } else if (kick && typeof kick.initialize === "function") {
        kick
          .initialize()
          .catch((_initErr) =>
            this._log?.debug(
              "[Semantic] embedder init kick failed: " + String(_initErr?.message || _initErr).slice(0, 160),
            ),
          );
      }
    } catch (_) {
      /* best-effort - the poll below still applies */
    }
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() < deadline) {
      await delayMs(500);
      if (embedderIsReady()) return true;
    }
    return embedderIsReady();
  }

  // Phase 1: dir(s) -> *.md work list. One unreadable dir is logged, never fatal.
  _scanLessonFiles(dirs) {
    const files = [];
    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        const names = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
        names.sort();
        for (const name of names) files.push({ key: name.replace(/\.md$/, ""), dir, name });
      } catch (e) {
        this._log.warn(`backfillLessons: cannot read ${dir} — ${e.message}`);
      }
    }
    return files;
  }

  // Phase 2: existing keys read ONCE (per-file search() burned 3,476 round-trips).
  async _readExistingKeys() {
    const have = new Set();
    try {
      const rows = await this._lessonTable.query().select(["lessonKey"]).limit(200000).toArray();
      for (const r of rows) if (r && r.lessonKey) have.add(String(r.lessonKey));
    } catch (e) {
      // Older LanceDB without query().select - fall back to per-file dedupe.
      this._log.debug(`backfillLessons: bulk key read unavailable (${e.message}) — using per-file check`);
    }
    return have;
  }

  // Phase 3: warm-up gate. True = whole batch deferred (no strikes charged).
  async _deferIfEmbedderDown(batchLen) {
    const warm = Number.isFinite(this._embedderWarmupMs) ? this._embedderWarmupMs : LESSON_EMBEDDER_WARMUP_MS;
    if (warm <= 0) return false;
    await this._waitForEmbedder(warm);
    if (embedderIsReady() || batchLen === 0) return false;
    this._log.warn(
      `Lesson backfill: embedder still not ready after ${warm}ms — deferring all ${batchLen} files (no strikes charged to files)`,
    );
    return true;
  }

  // Phase 4: one file -> outcome tag. Batch-level consequences stay with the caller:
  // quarantined | indexed | item-fail | embedder-fail | aborted | skipped.
  async _embedOne(f, st) {
    // Poisoned item - skip ONLY once it has earned 3 strikes.
    const q = st.q[f.key];
    if (q && (q.n || 0) >= LESSON_ITEM_MAX_STRIKES && st.qNow - (q.at || 0) < LESSON_ITEM_QUARANTINE_MS) {
      return "quarantined";
    }
    try {
      const raw = fs.readFileSync(path.join(f.dir, f.name), "utf8");
      const m = raw.match(/^#\s+(.+)$/m);
      const title = m ? m[1].trim() : f.key;
      // Duplicate key in two dirs (memories root + learning): last writer wins
      // via embedLesson's delete-then-add. Deterministic because dirs are ordered.
      this._lastEmbedError = null;
      const ok = await this.embedLesson(f.key, title, raw, []);
      if (ok) {
        st.failStreak = 0;
        if (q) {
          delete st.q[f.key]; // it embeds again - clear the strike record
          st.qChanged.v = true;
        }
        return "indexed";
      }
      return this._classifyFailure(f, q, st, this._lastEmbedError || "");
    } catch (e) {
      // [row 5.0] Was a silent "skipped" — an unreadable file and an unembeddable one looked identical.
      this._log.warn(`Lesson backfill: ${f.key} failed — counted as skipped (${e.message})`);
      return "skipped";
    }
  }

  // Phase 5: EMBEDDER failure (machine state) vs ITEM failure (one poisoned file).
  // Interleaved in one body is how 3 bad files froze 1,500 good ones.
  _classifyFailure(f, q, st, errText) {
    if (embedderIsReady() && !EMBEDDER_LEVEL_RE.test(errText)) {
      // Charge the strike to the FILE, never to the run.
      const rec = q || { n: 0 };
      rec.n = (rec.n || 0) + 1;
      rec.at = st.qNow;
      rec.err = errText.slice(0, 160);
      st.q[f.key] = rec;
      st.qChanged.v = true;
      st.failStreak = 0; // item-level failure must never abort the batch
      if (rec.n >= LESSON_ITEM_MAX_STRIKES) {
        this._log.warn(
          `Lesson backfill: QUARANTINED ${f.key} after ${rec.n} strikes (${rec.err || "no error text"}) — continuing with the rest`,
        );
      }
      return "item-fail";
    }
    // Machine state, not this file's fault: pace, and abort after 3 so we never
    // saturate the event loop (Eric 2026-10-24: 1,000 ERROR lines in 4ms).
    st.failStreak++;
    if (st.failStreak >= LESSON_BACKFILL_ABORT_STREAK) {
      this._log.warn(
        `Lesson backfill: ${st.failStreak} consecutive EMBEDDER failures — deferring ${st.batchLen - st.indexed - st.skipped} of ${st.batchLen} files to next run (err: ${errText || "unknown"})`,
      );
      return "aborted";
    }
    return "embedder-fail";
  }

  // Phase 6: pacing belongs to the OUTCOME, not the call site (was 4 scattered sleeps).
  async _pace(outcome, failStreak) {
    if (outcome === "embedder-fail") return delayMs(EMBED_DELAY_MS * Math.pow(2, failStreak - 1));
    if (outcome === "indexed" || outcome === "item-fail") return delayMs(EMBED_DELAY_MS);
  }

  /**
   * [W3a 2026-10-22] Backfill lessons into the vector index — RESUMABLE.
   *
   * Three defects fixed here, all measured on the live profile:
   *
   *   1. WRONG SET. The caller passed ONE directory (`profile/memories`, the
   *      failure-lesson root) so `dci/learning` — 3,476 durable lessons — was
   *      never even opened. Accepts string | string[] now.
   *   2. NOT RESUMABLE. `.slice(0, limit)` on readdir order meant a capped run
   *      always re-processed the SAME first N files, so with 3,476 lessons and
   *      limit=1200 the tail could never be reached, ever.
   *      Now: existing keys are read once, missing files are the work list, so
   *      every run continues where the last one stopped.
   *   3. WRITE GATE. Was isReady() → an idle embedder silently skipped 100% of
   *      the batch while the caller still wrote its one-shot flag. Now gated on
   *      _writeReady() (the embedding call wakes the child itself).
   *
   * [2026-11-16] Orchestration only now - the six phases above own the logic.
   *
   * @param {string|string[]} lessonsDir - dir(s) holding *.md lessons
   * @param {number} [limit] - max files to embed THIS run (0 = no cap)
   * @returns {Promise<{indexed:number, skipped:number, total:number, missing:number}>}
   */
  async backfillLessons(lessonsDir, limit = 500) {
    const empty = { indexed: 0, skipped: 0, total: 0, missing: 0 };
    // [P0-R3] Was a silent `return empty` — a dead index looked like "nothing to do".
    if (!this._lessonTable || !this._writeReady()) {
      this._log.warn(
        `backfillLessons: lesson index UNAVAILABLE (table=${!!this._lessonTable}, writeReady=${this._writeReady()}) — 0 embedded this run`,
      );
      return empty;
    }
    const dirs = (Array.isArray(lessonsDir) ? lessonsDir : [lessonsDir]).filter(Boolean);
    const files = this._scanLessonFiles(dirs);
    if (files.length === 0) return empty;
    const have = await this._readExistingKeys();
    const missing = files.filter((f) => !have.has(f.key));
    const batch = limit > 0 ? missing.slice(0, limit) : missing;

    const st = {
      indexed: 0,
      skipped: files.length - missing.length,
      quarantined: 0,
      failStreak: 0, // [P1-7] consecutive EMBEDDER-level failures in THIS run
      batchLen: batch.length,
      qDir: this._vectorsDir || null,
      q: loadEmbedQuarantine(this._vectorsDir || null, this._log),
      qNow: Date.now(),
      qChanged: { v: false },
    };
    if (await this._deferIfEmbedderDown(batch.length)) {
      return { indexed: 0, skipped: st.skipped, missing: missing.length, total: files.length };
    }

    for (const f of batch) {
      const outcome = await this._embedOne(f, st);
      if (outcome === "aborted") break;
      if (outcome === "indexed") st.indexed++;
      else st.skipped++;
      if (outcome === "quarantined") st.quarantined++;
      await this._pace(outcome, st.failStreak);
    }
    if (st.qChanged.v) saveEmbedQuarantine(st.qDir, st.q, this._log);

    const stillMissing = missing.length - st.indexed;
    this._log.info(
      `Lesson backfill: ${st.indexed} indexed, ${st.skipped} skipped` +
        (st.quarantined ? ` (${st.quarantined} quarantined)` : "") +
        `, ${stillMissing} still missing (total ${files.length}, dirs: ${dirs.length})`,
    );
    return { indexed: st.indexed, skipped: st.skipped, total: files.length, missing: stillMissing };
  }
}

// ONE wiring list. Two hardcoded lines is how a phase gets added and not attached -
// the exact "_waitForEmbedder is not a function" failure, made impossible.
const ATTACHED_METHODS = [
  "backfillLessons",
  "_waitForEmbedder",
  "_scanLessonFiles",
  "_readExistingKeys",
  "_deferIfEmbedderDown",
  "_embedOne",
  "_classifyFailure",
  "_pace",
];

function attachSemanticBackfill(proto) {
  for (const name of ATTACHED_METHODS) proto[name] = SemanticBackfillMethods.prototype[name];
}

module.exports = { attachSemanticBackfill, ATTACHED_METHODS, embedderIsReady };
