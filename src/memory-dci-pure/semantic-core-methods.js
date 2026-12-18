"use strict";

// AME u268 seam-2 (f0710→f0715) — SINGLE OWNER of DCISemantic's four core methods
// (_doInit, searchLessons, search, rebuild): semantic.js requires this mixin and
// attaches it via attachSemanticCore(DCISemantic.prototype); structure is guarded
// _doInit's init stages live in ./semantic-init-methods.js (InitMethods), attached
// by the same attachSemanticCore — see that file for lineage.
// by r204-u268-semantic-core-split.test.js (AST zone pins, re-pinned on edit).
// The old "lifted BYTE-VERBATIM from semantic.js" lineage note was stale — the
// direction reversed at the seam-2 split.
// Consts come from ./semantic-consts.js; everything else is this.* — mixin-safe.

const fs = require("fs");
const path = require("path");
const {
  TABLE_NAME,
  LESSON_TABLE_NAME,
  EMBEDDING_DIM,
  EMBEDDING_MODEL,
  MAX_CONCURRENT,
  EMBED_DELAY_MS,
  CIRCUIT_BREAKER_THRESHOLD,
} = require("./semantic-consts.js");
const { attachInitCore } = require("./semantic-init-methods.js");

// Turns kept per session by search(). 1 made multi-evidence recall structurally
// impossible (43.8% of cat-3's multi-evidence questions have ALL gold turns inside one
// session, so a 4-turn question could only ever receive 1). 3 still stops one chatty
// session from flooding the window. Named here rather than inline so the fetch limit
// below and the dedupe loop cannot drift apart.
const PER_SESSION_CAP_DEFAULT = 3;

// [P0-R3 2026-11-02] Rate limit for the lesson-index health warning. Without this
// a dead index would log on EVERY message.
const LESSON_WARN_THROTTLE_MS = 10 * 60 * 1000;

// Single owner for fresh-table bootstrap — was inlined at THREE sites (dimension
// migration, first run, lessons index): create an empty table at EMBEDDING_DIM
// from one sentinel row, open it, drop the sentinel. Schema shape per caller.
async function _createFreshTable(db, tableName, sentinelRow, deleteFilter) {
  const arrow = require("@lancedb/lancedb");
  await db.createTable(tableName, arrow.makeArrowTable([sentinelRow], { vectorStoreType: "cosine" }));
  const table = await db.openTable(tableName);
  await table.delete(deleteFilter);
  return table;
}

// Shared sentinel row for the conversations table (schema-defining; deleted after open).
const CONV_SENTINEL = {
  vector: new Array(EMBEDDING_DIM).fill(0),
  sessionId: "__schema__",
  date: "1970-01-01",
  turnIndex: -1,
  preview: "__schema__",
};

// ── rebuild() single owners (2026-11-19 cc33 debt split, same pattern as the
// _doInit split) — each helper owns exactly one concern of the corpus walk. ──

// Pass 1: count total turns across all corpus files (progress denominator).
// Unreadable files here count as 0 turns — logged bounded, never fatal.
function _countCorpusTurns(self, files, corpusDir) {
  let total = 0;
  for (const f of files) {
    try {
      const content = fs.readFileSync(path.join(corpusDir, f), "utf8");
      const lines = content.split("\n").filter((l) => l.trim());
      total += lines.length;
    } catch (_) {
      self._log?.debug(
        "[Semantic] rebuild: corpus read failed — file skipped: " + String(_?.message || _).slice(0, 160),
      );
    }
  }
  return total;
}

// Read one session file into trimmed lines. Returns null when the file must be
// SKIPPED (unreadable) — the caller's `continue` preserves the original
// file-level skip semantics.
// [Bible §5 2026-11-09] same convention as store-sessions getSession probes:
// ENOENT (session never existed / probe fall-through) stays silent; anything
// else (perms, EISDIR, partial read) would silently shrink the recall corpus.
function _readSessionLines(self, corpusDir, file) {
  try {
    const content = fs.readFileSync(path.join(corpusDir, file), "utf8");
    return content.split("\n").filter((l) => l.trim());
  } catch (readErr) {
    if (readErr && readErr.code !== "ENOENT") {
      self._log.warn(
        "Rebuild skipped unreadable session file " +
          file +
          " (" +
          (readErr.code || readErr.message || readErr) +
          ") — its turns left the semantic index",
      );
    }
    return null;
  }
}

// Embed one line into a record, or classify why not.
//   { skipped: true }         — original inline `continue` (short/empty text)
//   { skipped: false }        — original catch path: counted, nothing queued
//   { record }                — success: queue for batch insert
// Preserves the pre-split semantics exactly: a failed embed does NOT skip the
// completed++ / progress / rate-limit tail that the caller runs.
async function _embedTurnRecord(self, line, turnIndex, sessionId) {
  try {
    const turn = JSON.parse(line.trim());
    const fullText = ((turn.user || "") + " " + (turn.assistant || "")).trim();
    if (!fullText || fullText.length < 5) return { skipped: true };

    const vector = await self._embed(fullText);
    const preview = self._makePreview(turn.user || "", turn.assistant || "");

    return {
      skipped: false,
      record: {
        vector,
        sessionId,
        date: turn.date || "1970-01-01",
        turnIndex,
        preview,
      },
    };
  } catch (err) {
    self._log.debug("Embed failed during rebuild: " + err.message);
    return { skipped: false };
  }
}

// Batch insert per file. [Bible §5 2026-11-09] a failed batch add = every turn
// of this file silently missing from the semantic index. Must answer.
async function _flushRecordsBatch(self, lancedb, file, records) {
  if (records.length > 0) {
    const _turnCount = records.length;
    try {
      const arrowTable = lancedb.makeArrowTable(records.splice(0, records.length));
      await self._table.add(arrowTable);
    } catch (addErr) {
      self._log.warn(
        "Rebuild batch insert failed for " +
          file +
          " (" +
          _turnCount +
          " turns) — those turns left the semantic index: " +
          ((addErr && addErr.message) || addErr),
      );
    }
  }
}

class SemanticCoreMethods {
  async _doInit(opts) {
    // Path resolution, table open/migrate, lessons bootstrap and fail-closed teardown
    // live in ./semantic-init-methods.js (single owners, zone-pinned).
    await this._initResolvePaths(opts);

    try {
      // _initOpenMainTable assigns this._table itself (open-or-create, migrate);
      // it returns nothing — assigning its result would clobber this._table.
      await this._initOpenMainTable(opts);

      // ── Auto-rebuild after dimension migration — DEFERRED ──
      // Rebuild happens in setApiKey() when API key becomes available
      if (this._needsRebuild) {
        this._needsRebuildAfterMigration = true;
        this._log.info("Dimension migration detected — rebuild deferred until API key is set");
      }

      await this._initLessonsTable();

      this._ready = true;
      this._log.info("Semantic index initialized — direct LanceDB mode");
      this._log.info("Embedding model: " + EMBEDDING_MODEL + " (" + EMBEDDING_DIM + "D)");
      this._log.info(
        "Buffer queue: maxConcurrent=" +
          MAX_CONCURRENT +
          ", delay=" +
          EMBED_DELAY_MS +
          "ms, circuitBreaker=" +
          CIRCUIT_BREAKER_THRESHOLD,
      );
    } catch (err) {
      // best-effort: init failure degrades to grep-only via _initFailClosed (warn + _ready=false)
      this._initFailClosed(err);
    }
  }

  /**
   * Semantic search over lessons. Returns [] on any failure (callers fall back to keyword).
   * @returns {Promise<Array<{lessonKey,title,tags,preview,score}>>}
   */
  async searchLessons(query, maxResults = 5) {
    // [W3b] Read-side: an idle embedder must not silently kill semantic recall.
    // _writeReady() only proves the index is open; _embed() wakes the child.
    //
    // [P0-R3 2026-11-02] SILENT-FAILURE GUARD. Every early return here used to be a
    // bare `return []`, so a dead/empty index looked identical to "no match" and
    // semantic lesson recall failed invisibly for months. Counters + a throttled
    // warn make the state observable via lessonIndexHealth() / logs.
    const stats = (this._lessonSearchStats = this._lessonSearchStats || {
      calls: 0,
      hits: 0,
      empty: 0,
      unavailable: 0,
      lastWarnAt: 0,
    });
    stats.calls++;
    if (!this._lessonTable || !this._writeReady()) {
      stats.unavailable++;
      const now = Date.now();
      if (now - stats.lastWarnAt > LESSON_WARN_THROTTLE_MS) {
        stats.lastWarnAt = now;
        this._log.warn(
          "searchLessons: lesson index UNAVAILABLE (table=" +
            !!this._lessonTable +
            ", writeReady=" +
            this._writeReady() +
            ") — semantic lesson recall is DEAD. calls=" +
            stats.calls +
            " unavailable=" +
            stats.unavailable,
        );
      }
      return [];
    }
    if (!query?.trim()) return [];
    if (this._circuitOpen) return [];
    try {
      const queryVector = await this._embed(query);
      if (!queryVector || queryVector.length === 0) return [];
      const results = await this._lessonTable.search(queryVector).limit(maxResults).toArray();
      if (!results || results.length === 0) {
        stats.empty++;
        return [];
      }
      stats.hits++;
      return results.map((r) => ({
        lessonKey: r.lessonKey,
        title: r.title || "",
        tags: (() => {
          try {
            return JSON.parse(r.tags || "[]");
          } catch (_) {
            return [];
          }
        })(),
        preview: r.preview || "",
        score: Math.max(0, 1 - (r._distance || 1) / 2),
        source: "semantic-lesson",
      }));
    } catch (err) {
      this._log.warn("searchLessons failed: " + err.message);
      return [];
    }
  }

  /**
   * Semantic search — finds conversations by MEANING, not just keywords.
   * Returns session_id pointers + preview (same format as grep).
   */
  async search(query, opts = {}) {
    // [W3b] Read-side: same reason as searchLessons() — idle != unavailable.
    if (!this._writeReady()) return [];
    if (!query?.trim()) return [];
    if (this._circuitOpen) {
      this._log.warn("Semantic search skipped — circuit breaker open");
      return [];
    }

    // `topK` is an alias because memory-dci-pure/tools.js has always called this with
    // { topK: maxResults } (two sites) while this method only read { maxResults }, so
    // those callers silently got the 15 default regardless of what they asked for.
    const maxResults = opts.maxResults || opts.topK || 15;

    try {
      // [T2-AR 2026-11-15] opts.vector: a caller that already holds this query's
      // embedding (searchMany batches N texts into ONE embedBatch IPC) passes it
      // here and skips the per-call embed. Guarded by dimension so a stale or
      // foreign vector can never silently poison the LanceDB scan; anything that
      // is not a full-length Float array falls through to the normal embed path.
      const pcv = opts.vector;
      let queryVector;
      if (Array.isArray(pcv) && pcv.length === EMBEDDING_DIM && pcv.every((x) => typeof x === "number")) {
        queryVector = pcv;
      } else {
        queryVector = await this._embed(query);
      }
      if (!queryVector || queryVector.length === 0) return [];

      // Fetch enough candidates to fill maxResults AFTER the per-session cap, otherwise
      // widening the cap would only ever return fewer distinct sessions.
      const fetchLimit = Math.max(maxResults * 2, maxResults * PER_SESSION_CAP_DEFAULT);
      const q = this._table.search(queryVector).limit(fetchLimit);
      const results = await q.toArray();

      if (!results || results.length === 0) return [];

      // Deduplicate by sessionId — bounded turns per session. Keeping ONE turn
      // per session made multi-evidence recall structurally impossible (a
      // session's other gold turns were discarded before the slice no matter
      // how well they ranked). A per-session cap keeps the original reason for
      // deduping (one chatty session must not flood the window) while letting
      // multi-evidence questions see their gold turns. [T2-AK 2026-11-15]
      // opts.perSessionCap lets a caller ask for the old one-turn behaviour, or widen
      // it for a session-heavy corpus. Bounded below at 1 so a caller can never disable
      // the flood guard entirely.
      const PER_SESSION_CAP = Math.max(1, opts.perSessionCap || PER_SESSION_CAP_DEFAULT);
      // Collect ALL candidates per session, then order within the session. The previous
      // form assumed results arrive distance-sorted ("list[list.length-1] is the worst"),
      // which is true for LanceDB today but is an unstated invariant: if the ordering ever
      // changes, the wrong turn is evicted and nothing fails loudly. Sorting explicitly
      // costs nothing at these sizes and removes the assumption.
      const bySession = new Map(); // sid -> every candidate turn seen
      for (const r of results) {
        const sid = r.sessionId;
        const list = bySession.get(sid);
        if (list) list.push(r);
        else bySession.set(sid, [r]);
      }

      const kept = [];
      for (const list of bySession.values()) {
        list.sort((a, b) => (a._distance || 1) - (b._distance || 1));
        for (const r of list.slice(0, PER_SESSION_CAP)) kept.push(r);
      }

      // Global order across the kept set, so the window is the best mix overall rather
      // than "whichever sessions happened to come first".
      const deduped = kept.sort((a, b) => (a._distance || 1) - (b._distance || 1)).slice(0, maxResults);

      return deduped.map((r) => ({
        session_id: r.sessionId,
        date: r.date,
        preview: r.preview || "",
        score: Math.max(0, 1 - (r._distance || 1) / 2),
        relativeTime: this._relativeTime(r.date),
        source: "semantic",
      }));
    } catch (err) {
      this._log.warn("Semantic search failed: " + err.message);
      return [];
    }
  }

  /**
   * [T2-AR 2026-11-15] Multi-query search — ONE embedBatch IPC for all texts,
   * then the shared search() body per query with its precomputed vector.
   * WHY: the AE probe fan-out ran 3 independent semantic.search() calls whose
   * 3 embed() IPCs queued SERIALLY on the ONNX child's _ipcQueue — the live
   * [MEM:SLOW] semantic_at traffic is bimodal with a sample-by-sample 3.00x
   * ratio (591/618/647ms vs 1773/1779/1806ms, EMPTY middle), i.e. an integer
   * embed-count difference, not contention (T2-AD measured 1.55x). One batched
   * _infer collapses the serial multiplier; per-query LanceDB scans keep their
   * own vectors so recall is unchanged.
   * CONTRACT: returns null whenever batching is unavailable (cold child,
   * embedder missing, dimension mismatch, circuit open) — callers fall back to
   * per-query search() untouched. Duplicated query texts collapse to one
   * embed slot but still get a per-position result. Never touches the
   * single-embed memo (embedQueries bypasses it by design).
   */
  async searchMany(queries, opts = {}) {
    if (!Array.isArray(queries) || queries.length === 0) return null;
    if (this._circuitOpen) return null;
    const localEmbedder = global.localEmbedder;
    if (!localEmbedder || typeof localEmbedder.embedQueries !== "function") return null;
    const seen = new Set();
    const valid = [];
    for (const q of queries) {
      if (typeof q === "string" && q.trim() && !seen.has(q)) {
        seen.add(q);
        valid.push(q);
      }
    }
    if (valid.length === 0) return null;
    let vectors;
    try {
      vectors = await localEmbedder.embedQueries(valid);
    } catch {
      return null;
    }
    if (
      !Array.isArray(vectors) ||
      vectors.length !== valid.length ||
      !vectors.every((v) => Array.isArray(v) && v.length === EMBEDDING_DIM)
    ) {
      return null;
    }
    // LanceDB scans are independent once vectors exist — run concurrently.
    const results = await Promise.all(valid.map((q, i) => this.search(q, { ...opts, vector: vectors[i] })));
    const byText = new Map(valid.map((q, i) => [q, results[i]]));
    return queries.map((q) => (typeof q === "string" && byText.has(q) ? byText.get(q) : null));
  }

  /**
   * Rebuild the entire LanceDB index from JSONL corpus files.
   */
  async rebuild(corpusDir, progressCb) {
    // _writeReady(), NOT isReady() — idle embedder must not block a rebuild.
    // Third instance of this bug class (store.js write path, rebuild() here,
    // and the deferred call below). Charles Hill found 2 of 3; see PR #1085.
    if (!this._writeReady()) {
      this._log.warn("Cannot rebuild — semantic index not open");
      return;
    }

    const lancedb = require("@lancedb/lancedb");

    let files = [];
    try {
      files = fs.readdirSync(corpusDir).filter((f) => f.endsWith(".jsonl"));
    } catch (_) {
      this._log.warn("Cannot read corpus dir: " + corpusDir);
      return;
    }

    // Clear existing table data
    try {
      await this._table.delete("sessionId != '__NEVER_MATCH__'");
    } catch (_) {
      // [Bible §5 2026-11-09] a failed clear + successful add = stale rows
      // surviving a rebuild -> duplicates in recall. Must answer.
      this._log.warn("Rebuild pre-clear failed — index may contain stale rows: " + ((_ && _.message) || _));
    }

    const total = _countCorpusTurns(this, files, corpusDir);

    this._log.info("Rebuilding index — " + total + " turns from " + files.length + " files");

    let completed = 0;
    const records = [];

    for (const file of files) {
      const sessionId = file.replace(".jsonl", "");

      const lines = _readSessionLines(this, corpusDir, file);
      if (lines === null) continue;

      for (let i = 0; i < lines.length; i++) {
        // Three outcomes preserved from the pre-split inline block: skipped = the
        // original `continue` (not counted, no rate-limit delay); failed = the
        // original catch path (counted, nothing queued); record = success.
        const outcome = await _embedTurnRecord(this, lines[i], i, sessionId);
        if (outcome.skipped) continue;
        if (outcome.record) records.push(outcome.record);

        completed++;

        if (progressCb && completed % 10 === 0) {
          progressCb(completed, total);
        }

        // Rate limit during rebuild too
        await new Promise((r) => setTimeout(r, EMBED_DELAY_MS));
      }

      await _flushRecordsBatch(this, lancedb, file, records);
    }

    this._log.info("Index rebuild complete — " + completed + " turns processed");

    if (progressCb) {
      progressCb(completed, total);
    }
  }
}

function attachSemanticCore(proto) {
  attachInitCore(proto);
  for (const name of ["_doInit", "searchLessons", "search", "searchMany", "rebuild"]) {
    proto[name] = SemanticCoreMethods.prototype[name];
  }
}

module.exports = { attachSemanticCore };
