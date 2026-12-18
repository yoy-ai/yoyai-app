/**
 * Research Mode directive builder (Boss directive Aug 2026).
 * [AME Cycle 300] Extracted from agent.js L1162-1185 (post-C299 baseline
 * 0fa62103). Self-contained factory: config passed as { mode } — zero `this`
 * deps (C237/C239 factory precedent; conventions per C298/C299 seams).
 *
 * Goal: ordinary users should not have to know to say "deep research".
 * We nudge the model to actually CALL research_topic for fact-heavy asks,
 * and signal the depth the user picked in the toolbar. "Balanced" is a
 * FLOOR — the backend tier resolver auto-escalates complex queries.
 *
 * C300 REPAIR: pre-C299 this cluster mutated `let _dnaInjection` in agent.js.
 * C299's seam destructured that binding as `const`, which would have made the
 * `+=` here throw `TypeError: Assignment to constant variable` on ANY researchy
 * non-simple message (synchronous, before the try block — turn dies hard).
 * This module now RETURNS the suffix; agent.js composes it. Output is
 * byte-identical to the original append.
 *
 * [2026-11-05 G3 report-storm] Depth now widens the SEARCH ONLY — the
 * deliverable contract is unchanged (ONE report + chat summary). Tokyo storm
 * produced 24 reports because deep research sessions also deepened the OUTPUT
 * layer (multiple "final" files). This line locks the contract at the prompt
 * layer, complementing the G2 dispatcher dedup gate (defense in depth).
 *
 * Inputs : { text, mode ("light"|"balanced"|"deep"), isSimpleMsg }
 * Returns: directive suffix string ("" when not applicable)
 */
function buildResearchModeDirective({ text, mode, isSimpleMsg = false }) {
  const _researchMode = mode || "balanced";
  if (isSimpleMsg || _researchMode === "light") return "";
  const _researchy =
    _researchMode === "deep" ||
    /(compare|comparison|analysis|analyse|analyze|research|market|trend|forecast|strategy|price|pricing|reviews?|\bvs\.?\b|versus|investigate|evaluate|landscape|best .{0,20}(in|for)|研究|分析|比較|对比|對比|市場|趋势|趨勢|價錢|價格|最新|邊間好|邊隻好|深入|全面)/i.test(
      text || "",
    );
  if (!_researchy) return "";
  return (
    "\n[🔬 RESEARCH MODE: " +
    _researchMode.toUpperCase() +
    " — For this turn, if the answer needs current facts, multiple sources, comparisons, or market/place/price data, " +
    "CALL the research_topic tool and OMIT the 'depth' arg so it auto-selects by complexity. " +
    "Prefer research_topic over ad-hoc web_search loops. " +
    "Depth widens the SEARCH only — the deliverable stays ONE report file: check for and reuse/update any existing report instead of creating duplicates. " +
    (_researchMode === "deep"
      ? "User selected Deep: use depth='deep' or 'ultra' for maximum sub-agent coverage.]\n"
      : "Escalate to depth='deep' when the question is broad or comparative.]\n")
  );
}

module.exports = { buildResearchModeDirective };
