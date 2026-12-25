// [deep-audit w60] settle window for the off-turn search-cache rebuild: a burst of ingest saves costs ONE
// rebuild, and a chat turn rarely begins inside it. A query arriving earlier still builds synchronously.
const KB_CACHE_REBUILD_DELAY_MS = 400;
// [w1223 2026-12-19] Body excerpt length stored in the index record so the FTS
// haystack (haystackOf) can match document CONTENT, not just what_about.
const MAX_KB_EXCERPT_CHARS = 600;

const _tok = require("../sdk/multilingual-tokenizer.js");
const {
  rankRecords,
  buildIdfFromDocs,
  queryTerms,
  stemTerm,
  parseFactDate,
  DEFAULTS: RANKER_DEFAULTS,
} = require("../../memory-dci-pure/relevance-ranker.js");
/**
 * YOY KnowledgeBase — FileAgent Layer 2
 * ─────────────────────────────────────────────────────────────────────────────
 * Stores and queries the indexed knowledge extracted from user files.
 *
 * Wave 1: JSON index + keyword/metadata search (fast, zero new dependencies)
 * Wave 2: LanceDB vector chunks + semantic search (planned upgrade path)
 *
 * Index location: {dataDir}/knowledge/index.json
 * File records:   {dataDir}/knowledge/files/{fileId}.json
 */

// `fs` below is ./kb-fs, not node's fs: one audited boundary that re-exports the
// same primitive names, so every fs call site in this file stays BYTE-IDENTICAL
// while the security/detect-non-literal-fs-filename audit trail lives in one
// screen instead of 17 indistinguishable warnings here. Behaviour and error
// propagation are unchanged (same shape as files-memory-fs, PR #3115).
const fs = require("./kb-fs");
const path = require("path");
const { getPath } = require("./../../runtime/paths"); // canonical path map
const crypto = require("crypto");
// chunkText import removed — chunking handled by DCI semantic.js
// Local BGE-M3 embedder only (Boss directive Aug 2026) — cloud embedding removed
// const embeddingService = require("./../../memory/local-embedder"); // available if needed
const logger = require("../logger.js");
// Bounded visibility for best-effort failure sites (single owner pattern,
// src/tools/warn-once-owner.js): each mechanism logs at most once per
// process — never silent, never spammy. Log lines only, no behaviour change.
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner.js");
const _warnOnce = makeWarnOnce("KnowledgeBase");
// Single owner for tmp+rename (src/runtime/util/atomic-write.js). The awaitable
// twin is used, never the *Sync one: B2 (2026-08-22) made these saves async on
// purpose so a large batch ingest never blocks the main process.
const { writeFileAtomic } = require("../util/atomic-write.js");

// [debt 2026-11-15 beat, T2-AY] single owner for the record haystack — was
// duplicated verbatim in _ensureSearchCache() and _ftsSearch(); one edit
// point now, same output string (call sites unchanged, same bare name).
function haystackOf(rec) {
  return [
    rec.filename,
    rec.what_about,
    ...(rec.tags || []),
    ...(rec.people_names || []),
    ...(rec.company_names || []),
    ...(rec.locations || []),
    rec.file_date,
    rec.rawText,
    // [w1223 2026-12-19] index records carry only the lightweight fields, so
    // rec.rawText above was ALWAYS undefined (0/138,744 on Brian) → the KB
    // only searched filename/what_about/tags. excerpt = first N chars of the
    // body written into the index record by save().
    rec.excerpt,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

// ── [debt 2026-11-18 beat, complexity 62→≤30] _ftsSearch pipeline helpers ──
// Extracted verbatim from the method: same math, same iteration order, same
// formulas. _ftsSearch is now an orchestrator threading ONE `now` snapshot
// through pre-rank and rankRecords exactly as the monolith did.

// Probe pass — one pass per query term: term + stemTerm union into ONE id
// set; that union is exactly stemIncludes' truth on each record (T2-Z).
function kbProbeTermSets(cache, terms) {
  const M = cache.idfModel;
  const termSets = []; // {term, rawIdf, isUbiq, rare, ids:Set} in terms order
  for (const term of terms) {
    const ids = new Set();
    const st = stemTerm(term);
    const probes = [term];
    if (st != null) probes.push(st);
    for (const probe of probes) {
      if (!probe) continue;
      let from = 0;
      for (;;) {
        const at = cache.concat.indexOf(probe, from);
        if (at < 0) break;
        // binary-search offsets: greatest i with offsets[i] <= at
        let lo = 0,
          hi = cache.offsets.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (cache.offsets[mid] <= at) lo = mid;
          else hi = mid - 1;
        }
        ids.add(cache.ids[lo]);
        from = at + probe.length;
      }
    }
    if (ids.size) termSets.push({ term, rawIdf: M.idf.get(term), isUbiq: M.ubiquitous.has(term), ids, rare: false });
  }
  return termSets;
}

// Rare flags — verbatim rankRecords formula (median of the query terms'
// present idf values), recomputed per call, never shared on the cache
// object (see PARITY (b) at the method).
function kbApplyRareFlags(termSets, terms, M) {
  const vals = terms
    .map((t) => M.idf.get(t))
    .filter((v) => v != null)
    .sort((a, b) => a - b);
  const rareThreshold = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  // [w1223 2026-12-19] rawIdf == null means the term is not in the per-doc
  // top-200 IDF vocabulary — i.e. it is RARE, not untrusted. Treat it as a
  // rare hit so a single unique-word query ("firesafety") passes the
  // coverage gate instead of returning 0 results (recall bug, measured).
  for (const ts of termSets) ts.rare = !ts.isUbiq && (ts.rawIdf == null || ts.rawIdf >= rareThreshold);
}

// Pre-rank replay — verbatim transcription of rankRecords' per-record math
// (weights, accumulation order, recency, coverage gate) computed from the
// probe's per-term id sets instead of per-record substring scans +
// tokenisation. Same formulas + same `now` snapshot + ids-order iteration
// => bit-identical survivors and pool; rankRecords re-derives the identical
// pool from the same inputs and owns MMR selection (T2-Z).
function kbPreRankScores(cache, terms, termSets, index, now) {
  const M = cache.idfModel;
  let maxScore = 0;
  for (const t of terms) {
    const v = M.idf.get(t);
    maxScore += v == null ? Math.log(1 + M.N / 1) : v;
  }
  maxScore = maxScore || 1;

  const damp = RANKER_DEFAULTS.ubiquityDamp;
  const halfLifeDays = RANKER_DEFAULTS.halfLifeDays;
  const recencyFloor = RANKER_DEFAULTS.recencyFloor;
  const w2 = RANKER_DEFAULTS.recencyWeight;

  const scoredFinals = []; // cache.ids order — ties in `final` break identically
  for (const id of cache.ids) {
    let score = 0,
      hits = 0,
      rare = 0;
    for (const ts of termSets) {
      if (!ts.ids.has(id)) continue;
      let w = ts.rawIdf == null ? Math.log(1 + M.N / 1) : ts.rawIdf;
      if (ts.isUbiq) w *= damp;
      score += w;
      hits += 1;
      if (ts.rare) rare += 1;
    }
    if (hits === 0) continue;
    // Coverage gate (requireRare: false): >=1 rare hit OR >=2 hits.
    if (rare < 1 && hits < 2) continue;
    const relevance = score / maxScore;
    const rec = index[id];
    const tsDate = parseFactDate(rec.file_date || rec.ingestedAt || rec.mtime);
    let recency = 1;
    if (tsDate != null) {
      const ageDays = Math.max(0, (now - tsDate) / 86400000);
      recency = Math.max(recencyFloor, Math.pow(0.5, ageDays / halfLifeDays));
    }
    scoredFinals.push({ id, norm: relevance, final: relevance * (1 - w2 + w2 * recency) });
  }
  return scoredFinals;
}

// Absolute floor + relative auto-cut — verbatim (floor on norm, ratio on
// final vs pool top); surviving ids map back to their records.
function kbPoolRecords(scoredFinals, index) {
  let pool = scoredFinals.length ? scoredFinals.filter((c) => c.norm >= RANKER_DEFAULTS.minAbsolute) : scoredFinals;
  if (pool.length === 0) pool = scoredFinals;
  const cutTop = pool.reduce((m, c) => Math.max(m, c.final), -Infinity);
  const cut = cutTop * RANKER_DEFAULTS.minScoreRatio;
  const poolRecords = [];
  for (const c of pool) if (c.final >= cut) poolRecords.push(index[c.id]);
  return poolRecords;
}

// [T2-Z] getText slices the cached concat haystack (same parts/join as
// haystackOf) — byte-identical doc text without re-joining 9 fields.
function kbCachedTextGetter(cache) {
  return (rec) => {
    const pos = cache.posById.get(rec.fileId);
    if (pos == null) return haystackOf(rec);
    const start = cache.offsets[pos];
    const end = cache.offsets[pos + 1] - 1; // drop "\n" separator
    return cache.concat.slice(start, end);
  };
}

// Exact-phrase/year boosts (reorder within the relevant set only) + final
// row shaping — one tail phase, boost order preserved.
function kbBoostAndShape(ranked, q, yearHint) {
  return ranked
    .map((c) => {
      const hay = haystackOf(c.record);
      let bonus = 0;
      if (q.length > 3 && hay.includes(q)) bonus += 0.25;
      if (yearHint && (String(c.record.file_date || "").startsWith(yearHint) || hay.includes(yearHint))) bonus += 0.15;
      return { rec: c.record, final: c.final + bonus };
    })
    .sort((a, b) => b.final - a.final)
    .map((r, idx) => ({
      fileId: r.rec.fileId,
      path: r.rec.path,
      filename: r.rec.filename,
      type: r.rec.type,
      what_about: r.rec.what_about,
      tags: r.rec.tags || [],
      file_date: r.rec.file_date,
      ftsRank: idx + 1,
    }));
}
class KnowledgeBase {
  constructor() {
    this._dataDir = null;
    this._indexPath = null;
    this._filesDir = null;
    this._index = {}; // fileId → record (in-memory cache)
    this._ready = false;
    // Vector search is handled by DCI semantic.js (LanceDB 1024D). KB uses keyword/metadata search only.

    // ── Bulletproof ingestion guards ──────────────────────────────────────────
    this._saveTimer = null; // debounce timer for index saves
    this._saveDirty = false; // true when index has unsaved changes
    this._saveCount = 0; // files saved since last flush
    this._SAVE_EVERY_N = 10; // force save every N files
    this._SAVE_DEBOUNCE_MS = 5000; // max wait before flushing dirty index
    this._MAX_RAW_TEXT_KB = 128; // cap rawText per record — 128KB for legal docs
    this._pendingWrite = null; // serialized async index-write promise (B2: awaitable)

    // ── [T2-N 2026-11-15] Search cache — see _ensureSearchCache() ─────────────
    // _ftsSearch used to rebuild haystacks for all 22k records AND rebuild the
    // full-corpus IDF model on EVERY query (~343ms of the ~530ms median per
    // call, profiled evals/t2n-kb-stage-bench.js on the frozen 150q sample).
    // Both are pure functions of this._index alone, so they are memoised here
    // and invalidated by every mutation (save/remove/removeMany/reconcile/load).
    this._searchCache = null; // { idfModel, concat, offsets, ids }

    // ── [w1223-KB-SEMANTIC] semantic lane (vector) — lazy, fail-open ──────
    this._semanticIndex = null;
  }

  // _saveVector and _vectorSearch removed — DCI semantic.js handles all vector operations.

  // flushVectorQueue removed — DCI semantic.js handles all vector operations directly.
  // Safe no-op retained for backward compatibility (callers/tests expect it to resolve).
  async flushVectorQueue() {
    return undefined;
  }

  // ── Initialization ────────────────────────────────────────────────────────

  /**
   * Initialize KnowledgeBase with a data directory.
   * Creates required folders and loads the existing index.
   * @param {string} dataDir — instance data directory root
   */
  init(dataDir) {
    this._dataDir = dataDir;
    this._indexPath = path.join(getPath("knowledge", dataDir), "index.json");
    this._filesDir = path.join(getPath("knowledge", dataDir), "files");

    // Ensure directories exist
    fs.mkdirSync(path.dirname(this._indexPath), { recursive: true });
    fs.mkdirSync(this._filesDir, { recursive: true });

    // Load existing index
    this._loadIndex();
    this._ready = true;

    // [w1223-KB-SEMANTIC] bring up the semantic lane (fail-open — never blocks init)
    this._initSemanticLane();
  }

  // ── [T2-N 2026-11-15] Search cache: single owner for haystack/IDF state ──
  // _ftsSearch is a pure function of this._index. Memoise the derived state
  // here (lazy, on first query) and drop it on every index mutation so the
  // cache can NEVER go stale relative to _index.
  _invalidateSearchCache() {
    this._searchCache = null;
    // [deep-audit w60] Rebuild OFF the turn instead of on the next query. Ingest writes thousands of records;
    // without this, the first search after any save paid a full-corpus rebuild (22k records) — [MEM:SLOW] kb= was
    // 1300-2300ms against a 217ms baseline. Debounced so a burst of saves costs ONE rebuild; a query that arrives
    // before it lands still builds synchronously and correctly.
    this._scheduleCacheRebuild();
  }

  _scheduleCacheRebuild() {
    if (this._cacheRebuildTimer) return; // one pending rebuild per burst
    const _t = setTimeout(() => {
      this._cacheRebuildTimer = null;
      try {
        const ids = Object.keys(this._index || {});
        if (ids.length === 0) return; // nothing to index; a later save will schedule again
        this._ensureSearchCache();
      } catch (prewarmErr) {
        // best-effort: a failed prewarm must never break the save path. The next query rebuilds synchronously.
        // Named variable on purpose: w1110-a64 pins the FIRST catch in this file to the _loadIndex fallback.
        logger.debug("[KnowledgeBase] cache prewarm failed: " + ((prewarmErr && prewarmErr.message) || prewarmErr));
      }
    }, KB_CACHE_REBUILD_DELAY_MS);
    if (_t && typeof _t.unref === "function") _t.unref(); // never hold the process open for a prewarm
    this._cacheRebuildTimer = _t;
  }

  _ensureSearchCache() {
    if (this._searchCache) return this._searchCache;
    const ids = Object.keys(this._index);
    // One big string, records separated by "\n" (never part of a term —
    // queryTerms strips trailing punctuation incl. "-"... and tokenize never
    // emits "\n"), plus a sorted offsets array for record boundaries.
    const parts = [];
    const offsets = new Int32Array(ids.length + 1);
    const posById = new Map(); // id -> position in ids/offsets (getText slicing)
    for (let i = 0; i < ids.length; i++) {
      const hay = haystackOf(this._index[ids[i]]);
      parts.push(hay);
      offsets[i + 1] = offsets[i] + hay.length + 1; // +1 separator
      posById.set(ids[i], i);
    }
    const concat = parts.join("\n");

    // IDF model over the FULL corpus (exactly what buildIdfFromDocs saw per
    // call before — ranking inputs are unchanged, so ordering is unchanged).
    const idfModel = buildIdfFromDocs(concat.split("\n"), {});

    this._searchCache = { idfModel, concat, offsets, ids, posById };
    return this._searchCache;
  }

  // ── Full-text search (metadata) ───────────────────────────────────────────
  // Searches filename, what_about, tags, people_names, company_names, locations,
  // and file_date from the in-memory JSON index.
  // Zero new dependencies — the index is already loaded at startup.
  _ftsSearch(query, limit = 20) {
    const q = query.toLowerCase();
    const yearMatch = q.match(/\b(19|20)\d{2}\b/);
    const yearHint = yearMatch ? yearMatch[0] : null;

    if (!Object.keys(this._index).length) return [];

    // Ranked retrieval: IDF -> coverage gate -> recency -> floor + MMR.
    // Rationale + verbatim formulas live on the kb* helpers above (single
    // owner since the 2026-11-18 debt beat); parity pinned by
    // evals/t2n-kb-stage-bench.js --check-keys (0 drift).
    const cache = this._ensureSearchCache();
    const terms = queryTerms(query);
    const termSets = kbProbeTermSets(cache, terms);
    kbApplyRareFlags(termSets, terms, cache.idfModel);
    // ONE `now` snapshot for pre-rank replay AND rankRecords — both phases
    // must see the same instant for the replay to stay identical.
    const now = Date.now();
    const scoredFinals = kbPreRankScores(cache, terms, termSets, this._index, now);
    const poolRecords = kbPoolRecords(scoredFinals, this._index);

    const ranked = rankRecords(poolRecords, query, {
      limit,
      getText: kbCachedTextGetter(cache),
      getDate: (rec) => rec.file_date || rec.ingestedAt || rec.mtime,
      idfModel: {
        idf: cache.idfModel.idf,
        ubiquitous: cache.idfModel.ubiquitous,
        N: cache.idfModel.N,
      },
      now,
    });

    return kbBoostAndShape(ranked, q, yearHint);
  }

  // ── Reciprocal Rank Fusion ─────────────────────────────────────────────────
  // Standard RRF formula: score = Σ 1 / (k + rank)  where k = 60
  // Documents appearing in both lists get boosted. Single-list documents
  // still rank — neither source is ignored.
  // _rrfFuse removed — DCI semantic.js handles hybrid search fusion.

  // ── Index I/O ──────────────────────────────────────────────────────────────

  _loadIndex() {
    try {
      if (fs.existsSync(this._indexPath)) {
        this._index = JSON.parse(fs.readFileSync(this._indexPath, "utf8"));
      }
    } catch (e) {
      // expected: best-effort index load — corrupt/unreadable index degrades to
      // an empty index (non-fatal, safe to ignore; next _saveIndex() rewrites clean)
      this._index = {};
      // [2026-11-11 Boss decision] warn restored (was downgraded to debug by
      // #1698/#1710 re-pin): this catch fires ONLY when index.json EXISTS but
      // is corrupt/unreadable — a real anomaly, never normal startup noise.
      // Silent debug would hide a full-KB-vanish event behind default levels.
      logger.warn(
        `[KnowledgeBase] 📦 index unreadable — starting empty, will rebuild on next save (${e && e.message})`,
      );
    }
    // [T2-N] fresh index state → drop any cached haystack/IDF derivation
    if (this._cacheRebuildTimer) {
      clearTimeout(this._cacheRebuildTimer);
      this._cacheRebuildTimer = null;
    }
    this._invalidateSearchCache();
  }

  /**
   * Debounced index save — writes at most once every _SAVE_DEBOUNCE_MS,
   * or immediately every _SAVE_EVERY_N files. Prevents disk thrash
   * during large batch ingestion (500 files = 500 saves → now ~50).
   *
   * Returns the flush promise when a force-flush is triggered (so callers
   * like save() can await durability); undefined on the debounce path.
   */
  _saveIndex() {
    if (!this._indexPath) return;
    this._saveDirty = true;
    this._saveCount++;

    // Force flush every N files
    if (this._saveCount >= this._SAVE_EVERY_N) {
      return this._flushIndex();
    }

    // Debounce — schedule flush if not already pending
    if (!this._saveTimer) {
      this._saveTimer = setTimeout(() => this._flushIndex(), this._SAVE_DEBOUNCE_MS);
    }
  }

  // ── [w1223-KB-SEMANTIC] Semantic lane (hybrid search) ──────────────────────
  // KB query() was keyword-only (searchMode "fts"). This brings up the vector
  // lane without touching FTS ranking: FTS hits stay first, semantic-only hits
  // append. Fail-open: no embedder / no vectors ⇒ exactly the old behaviour.
  _initSemanticLane() {
    try {
      const { KBSemanticIndex } = require("./knowledge-base-semantic.js");
      const vectorsPath = path.join(path.dirname(this._indexPath || "."), "vectors.json");
      this._semanticIndex = new KBSemanticIndex({ vectorsPath });
      this._semanticIndex.init();
      // [w1222-KB-BACKFILL-LOOP] Records indexed before this lane existed are
      // caught up by a continuous, resumable background sweep. A single
      // 100-record pass per boot could never cover a 45k-record KB (4.9%).
      this._semanticBackfillCursor = 0;
      this._startSemanticBackfillLoop();
    } catch (e) {
      this._semanticIndex = null;
      logger.debug("[KnowledgeBase] semantic lane unavailable: " + ((e && e.message) || e));
    }
  }

  /** Queue existing records for embedding (bounded). Returns how many were queued. */
  semanticBackfill(limit = 100) {
    try {
      if (!this._semanticIndex) return 0;
      const ids = Object.keys(this._index || {});
      if (!ids.length) return 0;

      // [w1222-KB-BACKFILL-LOOP] Resume from the last cursor instead of
      // re-scanning a 45k-record index from the top on every round, and skip
      // records that already hold a vector WITHOUT reading their JSON off disk.
      let cursor = this._semanticBackfillCursor | 0;
      if (cursor >= ids.length) cursor = 0;

      let queued = 0;
      let i = cursor;
      for (; i < ids.length && queued < limit; i++) {
        const id = ids[i];
        if (typeof this._semanticIndex.has === "function" && this._semanticIndex.has(id)) continue;
        const base = this._index[id];
        if (!base) continue;
        let rec = base;
        try {
          // the index projection has no body text — read the record JSON for rawText
          const rp = path.join(this._filesDir, `${id}.json`);
          if (fs.existsSync(rp)) rec = { ...base, ...JSON.parse(fs.readFileSync(rp, "utf8")) };
        } catch (e) {
          /* unreadable record JSON — embed the index projection (filename/about) */
          logger.debug("[KnowledgeBase] backfill record JSON unreadable: " + ((e && e.message) || e));
        }
        if (!rec.fileId) rec = { ...rec, fileId: id };
        queued += this._semanticIndex.backfill([rec], 1);
      }
      this._semanticBackfillCursor = i >= ids.length ? 0 : i;
      return queued;
    } catch (e) {
      /* backfill is best-effort */
      logger.debug("[KnowledgeBase] semanticBackfill failed: " + ((e && e.message) || e));
      return 0;
    }
  }

  /**
   * [w1222-KB-BACKFILL-LOOP] Continuous background backfill.
   * Queues STEP records per round, waits for the embedder to drain the queue,
   * then continues — until nothing is missing. Stays off the boot path (first
   * tick after 20 s) and every timer is unref'd so it never holds the process
   * open. A missing embedder simply ends the sweep (fail-open, next boot retries).
   */
  _startSemanticBackfillLoop() {
    if (!this._semanticIndex || this._semanticBackfillTimer) return;
    const STEP = 50; // records queued per round
    const GAP_MS = 5000; // pause between rounds — background, never a burst
    const tick = () => {
      this._semanticBackfillTimer = null;
      let pending = 0;
      try {
        const st = this._semanticIndex.stats ? this._semanticIndex.stats() : null;
        pending = st && typeof st.queued === "number" ? st.queued : 0;
      } catch (e) {
        logger.debug("[KnowledgeBase] backfill stats unavailable: " + ((e && e.message) || e));
      }
      if (pending > 0) {
        this._queueBackfillTick(tick, GAP_MS); // let the embedder drain first
        return;
      }
      let queued = 0;
      try {
        queued = this.semanticBackfill(STEP);
      } catch (e) {
        queued = 0;
        logger.debug("[KnowledgeBase] backfill round failed: " + ((e && e.message) || e));
      }
      if (queued > 0) {
        this._queueBackfillTick(tick, GAP_MS);
        return;
      }
      this._semanticBackfillDone = true; // nothing left missing
    };
    this._semanticBackfillTick = tick;
    this._semanticBackfillDone = false;
    this._queueBackfillTick(tick, 20000); // stay off the boot path
  }

  _queueBackfillTick(tick, ms) {
    try {
      const t = setTimeout(tick, ms);
      if (t && typeof t.unref === "function") t.unref();
      this._semanticBackfillTimer = t;
    } catch (e) {
      this._semanticBackfillTimer = null;
      logger.debug("[KnowledgeBase] backfill tick not scheduled: " + ((e && e.message) || e));
    }
  }

  /** Progress readout for the KB semantic backfill (UI / diagnostics). */
  semanticBackfillStatus() {
    try {
      const total = Object.keys(this._index || {}).length;
      const vectors = this._semanticIndex ? this._semanticIndex.size() : 0;
      return {
        total,
        vectors,
        missing: Math.max(0, total - vectors),
        running: !!this._semanticBackfillTimer,
        done: !!this._semanticBackfillDone,
      };
    } catch (e) {
      logger.debug("[KnowledgeBase] backfill status unavailable: " + ((e && e.message) || e));
      return { total: 0, vectors: 0, missing: 0, running: false, done: false };
    }
  }

  /**
   * Merge the semantic lane into an FTS result list.
   * FTS hits keep their order; semantic-only hits are appended (score-ranked).
   */
  async _withSemanticLane(query, ftsRecords, limit) {
    const fts = Array.isArray(ftsRecords) ? ftsRecords : [];
    const sem = this._semanticIndex;
    if (!sem || typeof sem.search !== "function") {
      return { results: fts, query, total: fts.length, searchMode: "fts" };
    }
    let hits = [];
    try {
      hits = await sem.search(query, limit);
    } catch (e) {
      /* semantic lane failed — FTS results still stand */
      logger.debug("[KnowledgeBase] semantic lane search failed: " + ((e && e.message) || e));
      hits = [];
    }
    if (!hits.length) {
      return { results: fts, query, total: fts.length, searchMode: "fts" };
    }
    const seen = new Set(fts.map((r) => r && r.fileId));
    const extra = [];
    for (const hit of hits) {
      if (!hit || !hit.fileId || seen.has(hit.fileId)) continue;
      const base = this._index[hit.fileId];
      if (!base) continue;
      let rec = null;
      try {
        const rp = path.join(this._filesDir, `${hit.fileId}.json`);
        if (fs.existsSync(rp)) rec = JSON.parse(fs.readFileSync(rp, "utf8"));
      } catch (e) {
        /* record JSON unreadable — fall back to the index projection below */
        logger.debug("[KnowledgeBase] semantic hit record JSON unreadable: " + ((e && e.message) || e));
      }
      const merged = { ...(rec || {}), ...base, score: hit.score, searchMode: "semantic" };
      if (this._sourceMissing(merged)) continue;
      extra.push(merged);
      seen.add(hit.fileId);
      if (fts.length + extra.length >= limit) break;
    }
    if (!extra.length) {
      return { results: fts, query, total: fts.length, searchMode: "fts" };
    }
    const results = [...fts, ...extra].slice(0, limit);
    return { results, query, total: results.length, searchMode: fts.length ? "hybrid" : "semantic" };
  }

  /**
   * Immediate index write — call on shutdown or scan completion.
   * B2 FIX (2026-08-22): now async (fs.promises) — never blocks the main
   * process during large batch ingestion. Atomic (tmp + rename).
   * Returns a promise so callers may await completion.
   */
  async _flushIndex() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (this._saveDirty) {
      this._saveDirty = false;
      this._saveCount = 0;
      // [P3-206 2026-11-02] Pretty-printing a huge index is a heap bomb: `null, 2`
      // roughly doubles the peak string for tens of thousands of entries, and on
      // mini1 that was the last allocation before "JavaScript heap out of memory".
      // Compact JSON above 2k entries keeps the file smaller AND halves the peak.
      const _n = Object.keys(this._index || {}).length;
      const data = _n > 2000 ? JSON.stringify(this._index) : JSON.stringify(this._index, null, 2);
      // Serialize writes — never two concurrent renames on the same path.
      const prev = this._pendingWrite || Promise.resolve();
      this._pendingWrite = prev.then(async () => {
        try {
          // Single owner. The temp this replaces was `this._indexPath + ".tmp"`
          // — unique per PROCESS at best, so two KnowledgeBase instances on one
          // index path shared one temp and the rename loser died ENOENT. The
          // owner's temp carries pid+ts+random, honours opts.mode, and unlinks
          // itself on failure.
          // The _pendingWrite chain above is KEPT: it orders writes so the last
          // data wins, which temp uniqueness alone does not guarantee.
          await writeFileAtomic(this._indexPath, data, "utf8");
        } catch (e) {
          console.error("[KnowledgeBase] Index save error:", e.message);
        }
      });
    }
    // Always await any in-flight write so callers (and tests) block until the
    // index is actually on disk — even if a fire-and-forget flush already started.
    return this._pendingWrite;
  }

  // ── File ID ────────────────────────────────────────────────────────────────
  /**
   * Stable file ID based on path. Changes if file is moved (intentional).
   */
  _isCloudPath(p) {
    if (!p) return false;
    const n = p.replace(/\\/g, "/");
    return (
      n.includes("/Library/CloudStorage/") ||
      n.includes("/Volumes/") ||
      n.includes("GoogleDrive-") ||
      n.includes("OneDrive") ||
      n.includes("iCloud Drive") ||
      n.includes("Dropbox") ||
      n.includes("Box Sync") ||
      n.includes("MEGAsync")
    );
  }

  _fileId(filePath) {
    return crypto.createHash("sha256").update(filePath).digest("hex").slice(0, 16);
  }

  /**
   * Content hash for change detection — skip re-processing unchanged files.
   * [debt 2026-11-15 beat, T2-AY] md5 → sha256 (byte-pin family). Downstream is
   * pure equality, so legacy md5 records self-heal: one equality miss → one
   * reprocess of a small local file; statSig fast path unaffected.
   */
  _contentHash(filePath) {
    try {
      const buf = fs.readFileSync(filePath);
      return crypto.createHash("sha256").update(buf).digest("hex"); // [debt T2-AY 2026-11-15] md5 → sha256
    } catch (e) {
      _warnOnce("content-hash", "content hash unreadable, treating as changed: " + emsg(e));
      return null;
    }
  }

  /**
   * Single owner for the stat-with-fallback probe (was duplicated verbatim as
   * an IIFE in needsProcessing + prepareRecord): returns the stat or null.
   * expected: best-effort stat — unreadable/unplugged file degrades to the
   * hash-based fallback path (non-fatal, safe to ignore)
   */
  _statSafe(filePath) {
    try {
      return fs.statSync(filePath);
    } catch (e) {
      _warnOnce("stat", "stat unreadable, degrading to hash fallback: " + emsg(e));
      return null;
    }
  }

  // ── Save record ────────────────────────────────────────────────────────────

  /**
   * Save an extracted file record into the knowledge base.
   * @param {object} record — metadata + summary from a worker
   */
  async save(record, opts = {}) {
    if (!this._ready || !record?.fileId) return;

    // ── Memory guard: cap rawText to prevent OOM on large files ─────────────
    if (record.rawText && record.rawText.length > this._MAX_RAW_TEXT_KB * 1024) {
      logger.debug(
        `[KnowledgeBase] ✂️  Truncating rawText for ${record.filename} (${Math.round(record.rawText.length / 1024)}KB → ${this._MAX_RAW_TEXT_KB}KB)`,
      );
      record.rawText = record.rawText.slice(0, this._MAX_RAW_TEXT_KB * 1024);
    }

    // Update in-memory index (lightweight fields only)
    this._index[record.fileId] = {
      fileId: record.fileId,
      path: record.path,
      filename: record.filename,
      type: record.type,
      contentHash: record.contentHash,
      ingestedAt: record.ingestedAt,
      file_date: record.file_date,
      what_about: record.what_about,
      tags: record.tags || [],
      people_names: record.people_names || [],
      company_names: record.company_names || [],
      locations: record.locations || [],
      size_kb: record.size_kb,
      status: "indexed",
      sourcePath: record.sourcePath || null,
      // [w1223 2026-12-19] body excerpt so the FTS haystack can match document
      // CONTENT, not just the LLM what_about summary (measured: unique body
      // token missed with 0 hits). Bounded == MAX_KB_EXCERPT_CHARS.
      excerpt: record.rawText ? String(record.rawText).slice(0, MAX_KB_EXCERPT_CHARS) : "",
    };

    // [T2-N] index mutated → search cache stale (see _ensureSearchCache)
    this._invalidateSearchCache();

    // Save full record (including summary, numbers, keyPoints) to individual file.
    // B2 FIX: async write (awaited) — never blocks the ingestion loop.
    // Single owner: a plain writeFile truncates the target to 0 bytes before
    // writing, so a concurrent reader of this record could see a half-written
    // JSON — the exact r02 flake class the owner exists to remove.
    const recordPath = path.join(this._filesDir, `${record.fileId}.json`);
    try {
      await writeFileAtomic(recordPath, JSON.stringify(record, null, 2), "utf8");
    } catch (e) {
      console.error("[KnowledgeBase] Record save error:", e.message);
    }

    // Await force-flush (every _SAVE_EVERY_N files) so callers observe a durable
    // index immediately after save() resolves — fixes read-after-save race
    // (flaky "save index immediately after every N files" under parallel load).
    const flushPromise = this._saveIndex();
    if (flushPromise) await flushPromise;

    // Vector pipeline removed — DCI semantic.js handles embeddings.
    logger.debug(`[KnowledgeBase] 📄 Indexed: ${record.filename}${opts.deferVectors ? " (vector deferred)" : ""}`);
    // [w1223-KB-SEMANTIC] queue for the semantic lane (fire-and-forget, never awaited)
    if (this._semanticIndex) this._semanticIndex.queueRecord(record);
  }

  // ── Change detection ───────────────────────────────────────────────────────

  /**
   * Returns true if the file needs (re-)processing.
   * Skips files that haven't changed since last ingest.
   * 2026-08-19 FIX: uses stat signature (size+mtime) FIRST so unchanged
   * cloud files are skipped WITHOUT reading the whole file over the network.
   * Content hash only for small local files — never on cloud mounts.
   * @param {string} filePath
   * @param {object} [precomputedStat] — {size, mtimeMs} from the async walk
   *   (avoids a second stat call entirely)
   */
  needsProcessing(filePath, precomputedStat) {
    const fileId = this._fileId(filePath);
    const existing = this._index[fileId];
    if (!existing) return true; // never seen

    const isCloud = this._isCloudPath ? this._isCloudPath(filePath) : false;
    const stat = precomputedStat || this._statSafe(filePath);
    if (stat && stat.size !== undefined) {
      const sig = stat.size + ":" + Math.round(stat.mtimeMs || 0);
      // Fast path — unchanged (signature match) → skip, no file read
      if (existing.statSig === sig) return false;
      // Changed signature but existing has no statSig (legacy record) — and
      // file is small + local → verify with content hash for correctness
      if (!existing.statSig && !isCloud && stat.size < 5 * 1024 * 1024) {
        const hash = this._contentHash(filePath);
        if (hash && existing.contentHash === hash) return false;
      }
      return true; // signature changed → reprocess
    }

    // Fallback (no stat available): old hash-based check
    const hash = this._contentHash(filePath);
    if (!hash) return true; // can't read — try anyway
    if (existing.contentHash !== hash) return true; // changed since last run
    if (!existing.contentHash) return true; // missing hash — re-process
    return false;
  }

  /**
   * Get a partial record to attach IDs before passing to worker.
   * 2026-08-19 FIX: accepts precomputedStat from the async walk (no second
   * stat call) and stores statSig for cheap change detection. Content hash
   * only for small local files — cloud files skip hashing (avoids full
   * network download of every file during scan).
   * @param {string} filePath
   * @param {object} [precomputedStat] — {size, mtimeMs, mtime} from the walk
   */
  prepareRecord(filePath, precomputedStat) {
    const stat = precomputedStat || this._statSafe(filePath);
    const isCloud = this._isCloudPath ? this._isCloudPath(filePath) : false;
    const mtimeMs = stat ? (stat.mtimeMs !== undefined ? stat.mtimeMs : stat.mtime ? stat.mtime.getTime() : 0) : 0;
    return {
      fileId: this._fileId(filePath),
      path: filePath,
      filename: path.basename(filePath),
      type: path.extname(filePath).toLowerCase().replace(".", "") || "txt",
      size_kb: stat ? Math.round(stat.size / 1024) : 0,
      file_date: stat ? new Date(mtimeMs).toLocaleDateString("en-CA") : null, // [RUNTIM-07] local date (was UTC — wrong day before ~11am Sydney)
      ingestedAt: new Date().toLocaleDateString("en-CA"), // [RUNTIM-07] local date (was UTC)
      statSig: stat && stat.size !== undefined ? stat.size + ":" + Math.round(mtimeMs) : null,
      contentHash: stat && !isCloud && stat.size < 5 * 1024 * 1024 ? this._contentHash(filePath) : null,
    };
  }

  // ── Query ──────────────────────────────────────────────────────────────────

  /**
   * Search the knowledge base.
   * If vectors ready: semantic similarity search (LanceDB).
   * Fallback: metadata + keyword search.
   *
   * @param {string} query — natural language or keyword
   * @param {object} [opts] — { limit, type, tags }
   * @returns {Promise<{ results: record[], query, total }>}
   */
  async query(query, opts = {}) {
    if (!this._ready) return { results: [], query, total: 0 };

    const { limit = 10, type, tags } = opts;

    // ── Wildcard: return all indexed items ────────────────────────────────
    if (query === "*" || query === "") {
      const all = this.list({ limit, type, tags });
      return { results: all, query, total: all.length, searchMode: "list" };
    }

    // ── Keyword/metadata search (FTS) ─────────────────────────────────────
    const ftsResults = this._ftsSearch(query, limit * 2);

    const filtered = ftsResults
      .filter((r) => !type || r.type === type)
      .filter((r) => !tags?.length || tags.some((t) => r.tags?.includes(t)));

    const enriched = filtered.slice(0, limit).map((r) => {
      try {
        const rp = path.join(this._filesDir, `${r.fileId}.json`);
        if (fs.existsSync(rp))
          return {
            ...JSON.parse(fs.readFileSync(rp, "utf8")),
            score: r.score || r.ftsRank,
            searchMode: "fts",
          };
      } catch (e) {
        // expected: best-effort per-record enrichment — unreadable record JSON
        // falls through to the index-only projection below (non-fatal, safe to ignore)
        _warnOnce("enrich", `record JSON unreadable, serving index projection (${r.fileId}): ` + emsg(e));
      }
      return { ...r, ...(this._index[r.fileId] || {}) };
    });

    // [R13-F001] Never cite a source that cannot be opened. Drop LOCAL records
    // whose file no longer exists (cloud skipped). These are also pruned from
    // the index at scan completion by reconcileDeletions().
    const _openable = enriched.filter((r) => !this._sourceMissing(r));
    if (_openable.length < enriched.length) {
      logger.debug(
        `[KnowledgeBase] pruned ${enriched.length - _openable.length} record(s) with missing local source (citation safety)`,
      );
    }

    if (_openable.length > 0) {
      logger.debug(`[KnowledgeBase] fts: ${ftsResults.length} hits → ${_openable.length} results`);
    }

    // [w1223-KB-SEMANTIC] hybrid: FTS hits first, then semantic-only hits
    return await this._withSemanticLane(query, _openable, limit);
  }

  // ── List ───────────────────────────────────────────────────────────────────

  /**
   * List all indexed files with optional filters.
   * @param {{ type?, tags?, limit? }} [opts]
   */

  // ── Source Stats ─────────────────────────────────────────────────────────

  /**
   * Returns per-source breakdown: { sources: [{ path, label, fileCount, types, totalSizeKb, lastUpdated, status }] }
   */

  // ── Activity Log ─────────────────────────────────────────────────────────

  _logActivity(entry) {
    const logPath = this._activityLogPath();
    if (!logPath) return;
    try {
      let log = [];
      if (fs.existsSync(logPath)) {
        log = JSON.parse(fs.readFileSync(logPath, "utf8"));
      }
      log.unshift({
        ...entry,
        ts: new Date().toISOString(),
      });
      // Cap at 50 entries
      if (log.length > 50) log = log.slice(0, 50);
      // B2: async write — never blocks the main process
      fs.promises.writeFile(logPath, JSON.stringify(log, null, 2), "utf8").catch((e) => {
        // expected: best-effort activity-log append — log write failure never
        // blocks ingestion (non-fatal, safe to ignore)
        _warnOnce("activity-write", "activity-log write skipped: " + emsg(e));
      });
    } catch (e) {
      // expected: best-effort activity-log append — unreadable/locked log file
      // skips this entry (non-fatal, safe to ignore)
      _warnOnce("activity-read", "activity-log append skipped: " + emsg(e));
    }
  }

  // ── Status ─────────────────────────────────────────────────────────────────

  /**
   * Generate a concise summary of indexed content for LLM context injection.
   * Returns file names, types, and key topics so the LLM knows what's searchable.
   */
  /**
   * Direct lookup by fileId or filename — used by read_document tool.
   * Returns full record with rawText, or null if not found.
   */
  // ── [R13-F001] Citation safety: is the source still openable? ─────────────
  // True only for LOCAL paths that no longer exist. Cloud paths are skipped
  // (can't cheaply verify; a transient unmount must not drop valid records).
  _sourceMissing(rec) {
    const p = rec && rec.path;
    if (!p || typeof p !== "string") return false;
    if (this._isCloudPath(p)) return false;
    try {
      return !fs.existsSync(p);
    } catch (e) {
      // expected: best-effort existence probe — treats a thrown stat as
      // "source present" so a transient error never drops a valid record
      // (non-fatal, safe to ignore)
      _warnOnce("exists", "source existence probe failed, keeping record: " + emsg(e));
      return false;
    }
  }

  /**
   * Single owner for record-file unlink (was duplicated verbatim in remove(),
   * removeMany() and reconcileDeletions()): best-effort delete of
   * {filesDir}/{fileId}.json.
   */
  _unlinkRecordFile(fileId) {
    const rp = path.join(this._filesDir, `${fileId}.json`);
    try {
      if (fs.existsSync(rp)) fs.unlinkSync(rp);
    } catch (e) {
      // expected: best-effort record-file unlink — a locked file is retried
      // on the next reconcile/remove pass (non-fatal, safe to ignore)
      _warnOnce("unlink", `record file unlink deferred (${fileId}): ` + emsg(e));
    }
  }

  /**
   * [R13-F001] Reconcile the index with the filesystem: prune records whose
   * local source file no longer exists (deleted while the app was off, so the
   * watcher never fired). Called at scan completion. Returns the prune count.
   */
  reconcileDeletions() {
    if (!this._ready) return 0;
    let pruned = 0;
    for (const [id, rec] of Object.entries(this._index)) {
      if (this._sourceMissing(rec)) {
        delete this._index[id];
        this._unlinkRecordFile(id);
        pruned++;
      }
    }
    if (pruned > 0) {
      // [T2-N] index mutated → search cache stale
      this._invalidateSearchCache();
      this._saveIndex();
      logger.debug(`[KnowledgeBase] 🧹 Reconcile: pruned ${pruned} record(s) with missing local source`);
    }
    return pruned;
  }

  // ── Remove ─────────────────────────────────────────────────────────────────

  /**
   * [P3-207 2026-11-02] Bulk removal without per-key deletes.
   *
   * Measured on mini1: calling remove() once per path grew the heap ~2 MB per
   * file (RAM governor: 1399 MB → 3292 MB → 3990 MB over 1,200 removals), so a
   * 3,735-file cleanup ALWAYS hit the 4 GB ceiling and aborted the app — 29
   * times, restart after restart. Batching alone could not save it because the
   * garbage was retained per key, not per tick.
   *
   * Rebuilding the index object once is O(n) with a single allocation.
   *
   * @param {string[]} filePaths
   * @returns {number} how many records were dropped
   */
  removeMany(filePaths) {
    const paths = Array.isArray(filePaths) ? filePaths : [];
    if (!paths.length) return 0;
    const dead = new Set();
    for (const p of paths) {
      const id = this._fileId(p);
      if (Object.prototype.hasOwnProperty.call(this._index, id)) dead.add(id);
    }
    if (!dead.size) return 0;
    const kept = {};
    for (const k of Object.keys(this._index)) {
      if (!dead.has(k)) kept[k] = this._index[k];
    }
    this._index = kept;
    // [T2-N] index mutated → search cache stale
    this._invalidateSearchCache();
    for (const id of dead) this._unlinkRecordFile(id);
    this._saveIndex();
    return dead.size;
  }

  remove(filePath) {
    const fileId = this._fileId(filePath);
    delete this._index[fileId];
    // [T2-N] index mutated → search cache stale
    this._invalidateSearchCache();
    this._unlinkRecordFile(fileId);
    this._saveIndex();
    // Vector cleanup handled by DCI semantic.js — KB only manages JSON index.
  }
}

// c643: read/getter family carved to knowledge-base-read-family.js (byte-verbatim)
Object.assign(KnowledgeBase.prototype, require("./knowledge-base-read-family.js"));

const knowledgeBase = new KnowledgeBase();
module.exports = { knowledgeBase, KnowledgeBase };
