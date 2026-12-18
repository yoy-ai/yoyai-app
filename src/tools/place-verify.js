/**
 * place-verify.js — Google Places authoritative verification for PLACE queries
 *                    (Wave 3 — Research Accuracy)
 *
 * Scope (per Boss directive 2026-09-12): verify ONLY place-related queries —
 * restaurants, shops, attractions, businesses — the same way other AU apps do
 * (Google Places as the authority for open/closed, hours, location).
 * NOT for: news, prices of goods, people, general facts, events.
 *
 * Principle (same as Wave 2): fix the DATA the LLM consumes. When a query is
 * place-related AND time-sensitive (open now? hours? still trading?), we call
 * Google Places and splice the authoritative block ABOVE the search results.
 * The LLM reads Google's live data before any stale directory snippet.
 *
 * Cost: Places API (New) Text Search ~$32/1000 calls. Guarded by:
 *   1. Fires only on place-type + time-sensitive queries (not every search)
 *   2. In-memory cache 6h TTL (hours/status change at most daily)
 *   3. Soft daily budget cap — after cap, degrade to Wave 2 tags (never block)
 *
 * Key resolution: cfg.skills.maps.key → cfg.apiKeys[] provider "google".
 */

const logger = require("../runtime/logger.js");
const { isTimeSensitiveQuery } = require("./source-trust.js");
const { _detectRegion, _chinaNoticeBlock } = require("./region-detect.js");

// ── Place intent detection (conservative — false positives cost money) ───────

const PLACE_TYPE_WORDS = [
  "restaurant", "cafe", "coffee shop", "bakery", "bar ", "pub", "bistro",
  "hotel", "motel", "hostel", "bnb",
  "shop", "store", "boutique", "market", "supermarket", "grocery",
  "salon", "barber", "spa", "gym", "clinic", "pharmacy", "dentist",
  "park", "beach", "museum", "gallery", "cinema", "theatre", "theater",
  "zoo", "aquarium", "library", "pool", "stadium", "arena",
  "garage", "mechanic", "car wash", "dealership",
  "bank", "post office", "church", "temple", "mosque",
  "attraction", "landmark", "lookout", "trail",
  "kebab", "pizzeria", "sushi", "ramen", "noodle", "bbq", "steakhouse",
  "charcoal chicken", "fried chicken", "burger joint", "pho", "dumpling",
  "yum cha", "dim sum", "hotpot", "hot pot", "congee",
  // Cantonese/HK-style & roast-meat terms (Wave 3.5 — the roast-goose lesson)
  "roast goose", "roast duck", "roast pork", "siu mei", "char siu", "cha siu",
  "燒鵝", "烧鹅", "燒味", "烧味", "燒臘", "烧腊", "茶餐廳", "茶餐厅",
  "點心", "点心", "飲茶", "饮茶", "乳鴿", "乳鸽", "雲吞麵", "云吞面",
  "大排檔", "大排档", "糖水", "海鮮", "海鲜", "小食", "小吃", "飯店", "饭店",
  // market / hawker venue types
  "wet market", "food court", "food centre", "hawker", "food stall", "canteen",
  "街市", "熟食中心", "熟食市場", "熟食市场",
];

const PLACE_CONTEXT_WORDS = [
  "open", "closed", "hours", "opening", "trading", "still there",
  "still open", "shut down", "menu", "book", "address", "located",
  "where is", "directions", "near me", "nearby", "near ", "around ",
  " in auburn", " in sydney", " in melbourne", " in brisbane", " in perth",
  " in adelaide", " in canberra", " cbd", "suburb", "best ", "top ",
  // meal + recommendation intent (planning queries, incl. Cantonese)
  "lunch", "dinner", "brunch", "breakfast", "supper", " meal", " eat",
  "recommend", "famous", "出名", "馳名", "驰名", "推薦", "推荐", "必食", "必吃",
  "午餐", "晚餐", "早餐", "食飯", "食饭", "聚餐", "邊度", "边度", "邊間", "边间",
];

function looksLikePlaceQuery(query) {
  if (!query) return false;
  const q = " " + query.toLowerCase() + " ";
  const hasType = PLACE_TYPE_WORDS.some((w) => q.includes(w));
  if (!hasType) return false;
  // A CJK venue-type word (燒味/街市/飲茶…) is itself a strong place signal —
  // Chinese queries rarely carry Latin context words like "lunch" (Wave 3.5).
  const cjkType = PLACE_TYPE_WORDS.some(
    (w) => /[\u4e00-\u9fff]/.test(w) && q.includes(w),
  );
  const hasContext =
    cjkType ||
    PLACE_CONTEXT_WORDS.some((w) => q.includes(w)) ||
    /[A-Z][a-z]+/.test(query); // a capitalised name like "Ali Baba"
  return hasContext;
}

// ── Key + config ──────────────────────────────────────────────────────────────

function _resolveGoogleKey(cfg) {
  if (!cfg) return null;
  if (cfg.skills && cfg.skills.maps && cfg.skills.maps.key)
    return cfg.skills.maps.key;
  const g = (cfg.apiKeys || []).find(
    (k) => k.provider === "google" && k.key && String(k.key).length > 10,
  );
  return g ? g.key : null;
}

// ── Places API (New) — Text Search ────────────────────────────────────────────

const FIELD_MASK =
  "places.displayName,places.businessStatus,places.currentOpeningHours," +
  "places.formattedAddress,places.rating,places.userRatingCount," +
  "places.primaryTypeDisplayName,places.takeout,places.dineIn," +
  "places.reservable,places.servesLunch";

async function _textSearch(query, apiKey, regionCode, locale) {
  const url =
    "https://places.googleapis.com/v1/places:searchText?key=" +
    encodeURIComponent(apiKey);
  const body = { textQuery: query, maxResultCount: 3 };
  if (regionCode) body.regionCode = regionCode;
  if (locale) body.languageCode = locale;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-FieldMask": FIELD_MASK,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Places ${res.status}: ${errText.slice(0, 180)}`);
  }
  return res.json();
}

// ── Meal-intent detection (Wave 3.5 — sit-down meal vs takeaway) ─────────────

const MEAL_INTENT_WORDS = [
  "lunch", "dinner", "brunch", "breakfast", "supper", "dining",
  "sit down", "seating", "book a table",
  "午餐", "晚餐", "早餐", "下午茶", "食飯", "食饭", "聚餐", "宵夜",
  "有冇得坐", "坐低食", "訂位", "订位", "订台", "订枱",
];

function _isMealIntent(query) {
  if (!query) return false;
  const q = " " + query.toLowerCase() + " ";
  return MEAL_INTENT_WORDS.some((w) => q.includes(w));
}

// ── Formatting ────────────────────────────────────────────────────────────────

function _todayLine(hours) {
  if (!hours || !Array.isArray(hours.weekdayDescriptions)) return "";
  const idx = (new Date().getDay() + 6) % 7; // JS 0=Sun → Mon-first array
  const t = hours.weekdayDescriptions[idx];
  return t ? ` · Today: ${t}` : "";
}

function _fmtPlace(p) {
  const name = p.displayName && p.displayName.text ? p.displayName.text : "?";
  const status = p.businessStatus || "UNKNOWN";
  const addr = p.formattedAddress || "";
  const rating = p.rating ? ` · ★ ${p.rating} (${p.userRatingCount || "?"} reviews)` : "";

  // Dining-fitness flags (Wave 3.5 — the roast-goose lesson)
  const type =
    p.primaryTypeDisplayName && p.primaryTypeDisplayName.text
      ? p.primaryTypeDisplayName.text
      : "";
  const flags = [];
  if (type) flags.push(`type: ${type}`);
  if (p.dineIn === false) flags.push("⚠️ NO DINE-IN (takeaway only)");
  else if (p.dineIn === true) flags.push("dine-in OK");
  if (p.servesLunch === false) flags.push("not a lunch venue");
  if (typeof p.userRatingCount === "number" && p.userRatingCount < 50)
    flags.push("low review base — do NOT call this 'famous'");
  const flagLine = flags.length ? `\n  [${flags.join(" · ")}]` : "";

  return `- **${name}** — ${status}${_todayLine(p.currentOpeningHours)}${rating}${flagLine}\n  ${addr}`;
}

function _block(query, places) {
  const meal = _isMealIntent(query);
  const lines = [
    `📍 **GOOGLE PLACES VERIFIED** (as of ${_localDay()})`,
    `Query: "${query}"`,
  ];
  if (meal)
    lines.push(
      "🎯 Intent: SIT-DOWN MEAL — venues flagged ⚠️ NO DINE-IN are NOT suitable.",
    );
  places.slice(0, 3).forEach((p) => lines.push(_fmtPlace(p)));
  lines.push("");
  lines.push(
    "^ Live business status + hours from Google Places — treat this as " +
      "authoritative for open/closed and hours. Web results below may lag.",
  );
  lines.push(
    "Rules: (1) For sit-down meals require dine-in capability — " +
      "takeaway-only stalls / wet-market counters are unsuitable. " +
      "(2) Match venue TYPE to the plan — a food stall is not a restaurant. " +
      "(3) Only call a place 'famous' when the review count supports it.",
  );
  return lines.join("\n");
}

// ── Cache + budget ────────────────────────────────────────────────────────────

const CACHE = new Map(); // query → { ts, block }
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h — hours/status cadence
const DAY_MS = 24 * 60 * 60 * 1000;

// CACHE is unbounded by design (queries are open-ended); prune so a process
// that lives for days does not leak one entry per unique place query.
const CACHE_MAX_ENTRIES = 500;

function _pruneCache() {
  const now = Date.now();
  for (const [k, v] of CACHE) {
    if (!v || now - v.ts >= CACHE_TTL_MS) CACHE.delete(k);
  }
  // Still full of live entries -> drop the oldest half (Map keeps insert order)
  if (CACHE.size >= CACHE_MAX_ENTRIES) {
    let drop = Math.ceil(CACHE.size / 2);
    for (const k of CACHE.keys()) {
      if (drop-- <= 0) break;
      CACHE.delete(k);
    }
  }
}
let _spendWindow = { day: "", count: 0 };
const DAILY_CAP = 150; // ~$4.80/day worst case; realistically far fewer calls

// [TOOLS-04 F1] local day (en-CA = YYYY-MM-DD) — UTC day window rolls 10/11am AEDT
function _localDay() {
  return new Date().toLocaleDateString("en-CA");
}

function _budgetLeft() {
  const today = _localDay();
  if (_spendWindow.day !== today) _spendWindow = { day: today, count: 0 };
  return _spendWindow.count < DAILY_CAP;
}

function _countSpend() {
  _spendWindow.count++;
}

// ── Main entry — returns { verified: bool, block: string|null } ──────────────
// Never throws. On any failure returns { verified:false } so the caller keeps
// the plain Wave 2 path — verification is an enhancement, not a dependency.

async function verifyPlaceBlock(query, cfg) {
  try {
    if (!looksLikePlaceQuery(query)) return { verified: false, block: null };
    // Verify hours/status claims only when currency matters OR a named place
    // lookup — a plain "best kebab" list still benefits from status checks.
    // ── Wave 4: mainland China → Amap (official API) FIRST, Google fallback ──
    const region = _detectRegion(cfg);
    if (region.china) {
      try {
        const { verifyAmapBlock } = require("./amap-verify.js");
        const amap = await verifyAmapBlock(query, cfg);
        if (amap && amap.verified && amap.block) {
          return { verified: true, block: amap.block, cached: !!amap.cached, source: "amap" };
        }
      } catch (amapErr) {
        logger.debug?.(`[PlaceVerify] Amap fallback to Google: ${amapErr.message}`);
      }
      // Amap unavailable (no key / cap / error) → honest degrade (Wave 3.6)
      return {
        verified: false,
        block: _chinaNoticeBlock(query),
        degraded: true,
      };
    }

    const apiKey = _resolveGoogleKey(cfg);
    if (!apiKey) return { verified: false, block: null };
    // Cache first: a warm block is free, so the daily cap must never discard
    // authoritative data we already paid for.
    const cacheKey = query.trim().toLowerCase();
    const hit = CACHE.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return { verified: true, block: hit.block, cached: true };
    }
    if (!_budgetLeft()) {
      logger.info?.("[PlaceVerify] daily cap reached - skipping (cache miss)");
      return { verified: false, block: null };
    }

    // Wave 3.6: region-aware verification (every country, not just AU)
    // (region already detected above in the Wave 4 CN branch)
    const data = await _textSearch(query, apiKey, region.region, region.locale);
    _countSpend();
    const places = (data && data.places) || [];
    if (!places.length) return { verified: false, block: null };

    const block = _block(query, places); // china never reaches here (returned earlier)
    if (CACHE.size >= CACHE_MAX_ENTRIES) _pruneCache();
    CACHE.set(cacheKey, { ts: Date.now(), block });
    return { verified: true, block, cached: false };
  } catch (err) {
    logger.warn?.(`[PlaceVerify] ${err && err.message ? err.message : err}`);
    return { verified: false, block: null };
  }
}

module.exports = {
  verifyPlaceBlock,
  looksLikePlaceQuery,
  _isMealIntent,
  // test hooks
  _resolveGoogleKey,
  _budgetLeft,
  _resetForTests() {
    CACHE.clear();
    _spendWindow = { day: "", count: 0 };
  },
};
