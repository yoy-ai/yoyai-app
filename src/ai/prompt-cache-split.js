/**
 * prompt-cache-split.js — decide where a system prompt stops being stable.
 *
 * WHY THIS EXISTS
 * Provider prompt caching only pays off if the "cached" block is byte-stable
 * across turns. YOY builds one system string and appends a per-turn tail to it:
 * the per-message recall, the query-filtered knowledge sections, the lesson
 * hints, today's date, the relationship/emotional hints. If any of that tail
 * falls inside the cached block, the block changes every turn and the provider
 * cache never hits — every turn re-prefills the entire system prompt.
 *
 * The split point must therefore be the EARLIEST per-turn heading, not a
 * convenient one. Cutting too early costs a smaller cached prefix (graceful,
 * still correct). Cutting too late silently disables the cache (the bug this
 * module exists to prevent), so the rule is deliberately conservative:
 * whichever heading appears first wins.
 *
 * Only real headings are considered ("## NAME"), so prose that merely mentions
 * a section name cannot move the split point.
 *
 * DECORATIONS ARE NOT PART OF THE NAME
 * ────────────────────────────────────
 * The builder marks some headings with a decorative prefix between "## " and the
 * canonical name: "## ⚡ MEMORY RECALL — …", "## ⛔️ ACTIVE DIRECTIVES …". Those
 * decorations are presentation only. If detection is byte-exact on
 * "## MEMORY RECALL" it MISSES the decorated form entirely, splitAt stays -1,
 * and a per-turn section is served as part of the "cached" prefix — which
 * silently disables the provider cache for every turn. That is the same failure
 * this module exists to prevent, so decoration tolerance is load-bearing.
 */

// Every heading YOY appends per turn. Order here is irrelevant — the earliest
// occurrence in the text wins.
const DYNAMIC_HEADINGS = [
  "QUERY-AWARE CONTEXT", // wrapper heading for the whole per-message tail
  "RECENT LESSONS",
  "LONG-TERM KNOWLEDGE", // filtered by relevance => changes per message
  "ACTIVE CONTEXT",
  "TOPIC MAP",
  "MEMORY RECALL",
  "SEMANTIC LESSON MATCHES",
  "ACTIVE MISSION",
  "RECENT FILES",
  "DYNAMIC CONTEXT",
  "RELATIONSHIP STATE",
  "EMOTIONAL STATE",
  "DAILY LOG",
  "PROJECT STATE",
  "ACTIVE DIRECTIVES",
  "CONTINUITY INSTRUCTIONS",
  "SESSION STATS",
  "DELIVERY CHECK",
  // [A108 — completeness audit] Appended by buildSystemPromptAssembly AFTER the
  // static base, from query-scoped data: getBrief(text.slice(0,400)) and the
  // per-turn DCI memory block. Omitting them made splitAt fall through to -1,
  // which marked the WHOLE prompt cacheable while its bytes changed every turn.
  "RELEVANT KNOWLEDGE", // query-filtered KB brief => changes per message
  "INTERNAL MEMORY CONTEXT", // DCI block for THIS turn's recall => changes per turn
  "TOKEN BUDGET STATUS", // [u5 B2 — m-64380a85] formatForUSAP usage numbers change EVERY turn
  // (used tokens only grow); if the line sits in the cached prefix it silently
  // busts the cache for every paid-tier user past 70% of their monthly budget.
  "TASK LIST", // [win-sync w1131a] todo list changes whenever a task flips status
];

/** Escape a literal string for use inside a RegExp. */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One pattern for "a real heading line whose canonical name may be preceded by
 * up to 4 decorative code points" (emoji, variation selectors, box-drawing, …).
 * Leftmost match wins, so DYNAMIC_HEADINGS order stays irrelevant.
 */
const HEADING_RE = new RegExp(
  "##[ \\t]+(?:[^\\p{L}\\p{N}\\s]{0,4}[ \\t]*)?" +
    "(?:" + DYNAMIC_HEADINGS.map(escapeRe).join("|") + ")",
  "u",
);

// A cacheable prefix shorter than this is not worth a cache_control marker
// (providers have a minimum cacheable block; below it nothing is cached).
const MIN_CACHEABLE_PREFIX = 200;

/**
 * @param {string} sysContent the full assembled system prompt
 * @param {number} [minPrefix] minimum acceptable prefix length
 * @returns {{ splitAt: number, prefix: string, tail: string, cacheable: boolean }}
 *   splitAt = -1 when no dynamic heading is present.
 */
function computePromptCacheSplit(sysContent, minPrefix) {
  const min = typeof minPrefix === "number" ? minPrefix : MIN_CACHEABLE_PREFIX;
  if (typeof sysContent !== "string" || sysContent.length === 0) {
    return { splitAt: -1, prefix: "", tail: "", cacheable: false };
  }

  // Single leftmost search: covers plain AND decorated headings, and keeps the
  // "earliest per-turn heading wins" rule in one place.
  const match = HEADING_RE.exec(sysContent);
  const splitAt = match ? match.index : -1;

  if (splitAt < 0) {
    return {
      splitAt: -1,
      prefix: sysContent,
      tail: "",
      cacheable: sysContent.length > min,
    };
  }

  const prefix = sysContent.slice(0, splitAt);
  return {
    splitAt: splitAt,
    prefix: prefix,
    tail: sysContent.slice(splitAt),
    // The split always applies (dynamic content must never be marked cacheable)
    // but a prefix this small is not worth a marker.
    cacheable: prefix.length > min,
  };
}

/**
 * Index of the EARLIEST per-turn heading in `text`, or -1 when none is present.
 * Single source of truth: the provider lane (computePromptCacheSplit) and the
 * internal static-prefix cut (_cutAtPerTurnTail) must agree on where the
 * byte-stable head ends, otherwise the internal "static" prefix silently keeps
 * per-turn bytes the provider already stopped caching.
 */
function earliestDynamicHeadingIndex(text) {
  if (typeof text !== "string" || text.length === 0) return -1;
  const m = HEADING_RE.exec(text);
  return m ? m.index : -1;
}

module.exports = {
  computePromptCacheSplit,
  DYNAMIC_HEADINGS,
  MIN_CACHEABLE_PREFIX,
  earliestDynamicHeadingIndex,
};

