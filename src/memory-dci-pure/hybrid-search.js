/**
 * Hybrid Search — Wave C: RRF fusion of vector + ripgrep results
 * ─────────────────────────────────────────────────────────────────────────────
 * BREAKTHROUGH (Boss directive 2026-09-17: "要比出面做得更好"):
 *   Old: pure vector search — exact tokens (commit hash, model name, path,
 *   hostname) are embedding weak-spots. Pure grep — misses meaning/paraphrase.
 *
 *   New: run BOTH engines in parallel, fuse with Reciprocal Rank Fusion:
 *     score(d) = Σ_engines 1 / (RRF_K + rank_engine(d))
 *   RRF_K=60 (standard, proven in TREC/BM25+vector literature).
 *
 *   - Vector contributes semantic matches (multilingual, paraphrase)
 *   - Grep contributes exact tokens (hashes, code identifiers, paths)
 *   - sessionId dedup: best turn per session, both engines' evidence summed
 *   - Either engine failing → other still answers (graceful degradation)
 *   - Zero API cost, zero new dependencies (both engines already exist)
 */

const { Logger } = require("./logger");

const RRF_K = 60;

// [T2-AK clause 2 2026-11-15] Bounded wait budget for the semantic lane when it
// is the ONLY lane that can answer. Measured context: cold BGE-M3 child wake is
// seconds (T2-T), the OUTER recall budget (recall-orchestrator.js
// RECALL_BUDGET_MS, default 10s) already races this whole search — this lane
// budget exists so the semantic attempt cannot silently expand beyond it and
// so a lane that cannot even be attempted is logged, not swallowed.
const SEMANTIC_LANE_BUDGET_MS =
  Number(process.env.YOY_SEMANTIC_LANE_BUDGET_MS) > 0 ? Number(process.env.YOY_SEMANTIC_LANE_BUDGET_MS) : 8000;

// A skip that hides retrieval degradation. Every DEGRADED-RETRIEVAL warn below
// means: for THIS query the user's memory was searched with fewer engines than
// the hybrid design promises, and nothing in the response says so.
function warnDegraded(log, reason) {
  log.warn("DEGRADED-RETRIEVAL: semantic lane skipped (" + reason + ") — hybrid recall degraded to lexical-only");
}

class HybridSearch {
  /**
   * @param {object} opts
   * @param {object} opts.semantic   - DCISemantic instance (.search())
   * @param {object} opts.store      - DCI store instance (.search() = ripgrep)
   * @param {number} [opts.semanticLaneBudgetMs] - override the lane budget (tests)
   */
  constructor({ semantic, store, semanticLaneBudgetMs } = {}) {
    this._log = new Logger("DCI:Hybrid");
    this._semantic = semantic;
    this._store = store;
    this._laneBudgetMs = Number(semanticLaneBudgetMs) > 0 ? Number(semanticLaneBudgetMs) : SEMANTIC_LANE_BUDGET_MS;
    this.degradedRetrievals = 0; // [T2-AK clause 2] countable, not just visible in logs
  }

  /**
   * [T2-AK clause 2] Attempt the semantic lane even when isReady() is false,
   * bounded by a budget. isReady() folds in the embedder child's state, and the
   * child spins DOWN after idle (frees ~1.3GB) — at that moment isReady() is
   * false while search() is perfectly able to run: search() gates on
   * _writeReady() (idle != unavailable, W3b 2026-10-22) and embed() lazily
   * wakes the child. The old gate here therefore discarded a working lane
   * exactly when the machine had been idle — the worst possible moment for a
   * user coming back to ask about old memories.
   *
   * Only a semantic that cannot even be attempted (missing/unusable instance)
   * counts as degraded — and that is now logged and counted, never silent.
   */
  _attemptSemantic(query, semLimit) {
    const sem = this._semantic;
    if (!sem || typeof sem.search !== "function") {
      this.degradedRetrievals++;
      warnDegraded(this._log, "no semantic instance");
      return Promise.resolve([]);
    }
    if (typeof sem.isReady === "function" && sem.isReady()) {
      // Ready path — still bounded: a wedge here must not eat the recall window.
      const attempt = sem.search(query, { maxResults: semLimit });
      return this._bound(attempt, "ready");
    }
    // Cold/spun-down child: attempt anyway — search() lazily wakes it.
    const attempt = sem.search(query, { maxResults: semLimit });
    return this._bound(attempt, "cold-start");
  }

  _bound(attempt, mode) {
    const { withBudget } = require("../runtime/sdk/recall-budget.js");
    return withBudget(Promise.resolve(attempt), this._laneBudgetMs, (ms, err) => {
      // Late-settle report only — a wedge that NEVER settles has no error, so
      // the authoritative degraded accounting happens on timedOut below.
      this._log.debug(
        "Semantic lane attempt (" +
          mode +
          ") settled after " +
          ms +
          "ms budget expiry — " +
          ((err && err.message) || "no error"),
      );
    }).then((res) => {
      if (res.timedOut) {
        // Budget spent. The lane was attempted (non-skippable) and could not
        // answer inside its window — that is a degraded retrieval: logged and
        // counted, never a silent []. Lexical results (if any) still answer.
        this.degradedRetrievals++;
        warnDegraded(this._log, "lane budget " + this._laneBudgetMs + "ms expired (" + mode + ")");
        return [];
      }
      if (res.error) {
        // Attempted and genuinely failed — that is a degraded retrieval (the
        // lane was non-skippable, so its absence must be visible), not a debug
        // footnote. Old code logged this at debug: "no results" by omission.
        this.degradedRetrievals++;
        warnDegraded(this._log, "engine error: " + (res.error.message || ""));
        return [];
      }
      return res.value || [];
    });
  }

  /**
   * Hybrid search — vector + grep fused via RRF.
   * @param {string} query
   * @param {object} [opts] { maxResults=15, semanticLimit=50, grepLimit=50 }
   * @returns {Promise<Array<{session_id,date,preview,score,relativeTime,source}>>}
   */
  async search(query, opts = {}) {
    const maxResults = opts.maxResults || 15;
    const semLimit = opts.semanticLimit || 50;
    const grepLimit = opts.grepLimit || 50;

    // Run both engines in parallel — each may fail independently.
    // [T2-AK clause 2] the semantic lane is NON-SKIPPABLE: 64.2% of cat-1 and
    // 46.8% of cat-3 gold turns share ZERO content tokens with the question
    // (measured, frozen t2-samples-v1), so for those queries lexical grep can
    // NEVER find the evidence — skipping the semantic lane leaves the user with
    // no retrieval at all, indistinguishable from "no memories exist".
    const [semHits, grepHits] = await Promise.all([
      this._attemptSemantic(query, semLimit),
      this._store && typeof this._store.search === "function"
        ? this._store.search(query, { maxResults: grepLimit }).catch((err) => {
            this._log.debug("Grep engine failed: " + (err?.message || ""));
            return [];
          })
        : Promise.resolve([]),
    ]);

    if (semHits.length === 0 && grepHits.length === 0) return [];

    // ── RRF scoring ──
    const rrf = new Map(); // session_id → { doc, score, engines:Set }

    const addHits = (hits, source) => {
      hits.forEach((h, i) => {
        const sid = h.session_id || h.sessionId;
        if (!sid) return;
        const contrib = 1 / (RRF_K + i + 1); // rank is 1-based
        if (!rrf.has(sid)) {
          rrf.set(sid, { doc: { ...h }, score: 0, engines: new Set() });
        }
        const entry = rrf.get(sid);
        entry.score += contrib;
        entry.engines.add(source);
        // Prefer richer preview / newer date doc as representative.
        if ((h.preview || "").length > (entry.doc.preview || "").length) {
          entry.doc.preview = h.preview;
        }
        if ((h.date || "") > (entry.doc.date || "")) {
          entry.doc.date = h.date;
        }
      });
    };

    addHits(semHits, "semantic");
    addHits(grepHits, "grep");

    // ── Multi-engine agreement bonus (doc found by BOTH = stronger signal) ──
    for (const [, entry] of rrf) {
      if (entry.engines.size > 1) entry.score *= 1.5; // agreement boost
    }

    // ── Sort + normalize + format ──
    const merged = Array.from(rrf.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults);

    const topScore = merged[0]?.score || 1;
    return merged.map((entry) => ({
      session_id: entry.doc.session_id || entry.doc.sessionId,
      date: entry.doc.date || "",
      preview: entry.doc.preview || "",
      score: Math.min(1, Math.round((entry.score / topScore) * 100) / 100),
      relativeTime: entry.doc.relativeTime || this._relativeTime(entry.doc.date),
      source: entry.engines.size > 1 ? "hybrid(semantic+grep)" : Array.from(entry.engines)[0],
    }));
  }

  _relativeTime(dateStr) {
    if (!dateStr) return "";
    try {
      const t = new Date(dateStr).getTime();
      // [FIX 2026-10-17 DEEP-032] an unparseable date yielded NaN, so every
      // comparison fell through and the UI showed "NaN years ago".
      if (!Number.isFinite(t)) return "";
      const days = Math.floor((Date.now() - t) / 86400000);
      if (days <= 0) return "today";
      if (days === 1) return "yesterday";
      if (days < 30) return days + " days ago";
      if (days < 365) return Math.floor(days / 30) + " months ago";
      return Math.floor(days / 365) + " years ago";
    } catch (_) {
      return "";
    }
  }

  status() {
    return {
      semanticReady: !!(this._semantic && this._semantic.isReady && this._semantic.isReady()),
      storeReady: !!this._store,
      rrfK: RRF_K,
    };
  }
}

module.exports = { HybridSearch };
