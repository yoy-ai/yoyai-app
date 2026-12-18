/**
 * YOY Tool Executor — Research Tier Resolver (pure helpers, zero deps)
 *
 * [AME u650] Extracted byte-verbatim from src/tool-executor.js (host was 805L > 800 standard).
 * Dispatch/behaviour unchanged: the host re-exports the same names, so every consumer
 * (applyResearchFamily deps, module.exports, unit tests) sees identical bindings.
 */
// ── Research Tier Resolver ──────────────────────────────────────
// Boss directive: quality-first (no token budget). The KEY goal is that
// ordinary users should NOT have to know to say "deep" — we auto-escalate
// when the query looks complex, and we respect the toolbar mode button.
const _RESEARCH_MODE_TIER = {
  light: "quick",
  quick: "quick",
  balanced: "standard",
  standard: "standard",
  deep: "deep",
  ultra: "ultra",
};
const _RESEARCH_TIER_RANK = { quick: 0, standard: 1, deep: 2, ultra: 3 };

// Heuristic complexity classifier — pure string work, zero LLM cost.
function _inferResearchTier(topic) {
  const q = String(topic || "").toLowerCase();
  const words = q.trim().split(/\s+/).filter(Boolean).length;
  // Non-Latin script coverage: CJK + Hangul + Arabic + Thai + Devanagari (2026-12-05 P4)
  const scriptChars = (q.match(/[\u3400-\u9fff\uac00-\ud7af\u0600-\u06ff\u0e00-\u0e7f\u0900-\u097f]/g) || []).length;
  const len = q.length;
  // Comparative / analytical / multi-faceted signals → deep
  const deepSignals =
    /(compare|comparison|\bvs\.?\b|versus|analysis|analyse|analyze|strategy|strategic|market|landscape|trend|forecast|outlook|pros and cons|in[- ]depth|comprehensive|thorough|detailed|investigate|evaluate|assessment|deep dive|研究|分析|比較|对比|對比|策略|市場|趋势|趨勢|深入|全面|評估|评估|優劣|利弊|深度)/i;
  // Multi-facet = a genuine comma/semicolon-separated list, not just the word "and"
  const multiFacet = /(,|;|；|\+|／)/.test(q) && len > 80;
  if (deepSignals.test(q) || multiFacet || len > 180 || scriptChars > 40) return "deep";
  if (len > 60 || words > 10 || scriptChars > 12) return "standard";
  return "quick";
}

// Resolve final tier from: explicit tool arg > toolbar mode > auto-inference.
// Auto-escalation is one-way: a mode never silently DOWNGRADES a deep query.
function _resolveResearchTier(topic, explicitDepth, config) {
  const valid = ["quick", "standard", "deep", "ultra"];
  // 1) Explicit tool arg wins (the LLM deliberately chose a depth)
  if (explicitDepth && valid.includes(String(explicitDepth))) {
    return String(explicitDepth);
  }
  // 2) User's persisted research mode (set via the chat toolbar button)
  const mode = config && config.research && config.research.mode;
  if (mode && _RESEARCH_MODE_TIER[mode]) {
    const base = _RESEARCH_MODE_TIER[mode];
    if (mode === "deep" || mode === "ultra") return base; // user asked for max
    const inferred = _inferResearchTier(topic);
    return _RESEARCH_TIER_RANK[inferred] > _RESEARCH_TIER_RANK[base] ? inferred : base;
  }
  // 3) No mode set at all — pure auto-inference
  return _inferResearchTier(topic);
}
module.exports = {
  _RESEARCH_MODE_TIER,
  _RESEARCH_TIER_RANK,
  _inferResearchTier,
  _resolveResearchTier,
};
