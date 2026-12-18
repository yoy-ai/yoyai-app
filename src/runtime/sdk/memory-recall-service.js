const _tok = require("./multilingual-tokenizer.js");
/**
 * memory-recall-service.js — Unified Semantic + Temporal Recall
 * ─────────────────────────────────────────────────────────────────────────────
 * The "magic layer" that makes YOY remember what matters.
 *
 * Two recall modes:
 *   1. SEMANTIC RECALL — vector similarity search via SemanticSearchV4
 *      Finds semantically related memories from past conversations,
 *      documents, knowledge base — even if keywords don't match.
 *
 *   2. TEMPORAL RECALL — timeline search via TransitionJournal + daily logs
 *      Answers "what did I say about X last month?" by scanning
 *      temporal entries and conversation history with date awareness.
 *
 * Architecture:
 *   - Async injection into system prompt (runs after prompt assembly)
 *   - Budget-aware: max ~800 tokens (2000 chars) per injection
 *   - Relevance-gated: only injects when confidence > threshold
 *   - Non-blocking: never stalls the conversation on error
 *   - Dedup-aware: skips facts already in the prompt (saves tokens)
 *
 * @module memory-recall-service
 */

const SEMANTIC_MIN_SCORE = 0.3; // Minimum RRF score to include
const SEMANTIC_MAX_RESULTS = 3; // Top-N semantic results
const TEMPORAL_MAX_RESULTS = 3; // Top-N temporal results
const RECALL_BUDGET_CHARS = 2000; // Max chars for recall injection
const TRIVIAL_PATTERN =
  /^(?:hi|hello|hey|thanks|ok|yes|no|sure|bye|good morning|good night|yo|sup|k|thx|lol|brb|ttyl|嗨|哈囉|你好|早晨|午安|晚安|唔該|唔該晒|多謝|多謝晒|辛苦晒|係|係呀|唔係|好|好的|得|得啦|搞掂|明白|收到|拜拜|再見|早上好|晚上好|谢谢|对|不对)[\s!.?。！？]*$/i;

// [LaneB §5 2026-11-09 batch 14] Recall-path observability — counters +
// warn-once. Fail-open semantics UNCHANGED: a broken search layer still
// returns fallback results ([] / pure-vector / partial temporal); it just
// stops being invisible.
const laneBRecallIssues = { hybridDowngrade: 0, semanticFailures: 0, journalScanFailures: 0, temporalScanFailures: 0 };
const laneBRecallWarned = {};
function _laneBRecallWarnOnce(kind, msg) {
  if (laneBRecallWarned[kind]) return;
  laneBRecallWarned[kind] = true;
  console.warn(`[memory-recall] ${msg} (counter: ${kind})`);
}

class MemoryRecallService {
  constructor({ semanticSearch = null, transitionJournal = null, dataDir = "", hybridSearch = null } = {}) {
    this._semanticSearch = semanticSearch;
    this._transitionJournal = transitionJournal;
    this._dataDir = dataDir;
    this._hybridSearch = hybridSearch; // Wave C: RRF fusion (vector + grep)
    this._cache = new Map(); // query → results (60s TTL)
    this._cacheTTL = 60_000;
  }

  /**
   * Update service references (hot-swap after lazy init)
   */
  setReferences({ semanticSearch, transitionJournal, dataDir }) {
    if (semanticSearch) this._semanticSearch = semanticSearch;
    if (transitionJournal) this._transitionJournal = transitionJournal;
    if (dataDir) this._dataDir = dataDir;
  }

  /**
   * Main entry: recall relevant memories for a user message.
   * Returns a formatted string to inject into the system prompt,
   * or empty string if nothing relevant found.
   *
   * @param {string} userMessage — the current user message
   * @param {string} existingPrompt — current prompt (for dedup)
   * @returns {Promise<string>} formatted recall block
   */
  async recall(userMessage, existingPrompt = "") {
    if (!userMessage || userMessage.trim().length < 20) return "";
    if (TRIVIAL_PATTERN.test(userMessage.trim())) return "";

    const results = [];

    // Run semantic + temporal recall in parallel
    const [semanticResults, temporalResults] = await Promise.allSettled([
      this._semanticRecall(userMessage),
      this._temporalRecall(userMessage),
    ]);

    // Collect semantic results
    if (semanticResults.status === "fulfilled" && semanticResults.value) {
      for (const r of semanticResults.value) {
        if (r.score >= SEMANTIC_MIN_SCORE && !this._isDuplicate(r.snippet, existingPrompt)) {
          results.push({ type: "semantic", ...r });
        }
      }
    }

    // Collect temporal results
    if (temporalResults.status === "fulfilled" && temporalResults.value) {
      for (const r of temporalResults.value) {
        if (!this._isDuplicate(r.snippet, existingPrompt)) {
          results.push({ type: "temporal", ...r });
        }
      }
    }

    if (results.length === 0) return "";

    // Format and truncate to budget
    return this._formatRecall(results);
  }

  // ── Semantic Recall ────────────────────────────────────────────────────

  /**
   * Search vector index for semantically similar memories.
   * Uses SemanticSearchV4 with RRF fusion (vector + FTS).
   */
  async _semanticRecall(query) {
    // Wave C: hybrid RRF search preferred — fuses vector semantics with
    // ripgrep exact-token matching. Falls back to pure vector on any issue.
    if (this._hybridSearch && typeof this._hybridSearch.search === "function") {
      try {
        const hybrid = await this._hybridSearch.search(query, { maxResults: SEMANTIC_MAX_RESULTS });
        if (hybrid && hybrid.length > 0) {
          return hybrid.map((r) => ({
            snippet: (r.preview || "").slice(0, 300),
            source: r.session_id || r.source || "memory",
            score: r.score || 0,
            type_label: r.source || "memory",
          }));
        }
      } catch (_) {
        // [LaneB] hybrid RRF failed -> documented fallback to pure vector.
        laneBRecallIssues.hybridDowngrade += 1;
        _laneBRecallWarnOnce("hybridDowngrade", "hybrid RRF search failed — falling back to pure vector");
      }
    }
    if (!this._semanticSearch) return [];
    try {
      // Check if model is ready
      if (!this._semanticSearch.modelReady) return [];

      const results = await this._semanticSearch.search(query, { limit: SEMANTIC_MAX_RESULTS });
      return (results || []).map((r) => ({
        snippet: (r.content || r.snippet || "").slice(0, 300),
        source: r.id || r.source || "memory",
        score: r.score || 0,
        type_label: r.type || "memory",
      }));
    } catch (_) {
      // [LaneB] semantic failure previously returned [] invisibly.
      laneBRecallIssues.semanticFailures += 1;
      _laneBRecallWarnOnce("semanticFailures", "semantic recall failed — returning no results (fail-open)");
      return [];
    }
  }

  // ── Temporal Recall ────────────────────────────────────────────────────

  /**
   * Search transition journal + daily logs for time-relevant context.
   * Extracts date references from the user message and finds matching entries.
   */
  async _temporalRecall(query) {
    const results = [];

    try {
      // Extract temporal references from the query
      const dateRefs = this._extractDateRefs(query);

      // Search transition journal
      if (this._transitionJournal?._entries) {
        const entries = this._transitionJournal._entries;
        const queryLower = query.toLowerCase();

        // Score entries by relevance to query
        const scored = entries
          .filter((e) => e.status !== "expired")
          .map((entry) => {
            let score = 0;
            const entryText = (entry.description || "").toLowerCase();
            const entryCategory = (entry.category || "").toLowerCase();

            // Keyword overlap
            const queryWords = _tok.tokenize(queryLower).filter((w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
            for (const w of queryWords) {
              if (entryText.includes(w)) score += 0.2;
              if (entryCategory.includes(w)) score += 0.3;
            }

            // Date proximity boost
            if (dateRefs.length > 0) {
              for (const dRef of dateRefs) {
                const dist = Math.abs(entry.timestamp - dRef.timestamp);
                if (dist < 7 * 86400000)
                  score += 0.3; // within 7 days
                else if (dist < 30 * 86400000) score += 0.1; // within 30 days
              }
            }

            // Recency decay (prefer recent entries)
            const age = Date.now() - entry.timestamp;
            if (age < 7 * 86400000) score += 0.2;
            else if (age < 30 * 86400000) score += 0.1;

            return { entry, score };
          })
          .filter((s) => s.score > 0.1)
          .sort((a, b) => b.score - a.score)
          .slice(0, TEMPORAL_MAX_RESULTS);

        for (const { entry, score } of scored) {
          const date = new Date(entry.timestamp).toLocaleDateString("en-AU", {
            day: "numeric",
            month: "short",
            year: "numeric",
          });
          results.push({
            snippet: `${entry.description || entry.category || "Transition"} [${date}]`,
            source: "transition_journal",
            score,
            type_label: "temporal",
          });
        }
      }

      // Search daily logs for time-referenced content
      if (this._dataDir) {
        const dailyResults = this._searchDailyLogs(query, dateRefs);
        results.push(...dailyResults);
      }
    } catch (_) {
      // [LaneB] journal-layer throw (corrupt store, bad getter) previously
      // vanished here — recall quietly lost the whole temporal-journal half.
      laneBRecallIssues.journalScanFailures += 1;
      _laneBRecallWarnOnce("journalScanFailures", "transition-journal scan failed — journal results dropped (fail-open)");
    }

    return results;
  }

  // ── Daily Log Search ───────────────────────────────────────────────────

  /**
   * Search daily log entries for relevant past context.
   * Returns array of scored snippets.
   */
  _searchDailyLogs(query, dateRefs) {
    const fs = require("fs");
    const path = require("path");
    const results = [];

    try {
      const { getPath } = require("../paths");
      const memoriesPath = getPath("memories", this._dataDir);
      const logPath = path.join(memoriesPath, "daily-log.jsonl");

      if (!fs.existsSync(logPath)) return results;

      const lines = fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean);
      const queryLower = query.toLowerCase();
      const queryWords = _tok.tokenize(queryLower).filter((w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));

      for (const line of lines.slice(-100)) {
        // search last 100 entries
        try {
          const entry = JSON.parse(line);
          const text = (entry.text || entry.content || "").toLowerCase();
          let score = 0;

          // Keyword overlap
          for (const w of queryWords) {
            if (text.includes(w)) score += 0.15;
          }

          // Date proximity
          if (dateRefs.length > 0 && entry.timestamp) {
            for (const dRef of dateRefs) {
              const dist = Math.abs(entry.timestamp - dRef.timestamp);
              if (dist < 7 * 86400000) score += 0.2;
            }
          }

          if (score > 0.15) {
            const date = new Date(entry.timestamp || Date.now()).toLocaleDateString("en-AU", {
              day: "numeric",
              month: "short",
            });
            results.push({
              snippet: `${entry.task || entry.text || ""}`.slice(0, 200) + ` [${date}]`,
              source: "daily_log",
              score,
              type_label: "temporal",
            });
          }
        } catch (_) {
          /* skip malformed entries */
        }
      }
    } catch (_) {
      // [LaneB] temporal scan failure previously discarded ALL partial results.
      laneBRecallIssues.temporalScanFailures += 1;
      _laneBRecallWarnOnce("temporalScanFailures", "temporal recall scan failed — returning partial/empty results");
    }

    return results.slice(0, TEMPORAL_MAX_RESULTS);
  }

  // ── Date Extraction ────────────────────────────────────────────────────

  /**
   * Extract date references from a user message.
   * Supports: "last week", "yesterday", "last month", "in May", "2 days ago"
   */
  _extractDateRefs(text) {
    const refs = [];
    const now = Date.now();
    const lower = text.toLowerCase();

    const patterns = [
      { regex: /yesterday/i, ms: 86400000 },
      { regex: /last\s+week/i, ms: 7 * 86400000 },
      { regex: /last\s+month/i, ms: 30 * 86400000 },
      { regex: /(\d+)\s+days?\s+ago/i, ms: (m) => parseInt(m[1], 10) * 86400000 },
      { regex: /(\d+)\s+weeks?\s+ago/i, ms: (m) => parseInt(m[1], 10) * 7 * 86400000 },
      { regex: /(\d+)\s+months?\s+ago/i, ms: (m) => parseInt(m[1], 10) * 30 * 86400000 },
    ];

    for (const p of patterns) {
      const match = lower.match(p.regex);
      if (match) {
        const ms = typeof p.ms === "function" ? p.ms(match) : p.ms;
        refs.push({ timestamp: now - ms, match: match[0] });
      }
    }

    return refs;
  }

  // ── Dedup Check ────────────────────────────────────────────────────────

  /**
   * Check if a snippet is already present in the prompt.
   * Uses fuzzy matching — checks first 50 chars.
   */
  _isDuplicate(snippet, existingPrompt) {
    if (!snippet || !existingPrompt) return false;
    const key = snippet.slice(0, 50).toLowerCase().trim();
    if (key.length < 10) return false;
    return existingPrompt.toLowerCase().includes(key);
  }

  // ── Format Results ─────────────────────────────────────────────────────

  /**
   * Format recall results into a compact injection block.
   * Respects the character budget.
   */
  _formatRecall(results) {
    let block = "\n## MEMORY RECALL\n";
    let charsLeft = RECALL_BUDGET_CHARS - block.length;

    const semantic = results.filter((r) => r.type === "semantic");
    const temporal = results.filter((r) => r.type === "temporal");

    if (semantic.length > 0) {
      block += "### Related Memories\n";
      for (const r of semantic) {
        const line = `- [${r.type_label}] ${r.snippet}\n`;
        if (charsLeft - line.length < 0) break;
        block += line;
        charsLeft -= line.length;
      }
    }

    if (temporal.length > 0 && charsLeft > 50) {
      block += "### Timeline Context\n";
      for (const r of temporal) {
        const line = `- ${r.snippet}\n`;
        if (charsLeft - line.length < 0) break;
        block += line;
        charsLeft -= line.length;
      }
    }

    return block.length > 30 ? block : "";
  }
}

module.exports = {
  MemoryRecallService,
  __getLaneBRecallIssuesForTest: () => ({ counters: { ...laneBRecallIssues }, warned: { ...laneBRecallWarned } }),
};
