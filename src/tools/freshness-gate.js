/**
 * freshness-gate.js — Freshness Quality Gate (Boss directive 13 Sep 2026)
 *
 * GENERAL RULE (not locked to restaurants or China):
 *   Any user query whose answer depends on CURRENT real-world state — prices,
 *   places still existing/open, realtime market data, product availability,
 *   "latest" content (videos, releases, news) — must NEVER be answered from
 *   LLM training data (typically 1-2 years stale). It must be looked up live
 *   on the web and verified.
 *
 * Architecture (follows the proven Wave 1-3 pattern: intervene on the data
 * and instructions the LLM actually consumes, never rewrite the engine):
 *
 *   1. PRE-FLIGHT: needsLiveCheck(text) → inject a hard directive into the
 *      system prompt telling the LLM it MUST call web_search before stating
 *      any time-sensitive fact.
 *   2. POST-RESPONSE SAFETY NET: if the LLM ignored the directive (no
 *      search-ish tool used), append an honest disclaimer so the user is
 *      never silently misled by stale data.
 *
 * Detection is intentionally broad (EN + CJK + numbers). A false positive
 * costs one extra sentence of prompt; a false negative costs user trust.
 */

const logger = require("../runtime/logger.js");

// ── Category patterns ───────────────────────────────────────────────────────
// Each category maps to a short directive suffix so the LLM knows WHAT kind
// of freshness matters for this query.

const FRESHNESS_CATEGORIES = [
  {
    id: "price",
    label: "prices / costs",
    patterns: [
      /\bprice\b/i, /\bhow much\b/i, /\bcost\b/i, /\bdeal\b/i, /\bdiscount\b/i,
      /\bcheapest\b/i, /\bexpensive\b/i, /\bworth it\b/i,
      // CJK — Cantonese + Simplified/Traditional
      /價錢|多少钱|多少錢|几多錢|幾多錢|幾錢|几钱|贵不贵|貴不貴|便宜|平唔平|售價|售价|打折|優惠|优惠/,
    ],
    directive: "Prices change constantly. Current pricing MUST come from a live web search this turn.",
  },
  {
    id: "place",
    label: "places / businesses / still-there",
    patterns: [
      /\b(is|are|still)\s+(open|closed|trading|there|around)\b/i,
      /\bopen\s+(now|today|tomorrow)\b/i, /\bhours?\b/i, /\bstill\s+in\s+business\b/i,
      /\brecommend\b.*\b(restaurant|cafe|shop|store|place)\b/i,
      /\b(where|what)\s+to\s+(eat|buy|visit)\b/i,
      // CJK
      /開唔開|开不开|营业|營業|仲有冇|还有没有|還在|还在|喺唔喺|在不在|執咗|执左|結業|结业|關咗|关了|幾點|几点|有冇執|倒了没|倒咗未/,
      /推薦.{0,8}(餐廳|餐厅|店|舖|铺|好食|好吃)|邊度|哪里|那裡|那里/,
    ],
    directive: "Businesses close and hours change. Current status MUST come from a live web search this turn.",
  },
  {
    id: "market",
    label: "realtime market / rates / stock",
    patterns: [
      /\b(stock|share|crypto|bitcoin|btc|eth)\s*(price)?\b/i, /\bexchange\s+rate\b/i,
      /\b(aud|usd|eur|gbp|jpy|hkd|cny|rmb)\s*(\/|to)\s*(aud|usd|eur|gbp|jpy|hkd|cny|rmb)\b/i,
      /\bmarket\s+(today|now|open)\b/i, /\bindex\b.*\b(today|now)\b/i,
      // CJK
      /匯率|汇率|股價|股价|市價|市价|行情|指數|指数|比特幣|比特币|美股|港股|A股/,
    ],
    directive: "Market data is realtime. Current values MUST come from a live web search this turn.",
  },
  {
    id: "availability",
    label: "product availability / buying",
    patterns: [
      /\b(can i|where (can|to)|best place to)\s+(buy|get|order|purchase)\b/i,
      /\b(in stock|available|sold out|back.?order)\b/i, /\b(order|buy)\s+(now|today)\b/i,
      /\b(latest|newest|current)\s+(version|model|release|generation)\b/i,
      // CJK
      /買唔買到|买不买到|邊度買|哪里买|哪裡買|有冇貨|有没有货|現貨|现货|發售|发售|上市/,
    ],
    directive: "Product availability and latest models change. Current state MUST come from a live web search this turn.",
  },
  {
    id: "latest-content",
    label: "latest videos / posts / releases / news",
    patterns: [
      // Allow words between the modifier and the noun ("latest mrbeast video").
      // NOTE: bare "last" deliberately excluded — false-positives on titles
      // ("the last samurai is a great film").
      /\b(latest|newest|recent)\b[^.?!]{0,40}\b(video|upload|post|episode|release|news|update|version|movie|film|game|album|chapter)\b/i,
      /\byoutube\b.*\b(latest|new|recent|watch)\b/i, /\btrending\b/i,
      /\b(what|anything)\s+(new|happening)\b.*\b(today|now|recently)\b/i,
      // CJK
      /最新|最近.{0,6}(片|視頻|视频|消息|動向|动向)|熱門|热门|上新|出了/,
    ],
    directive: "Latest content changes daily. Current state MUST come from a live web search this turn.",
  },
  {
    id: "travel-transit",
    label: "itineraries / flights / trains / schedules",
    patterns: [
      /\b(plan|book|organis|organiz).{0,20}\b(trip|itinerary|holiday|vacation|travel)\b/i,
      /\b(flight|flights|airfare|plane ticket|airline)\b/i,
      /\b(depart|departure|arriv|arrival|take ?off|land)\w*\s+(time|schedule|today|tomorrow)\b/i,
      /\b(train|rail|railway|bullet train|shinkansen|hsr|metro|subway|mtr|bus|ferry)s?\b.{0,25}\b(times?|timetable|schedule|tickets?|fares?|prices?)\b/i,
      /\bcheck.?in\b|\bterminal\s+\d\b|\bgate\s+[a-z]?\d\b/i,
      // CJK — trip planning + tickets + schedules
      /行程|旅遊|旅游|旅行|自由行|攻略/,
      /機票|机票|航班|飞机|飛機|航空|登機|登机|起飛|起飞|落地/,
      /火車|火车|高铁|高鐵|動車|动车|地鐵|地铁|巴士|船班|班次|時刻表|时刻表/,
      /幾點.{0,4}(機|车|車|開|开)|几点.{0,4}(机|车|車|开|开)/,
    ],
    directive: "Schedules, fares and routes change constantly. Current timetables, prices and availability MUST come from a live web search this turn.",
  },
  {
    id: "current-state",
    label: "explicit now/current framing",
    patterns: [
      /\b(current(ly)?|right now|as of now|these days|nowadays|this (week|month|year))\b/i,
      // NOTE (14 Sep 2026): bare recent-year (2025-2029) removed — far too broad,
      // it matched any message that merely mentioned a date.
      // CJK — only explicit "as of now" framing survives. The conversational
      // fillers (而家/宜家/今日/今天/最新/今年/今個月) were removed: they appear in
      // ordinary chat and caused constant false positives. 最新 is still covered
      // by the "latest-content" category.
      /目前|現時|现时|現正|现正|截至/,
    ],
    directive: "The question is framed against the present moment. Time-sensitive facts MUST come from a live web search this turn.",
  },
];

// Tools that count as "did a live lookup" for the post-response safety net.
const LIVE_LOOKUP_TOOLS = new Set([
  "web_search", "web_search_google", "open_url", "web_navigate", "web_get_text",
  "web_get_html", "research_topic", "get_serp_results", "web_extract_links",
  "mcp_setup", // connector listing is itself live
]);

/**
 * Detect whether this turn needs a live web check.
 * @param {string} text — the raw user message
 * @returns {{ needed: boolean, categories: string[], directives: string[] }}
 */
function needsLiveCheck(text) {
  if (!text || typeof text !== "string") return { needed: false, categories: [], directives: [] };
  // Skip our own internal prefixes
  const clean = text.replace(/^__YOY_THINK__\s*/i, "").trim();
  if (!clean) return { needed: false, categories: [], directives: [] };

  const hit = [];
  const directives = [];
  for (const cat of FRESHNESS_CATEGORIES) {
    if (cat.patterns.some((re) => re.test(clean))) {
      hit.push(cat.id);
      directives.push(cat.directive);
    }
  }
  return { needed: hit.length > 0, categories: hit, directives };
}

/**
 * PRE-FLIGHT: build the system-prompt directive block.
 * Placed with the other proven injection blocks (Smart Clarify etc.).
 * @returns {string} "" when not needed
 */
function buildFreshnessDirective(text) {
  const { needed, categories } = needsLiveCheck(text);
  if (!needed) return "";
  const lines = [
    "",
    "## ⏰ FRESHNESS QUALITY GATE (ACTIVE THIS TURN)",
    "The user's request depends on CURRENT real-world state [" + categories.join(", ") + "].",
    "Your training data is 1-2+ years stale and is WRONG for this query.",
    "MANDATORY before stating any time-sensitive fact (price, open/closed, availability, latest content, market value):",
    "  1. CALL web_search (or open_url on an official page) FIRST — this is not optional.",
    "  2. Prefer results dated within the last 12 months; distrust undated directory listings.",
    "  3. State the fact WITH its source and as-of date: \"per <source>, as of <month/year>\".",
    "  4. If the live lookup fails, say so explicitly and give only a clearly-labelled rough estimate.",
    "NEVER state current prices, hours, business status, or \"latest\" items from memory alone.",
    "",
  ];
  return lines.join("\n");
}

/**
 * POST-RESPONSE SAFETY NET: honest disclaimer when no live lookup happened.
 * Appended to the response so the user is never silently misled.
 * @param {string} text — original user message
 * @param {string[]} toolsUsed — tool names invoked this turn
 * @returns {string} "" when fine
 */
function buildStaleDisclaimer(text, toolsUsed) {
  const { needed } = needsLiveCheck(text);
  if (!needed) return "";
  const used = Array.isArray(toolsUsed) ? toolsUsed : [];
  const didLive = used.some((t) => LIVE_LOOKUP_TOOLS.has(t));
  if (didLive) return "";
  // Boss directive 14 Sep 2026: the user-visible disclaimer is OFF by default.
  // It fired on nearly every conversational message (the "current-state"
  // patterns matched ordinary Cantonese fillers such as 而家 / 今日) and read
  // as pure noise. The PRE-FLIGHT directive above still forces live lookups;
  // this post-response signal is now log-only. Opt back in for QA runs with
  // YOY_SHOW_STALE_DISCLAIMER=1.
  logger.warn("[FreshnessGate] Time-sensitive query answered WITHOUT live lookup (log-only, not shown to user)");
  if (process.env.YOY_SHOW_STALE_DISCLAIMER !== "1") return "";
  return [
    "",
    "⚠️ *Heads up: I answered this from my training data without a live web check (my info can be 1-2 years out of date).*",
    "Send **\"verify\"** and I'll search the web and confirm with current sources before you rely on it.",
  ].join("\n");
}

module.exports = {
  needsLiveCheck,
  buildFreshnessDirective,
  buildStaleDisclaimer
};
