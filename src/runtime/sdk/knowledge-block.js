/**
 * LONG-TERM KNOWLEDGE (KNOWLEDGE.md) query-aware injection — FULL build path.
 * [AME C444 2026-10-29] Extracted verbatim from system-prompt-builder.js L464-562
 * (C431 刀2 family / C435 factory pattern). Pure function: reads KNOWLEDGE.md,
 * scores sections against the current query (exact + prefix + header match,
 * stopwords, recency decay), pushes result via _dynPush. Zero logic change.
 *
 * NOTE: the cache-hit FAST PATH keeps its own simpler inline scorer — the two
 * mirror blocks DIVERGE (fast = +1/+0.5 + decay; full = 3-strategy + stopwords).
 * Unifying them is a LOGIC CHANGE — out of scope for a verbatim knife.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const { getPath } = require("../paths");
const _tok = require("./multilingual-tokenizer.js");
const { applyDecay: _applyDecay } = require("./memory/memory-facet-decay.js");

/**
 * @param {object} p — { dataDir, currentMessage, isTrivialMsg, caps, dynPush }
 */
function buildKnowledgeBlock({ dataDir, currentMessage, isTrivialMsg: _isTrivialMsg, caps, dynPush: _dynPush }) {
      // ── KNOWLEDGE.md —
      // boss preferences. Written by MemoryKeeper after tasks.
      // [Dynamic Memory Injection] — instead of dumping all 8K chars unconditionally,
      // filter by relevance to the current query. Full dump only for complex/research
      // queries. Simple queries get only the top 3 most relevant sections.
      try {
        const knowledgePath = path.join(getPath("longTermKnowledge", dataDir), "KNOWLEDGE.md");
        if (fs.existsSync(knowledgePath) && !_isTrivialMsg) {
          const kb = fs.readFileSync(knowledgePath, "utf8");
          if (kb.trim()) {
            // Query-aware filtering: if we have a user message, filter sections
            const _queryLower = (currentMessage || "").toLowerCase().trim();
            if (_queryLower.length > 10) {
              // Split knowledge into sections (## headers)
              const _sections = kb.split(/\n(?=## )/).filter((s) => s.trim().length > 20);
              // Score each section by keyword overlap with the query
              // Uses prefix matching (not exact match) for better semantic coverage:
              // "memory" matches "memories", "context" matches "contextual", etc.
              const _queryWords = _tok.tokenize(_queryLower).filter((w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
              const _stopWords = new Set([
                "that",
                "this",
                "with",
                "from",
                "your",
                "have",
                "what",
                "when",
                "where",
                "which",
                "their",
                "there",
                "about",
                "would",
                "could",
                "should",
                "please",
                "check",
                "also",
                "can",
                "the",
                "and",
              ]);
              const _meaningfulWords = _queryWords.filter((w) => !_stopWords.has(w));
              const _scored = _sections.map((section) => {
                const _secLower = section.toLowerCase();
                let _score = 0;
                for (const _w of _meaningfulWords) {
                  // Strategy 1: Exact match (full weight)
                  if (_secLower.includes(_w)) {
                    _score += 2;
                    continue;
                  }
                  // Strategy 2: Prefix match — "memory" matches "memories", "memorize"
                  // This catches plurals, verb forms, and related words
                  const _wPrefix = _w.slice(0, Math.max(4, _w.length - 2));
                  if (_secLower.includes(_wPrefix)) {
                    _score += 1;
                    continue;
                  }
                  // Strategy 3: Section header word prefix match — reverse check
                  // If any word in the section header starts with the query word
                  const _headerMatch = _secLower
                    .slice(0, 80)
                    .split(/\s+/)
                    .some((sw) => sw.startsWith(_w.slice(0, 4)) || (_tok.isCJKText(sw) && sw.includes(_w)));
                  if (_headerMatch) {
                    _score += 1;
                  }
                }
                return { section, score: _score };
              });
              // Sort by score descending
              _scored.sort((a, b) => b.score - a.score);
              const _scoredDecayed = _applyDecay(_scored); // [Tier2-2] recency multiplier, neutral when undated
              _scoredDecayed.sort((a, b) => b.score - a.score);
              // Take top 3 relevant sections, or all if knowledge is small
              const _topSections = _scoredDecayed
                .filter((s) => s.score > 0)
                .slice(0, 3)
                .map((s) => s.section);
              if (_topSections.length > 0) {
                const _filtered = _topSections.join("\n");
                // Cap at knowledge limit
                _dynPush(`## LONG-TERM KNOWLEDGE (filtered by relevance)\n${_filtered.slice(0, caps.knowledge)}`);
              } else {
                // No relevant sections found — inject full knowledge (not a 500-char summary)
                // A tiny summary loses 95% of long-term knowledge which degrades performance
                _dynPush(`## LONG-TERM KNOWLEDGE\n${kb.slice(0, caps.knowledge)}`);
              }
            } else {
              // No query context available — full dump (backward compatible)
              _dynPush(`## LONG-TERM KNOWLEDGE\n${kb.slice(0, caps.knowledge)}`);
            }
          }
        }
      } catch (_) {
        /* non-fatal */
      }
}

module.exports = { buildKnowledgeBlock };
