/**
 * source-trust.js — Domain reputation scoring + time-sensitivity detection
 *                    for web search results (Wave 2 F5 — Research Accuracy)
 *
 * Root cause this fixes (2026-09-12 Auburn restaurant incident):
 *   SEO directory sites (restaurantguru etc.) never delete closed businesses,
 *   so a listing existing ≠ business operating. The old pipeline returned
 *   results in raw position order with zero trust/date signals, so the LLM
 *   read stale directory snippets as current truth.
 *
 * Principle (per Boss directive): fix the DATA the LLM consumes —
 * not the LLM's instructions. Trust signals ride inline with results.
 *
 * Zero LLM cost. Zero network calls. Pure string ops on ≤10 results.
 */

const logger = require("../runtime/logger.js");

// ── Trust tiers ───────────────────────────────────────────────────────────────
// Order matters for readability in the result line. Higher score = more trusted
// for CURRENT-STATUS claims (the Auburn failure mode).

const DOMAIN_RULES = [
  // Aggregators / SEO directories — structurally stale, must verify before citing
  {
    tier: "aggregator",
    score: 20,
    label: "aggregator — may be stale, verify before citing",
    patterns: [
      /(^|\.)restaurantguru\./i,
      /(^|\.)zomato\./i,
      /(^|\.)yelp\./i,
      /(^|\.)yellowpages\./i,
      /(^|\.)whitepages\./i,
      /(^|\.)tripadvisor\./i,
      /(^|\.)agoda\.com\/en-us\/restaurants/i, // tripadvisor-style listing mirrors
      /(^|\.)menupages\./i,
      /(^|\.)deliveryhero\./i,
      /(^|\.)doordash\./i,
      /(^|\.)ubereats?\./i,
      /(^|\.)grubhub\./i,
      /(^|\.)foodpanda\./i,
      /(^|\.)happy-cow\./i,
      /(^|\.)opentable\./i, // listings can lag closures
      /(^|\.)thefork\./i,
      /(^|\.)waze\.com\/live-map/i,
      /(^|\.)mapquest\.com\/directions/i,
      /(^|\.)facebook\.com/i, // pages routinely outlive businesses
      /(^|\.)nrma\.com\.au\/(.*)\/directory/i,
      /(^|\.)localsearch\.com\.au/i,
      /(^|\.)truelocal\.com\.au/i,
      /(^|\.)yelp\.com\.au/i,
      /(^|\.)eatabb\./i,
      /(^|\.)zenchef\./i,
    ],
  },
  // Official / government / education — highest authority
  {
    tier: "official",
    score: 100,
    label: "official",
    patterns: [/\.(gov|edu)(\.|$|\/)/i, /(^|\.)gov\.au/i, /(^|\.)nsw\.gov\.au/i],
  },
  // Established news — dated editorial content, good for "is it still open"
  {
    tier: "news",
    score: 80,
    label: "news",
    patterns: [
      /(^|\.)abc\.net\.au/i,
      /(^|\.)smh\.com\.au/i,
      /(^|\.)theguardian\.com/i,
      /(^|\.)reuters\.com/i,
      /(^|\.)bbc\./i,
      /(^|\.)nytimes\.com/i,
      /(^|\.)bloomberg\.com/i,
      /(^|\.)ft\.com/i,
      /(^|\.)news\.com\.au/i,
      /(^|\.)9news\.com\.au/i,
      /(^|\.)7news\.com\.au/i,
      /(^|\.)theage\.com\.au/i,
      /(^|\.)watoday\.com\.au/i,
      /(^|\.)broadsheet\.com\.au/i, // city food guides — editorially maintained
      /(^|\.)timeoutsydney\.com\.au/i,
      /(^|\.)delicious\.com\.au/i,
      /(^|\.)goodfood\.com\.au/i, // SMH Good Food — reviewed, dated
      /(^|\.)urbanlist\.com\.au/i,
      /(^|\.)concreteplayground\.com\.au/i,
    ],
  },
  // Primary sources — the business's own site. Best for hours/status IF current.
  {
    tier: "primary",
    score: 70,
    label: "primary (business/brand site)",
    patterns: [], // resolved below — a domain that is NOT any known category
  },
];

// Generic app/reference noise that ranks above pure spam but below editorial
const REFERENCE_RULES = {
  tier: "reference",
  score: 40,
  label: "reference wiki — check edit date",
  patterns: [/(^|\.)wikipedia\.org/i, /(^|\.)wikimedia\.org/i, /(^|\.)fandom\.com/i, /(^|\.)namu\.wiki/i],
};

// ── Time-sensitive query detection (Wave 2 F3-lite) ─────────────────────────
// If the user's question depends on CURRENT real-world state, undated snippets
// are dangerous. Detected → we append a verification warning to the message.

const TIME_SENSITIVE_PATTERNS = [
  /\b(is|are|still)\s+(open|closed|trading)\b/i,
  /\bopen\s+(now|today|tomorrow|this weekend)\b/i,
  /\bhours?\b/i,
  /\bopening hours\b/i,
  /\bclosed down\b/i,
  /\bshut(ter)?\s?down\b/i,
  /\bwent out of business\b/i,
  /\bbankrupt/i,
  /\bprice\s?(of|for|list)?\b/i,
  /\bhow much\s?(is|does|do)\b/i,
  /\b(cost|fee|charge)s?\b/i,
  /\b(today|tonight|tomorrow|this (week|month|weekend))\b/i,
  /\bcurrent(ly)?\b/i,
  /\blatest\b/i,
  /\bup[- ]to[- ]date\b/i,
  /\bschedule(d)?\b/i,
  /\b(today'?s)\b/i,
  /\bmenu\b/i,
  /\bavailable\b/i,
  /\bin stock\b/i,
  /\bbook(ing)?\s?(a\s)?(table|seat|ticket|flight)\b/i,
  /\b(202[4-9])\b/, // recent-year mention implies currency matters
];

function isTimeSensitiveQuery(query) {
  if (!query) return false;
  return TIME_SENSITIVE_PATTERNS.some((re) => re.test(query));
}

// ── Date extraction from result (URL or snippet) ────────────────────────────
function extractResultDate(result) {
  const url = result.url || "";
  const snippet = result.snippet || result.description || "";
  // ISO-ish dates in URLs: /2026/09/12, 2026-09-12, 20260912
  const urlMatch =
    url.match(/\/(20[12][0-9])[-/](0[1-9]|1[0-2])[-/]([0-3][0-9])\//) || // /2026/03/15/
    url.match(/(20[12][0-9])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])/) || // 2026-03-15 anywhere
    url.match(/\/(20[12][0-9])\/(0[1-9]|1[0-2])\//) || // /2026/03/ (month-only path)
    url.match(/(20[12][0-9])-(0[1-9]|1[0-2])(?!-)/) || // 2026-03 month-only hyphen (guide-2026-03)
    url.match(/(20[12][0-9])(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])/); // 20260315 compact
  if (urlMatch) {
    const y = +urlMatch[1];
    const m = +(urlMatch[2] || 1);
    const d = +(urlMatch[3] || 1);
    if (y >= 2016 && m >= 1 && m <= 12 && d >= 1 && d <= 31) return { y, m, d };
  }
  // Snippet dates: "Sep 2026", "September 2026", "12 Sep 2026", "2026"
  const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
  const snip = snippet.match(new RegExp(`\\b(\\d{1,2}\\s)?(${MONTHS})[a-z]*\\s(20[12][0-9])\\b`, "i"));
  if (snip) {
    const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(
      snip[2].toLowerCase(),
    );
    return { y: +snip[3], m: mi + 1, d: +(snip[1] || 1) };
  }
  return null;
}

function monthsOld(dateObj) {
  if (!dateObj) return null;
  const now = new Date();
  return (now.getFullYear() - dateObj.y) * 12 + (now.getMonth() + 1 - dateObj.m);
}

// ── Domain classification ────────────────────────────────────────────────────
function classifyDomain(url) {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch (_) {
    return { tier: "unknown", score: 50, label: "unknown source" };
  }
  for (const rule of [REFERENCE_RULES, ...DOMAIN_RULES]) {
    for (const re of rule.patterns) {
      if (re.test(host) || re.test(url)) {
        return { tier: rule.tier, score: rule.score, label: rule.label };
      }
    }
  }
  // Falls through DOMAIN_RULES primary (empty patterns) — reached only when
  // no aggregator/official/news/reference pattern matched → treat as primary
  const primary = DOMAIN_RULES.find((r) => r.tier === "primary");
  return { tier: primary.tier, score: primary.score, label: primary.label };
}

// ── Main: score + annotate + re-rank ─────────────────────────────────────────
/**
 * Annotates results with trust signals and re-ranks so aggregators stop
 * crowding out primary/official sources. Stable sort — equal scores keep
 * original engine order. Aggregators are DEMOTED, never deleted (they can
 * still carry leads worth verifying).
 */
function scoreResults(results, query) {
  if (!Array.isArray(results) || results.length === 0) return results;
  const timeSensitive = isTimeSensitiveQuery(query);

  const annotated = results.map((r) => {
    const cls = classifyDomain(r.url || "");
    const date = extractResultDate(r);
    const age = monthsOld(date);
    let staleRisk = false;
    if (timeSensitive) {
      // Undated + aggregator/news/reference = classic stale-listing trap
      if (!date && (cls.tier === "aggregator" || cls.tier === "reference" || cls.tier === "news")) {
        staleRisk = true;
      }
      // Dated but old (>18 months) — pre-pandemic-era data still circulating
      if (age !== null && age > 18) staleRisk = true;
    }
    return {
      ...r,
      trustTier: cls.tier,
      trustLabel: cls.label,
      trustScore: cls.score - (staleRisk ? 15 : 0),
      resultDate: date ? `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}` : null,
      staleRisk,
    };
  });

  // Stable re-rank by trustScore desc
  const ranked = annotated
    .map((r, idx) => ({ r, idx }))
    .sort((a, b) => b.r.trustScore - a.r.trustScore || a.idx - b.idx)
    .map((x) => x.r);

  return ranked;
}

// ── Inline trust tag for the result line (LLM-visible) ──────────────────────
function trustTag(result) {
  if (!result.trustTier) return "";
  const parts = [`trust:${result.trustTier}`];
  if (result.resultDate) parts.push(`dated ${result.resultDate}`);
  if (result.staleRisk) parts.push("STALE RISK — verify current status before citing");
  return `  [${parts.join(" · ")}]`;
}

// ── Warning block appended to search message (Wave 1 discipline via data) ──
function formatWarning(query, results) {
  if (!isTimeSensitiveQuery(query)) return "";
  const lines = [
    "",
    "⚠️ TIME-SENSITIVE QUERY — treat undated listings as UNVERIFIED.",
    "Before stating facts about current status (open/closed/price/hours):",
    "  1. Prefer results tagged trust:official / trust:primary / dated results",
    "  2. Cross-check at least TWO independent sources when possible",
    "  3. Open the top candidate page (web_fetch) to confirm it is current",
    '  4. Tell the user the as-of date of what you verified, e.g. "verified Sep 2026"',
  ];
  return "\n" + lines.join("\n");
}

module.exports = {
  scoreResults,
  isTimeSensitiveQuery,

  trustTag,
  formatWarning,
};
