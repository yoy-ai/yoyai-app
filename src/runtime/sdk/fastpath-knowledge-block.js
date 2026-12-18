/**
 * LONG-TERM KNOWLEDGE query-aware injection + ReflectionEngine lessons — FAST path.
 * [AME C480 2026-10-31] Extracted verbatim from system-prompt-builder.js L172-215
 * (C444 knowledge-block.js full-path sibling / C435 factory pattern). Pure function:
 * scores KNOWLEDGE.md sections against the current query (fast scorer: +1 exact,
 * +0.5 prefix, recency decay), pushes via _dynPush; then injects ReflectionEngine
 * lessons via the SAME shared builder the full path uses (P1-B content-identical).
 * Zero logic change.
 *
 * NOTE: fast scorer (+1/+0.5+decay) intentionally DIVERGES from the full-path
 * 3-strategy scorer (knowledge-block.js). Unifying = LOGIC CHANGE — not a knife.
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
function buildFastPathKnowledgeBlock({ dataDir, currentMessage, isTrivialMsg: _isTrivialMsg, caps, dynPush: _dynPush }) {
    // KNOWLEDGE.md — query-aware
    try {
      if (!_isTrivialMsg) {
        const knowledgePath = path.join(getPath("longTermKnowledge", dataDir), "KNOWLEDGE.md");
        if (fs.existsSync(knowledgePath)) {
          const kb = fs.readFileSync(knowledgePath, "utf8");
          if (kb.trim()) {
            const _queryLower = (currentMessage || "").toLowerCase().trim();
            if (_queryLower.length > 10) {
              const _sections = kb.split(/\n(?=## )/).filter((s) => s.trim().length > 20);
              const _queryWords = _tok.tokenize(_queryLower).filter((w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
              const _scored = _sections.map((section) => {
                const _lower = section.toLowerCase();
                let _score = 0;
                for (const w of _queryWords) {
                  if (_lower.includes(w)) _score += 1;
                  if (_lower.includes(w.slice(0, -1))) _score += 0.5;
                }
                return { section, score: _score };
              });
              _scored.sort((a, b) => b.score - a.score);
              const _scoredDecayed = _applyDecay(_scored); // [Tier2-2] recency multiplier, neutral when undated
              _scoredDecayed.sort((a, b) => b.score - a.score);
              const _topSections = _scoredDecayed.filter((s) => s.score > 0).slice(0, 3).map((s) => s.section);
              if (_topSections.length > 0) {
                _dynPush(`## LONG-TERM KNOWLEDGE (filtered by relevance)\n${_topSections.join("\n").slice(0, caps.knowledge)}`);
              } else {
                _dynPush(`## LONG-TERM KNOWLEDGE\n${kb.slice(0, caps.knowledge)}`);
              }
            } else {
              _dynPush(`## LONG-TERM KNOWLEDGE\n${kb.slice(0, caps.knowledge)}`);
            }
          }
        }
      }
    } catch (e) { console.debug("[sp-builder] swallowed:", e && e.message); }
    // ReflectionEngine patterns — also inject on cache-hit fast path (was missing)
    try {
      const { buildLessonsPrompt } = require("../loop-engine/reflection");
      const reflectionLessons = buildLessonsPrompt(dataDir);
      if (reflectionLessons?.trim()) {
        _dynPush(reflectionLessons.trim());
      }
    } catch (_) { /* non-fatal */ }

}

module.exports = { buildFastPathKnowledgeBlock };
