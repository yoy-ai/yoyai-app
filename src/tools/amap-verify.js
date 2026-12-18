/**
 * Wave 4 — Amap (高德地图) official POI verification for mainland China queries.
 *
 * WHY: Google Places coverage of Chinese local businesses is partial/unreliable.
 * The "China roast goose incident" (a market-stall takeaway recommended as a
 * famous sit-down restaurant) exposed this. This module uses the OFFICIAL
 * Amap Web Service API (restapi.amap.com) — no scraping, ToS-compliant.
 *
 * Compliance:
 *  - Official API endpoint only (restapi.amap.com/v5/place/text)
 *  - Personal developer free tier: ~5,000 basic-search calls/month
 *  - We cap at 60 calls/day (~1,860/month worst case) to stay well inside quota
 *  - Results cached 24h (CN business data changes slower; quota is precious)
 *
 * Key resolution order:
 *   1. cfg.skills.maps.amapKey
 *   2. cfg.apiKeys[] with provider === "amap" (or "gaode")
 *
 * If no key → caller degrades honestly (existing Wave 3.6 behaviour).
 */

const logger = require("../runtime/logger.js");

const AMAP_ENDPOINT = "https://restapi.amap.com/v5/place/text";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h — protect monthly quota
const DAILY_CAP = 60; // ~1,860/month worst case, safely under 5,000 free tier

// show_fields=business → opentime/opentoday/tel ; biz_ext → rating/cost
const SHOW_FIELDS = "business,biz_ext";

const CACHE = new Map();
let _spendWindow = { day: "", count: 0 };
let _openTimeWarned = false;

// Local-timezone YYYY-MM-DD (en-CA yields ISO shape). The UTC day rolls at
// 10/11am AEDT, resetting the daily Amap cap a third of the way into the day.
function _localDay() {
  return new Date().toLocaleDateString("en-CA");
}

function _resolveAmapKey(cfg) {
  if (!cfg) return null;
  if (cfg.skills && cfg.skills.maps && cfg.skills.maps.amapKey) return cfg.skills.maps.amapKey;
  const a = (cfg.apiKeys || []).find(
    (k) => (k.provider === "amap" || k.provider === "gaode") && k.key && String(k.key).length > 10,
  );
  return a ? a.key : null;
}

function _amapBudgetLeft() {
  const day = _localDay();
  if (_spendWindow.day !== day) _spendWindow = { day, count: 0 };
  return _spendWindow.count < DAILY_CAP;
}

function _countSpend() {
  _countSpend.dirty = true;
  const day = _localDay();
  if (_spendWindow.day !== day) _spendWindow = { day, count: 0 };
  _spendWindow.count++;
}

function _h(text) {
  return String(text || "").trim();
}

// Amap opentime comes as either plain text or JSON-ish: {"open_time":"..."}
function _fmtOpenTime(business) {
  if (!business) return "";
  let t = business.opentime || business.open_time || "";
  if (t && t.startsWith("{")) {
    try {
      const j = JSON.parse(t);
      t = j.open_time || j.opentime || "";
    } catch (e) {
      try {
        t = JSON.parse(`"${t}"`) || t;
      } catch (e2) {
        // [LaneB] both parses failed — keep the raw string, but leave bounded
        // evidence once per process instead of silently emitting JSON junk.
        if (!_openTimeWarned) {
          _openTimeWarned = true;
          logger.warn?.(
            "[AmapVerify] opentime not parseable, keeping raw: " + (t && t.slice ? t.slice(0, 60) : String(t)),
          );
        }
      }
    }
  }
  return _h(t);
}

function _isProbablyEatery(poi) {
  const t = _h(poi.type) + _h(poi.typecode);
  if (!t) return false;
  return /餐饮|餐厅|小吃|烧腊|烧味|快餐|美食|饭店|酒楼|茶餐|咖啡|面包/.test(t) || /^05|^06/.test(_h(poi.typecode));
}

function _fmtPoi(poi, idx) {
  const name = _h(poi.name);
  const addr = _h(poi.address);
  const city = _h(poi.cityname);
  const district = _h(poi.adname);
  const area = _h(poi.business_area);
  const tel = _h(poi.business && poi.business.tel);
  const opentime = _fmtOpenTime(poi.business);
  const rating = _h(poi.biz_ext && poi.biz_ext.rating);
  const cost = _h(poi.biz_ext && poi.biz_ext.cost);
  const eatery = _isProbablyEatery(poi);

  const lines = [
    `${idx + 1}. ${name}${eatery ? " 🍽" : ""}`,
    `   Address: ${[district || city, addr || area].filter(Boolean).join(" · ")}`,
  ];
  if (rating) {
    lines.push(`   Amap rating: ${rating}/5${cost ? ` · avg cost ¥${cost}` : ""}`);
  } else if (eatery) {
    lines.push(`   Amap rating: (no rating on Amap — treat "famous" claims with caution)`);
  }
  if (opentime && opentime.toLowerCase() !== "null") {
    lines.push(`   Open hours (Amap): ${opentime}`);
  }
  if (tel) lines.push(`   Tel: ${tel}`);
  return lines.join("\n");
}

function _block(query, pois) {
  return [
    "┌──────────────────────────────────────────────────────────────",
    "│ 🇨🇳 AMAP 高德 VERIFIED PLACES (mainland-China authoritative source)",
    `│ Query: "${query}" · per Amap official POI database, as of ${_localDay()}`,
    "└──────────────────────────────────────────────────────────────",
    "",
    ...pois.map((p, i) => _fmtPoi(p, i)),
    "",
    "RULES:",
    "- Use the ABOVE Amap data (name/address/hours/rating) as primary truth for this query.",
    "- A POI with an Amap rating + review base may be called well-known; a POI WITHOUT",
    "  rating must NOT be described as 'famous' (出名) — describe it neutrally.",
    "- Market-stall / wet-market vendors (address contains 市场/街市 or type 烧腊/烧味 stall):",
    "  explicitly tell the user if it looks like a takeaway counter vs sit-down restaurant.",
    "- State the source: 'per Amap (高德地图), as of <date>'.",
    "",
  ].join("\n");
}

async function _poiSearch(query, apiKey) {
  const url =
    `${AMAP_ENDPOINT}?key=${encodeURIComponent(apiKey)}` +
    `&keywords=${encodeURIComponent(query)}` +
    `&page_size=4&show_fields=${SHOW_FIELDS}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Amap HTTP ${res.status}`);
    const data = await res.json();
    // Amap returns status "1" for success, "0" with info otherwise
    if (String(data.status) !== "1") {
      throw new Error(`Amap ${data.info || "error"} (${data.infocode || "?"})`);
    }
    return data.pois || [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify a mainland-China place query via the official Amap API.
 * @returns {{verified:boolean, block:string|null, cached?:boolean}}
 */
async function verifyAmapBlock(query, cfg) {
  try {
    const apiKey = _resolveAmapKey(cfg);
    if (!apiKey) return { verified: false, block: null, reason: "no-key" };

    // Cache lookup BEFORE the quota gate: a cache hit costs ZERO Amap calls,
    // so the daily cap must not suppress data we already hold — otherwise
    // every repeated query degrades to unverified once 60 calls are spent.
    const cacheKey = `amap:${query.trim().toLowerCase()}`;
    const hit = CACHE.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return { verified: true, block: hit.block, cached: true };
    }

    if (!_amapBudgetLeft()) {
      logger.info?.("[AmapVerify] daily cap reached — skipping");
      return { verified: false, block: null, reason: "cap" };
    }

    const pois = await _poiSearch(query, apiKey);
    _countSpend();
    if (!pois.length) return { verified: false, block: null, reason: "no-results" };

    const block = _block(query, pois);
    CACHE.set(cacheKey, { ts: Date.now(), block });
    return { verified: true, block, cached: false };
  } catch (err) {
    logger.warn?.(`[AmapVerify] ${err && err.message ? err.message : err}`);
    return { verified: false, block: null, reason: "error" };
  }
}

module.exports = {
  verifyAmapBlock,
  // test hooks
  _resolveAmapKey,
  _amapBudgetLeft,
  _fmtOpenTime,
  _isProbablyEatery,
  _resetForTests() {
    CACHE.clear();
    _spendWindow = { day: "", count: 0 };
  },
};
