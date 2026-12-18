/**
 * search-quality.js — Shared result-quality + language gating for search backends.
 *
 * Created 2026-09-16 from LIVE floor testing evidence. Two confirmed defects:
 *
 *   1. DDG ad redirects polluted result #1:
 *        `duckduckgo.com/y.js?ad_domain=apple.com&ad_provider=…` appeared as the
 *        top hit for "iPhone 17 price Australia" (verified live, no keys).
 *
 *   2. Region meta-search merged Baidu junk into English queries:
 *        "best ramen in Sydney 2026" → top result "百度首页" (Baidu homepage) +
 *        unrelated Chinese news, 7.2s latency. Brave HTML had returned 0, so
 *        Baidu filled the gap with zero relevance gate.
 *
 * This module is the single source of truth for BOTH backends
 * (search-tiered.js floor + meta-search.js region fallback) so the rules
 * never drift apart. Complements source-trust.js (which scores trust, not junk).
 */

const AD_URL_PATTERNS = [
  /duckduckgo\.com\/y\.js/i,
  /[?&]ad_domain=/i,
  /[?&]ad_provider=/i,
  /\bgoogle\.[a-z.]+\/aclk\b/i,
  /\bbing\.com\/aclick\b/i,
  /\/aclk\?/i,
  /[?&]gclid=/i,
  /[?&]yclid=/i,
];

// Search-engine / portal homepages are never a useful standalone result.
const HOMEPAGE_HOSTS = new Set([
  "baidu.com", "www.baidu.com", "top.baidu.com",
  "yandex.ru", "yandex.com", "www.yandex.ru", "www.yandex.com",
  "google.com", "www.google.com", "google.com.au", "www.google.com.au",
  "duckduckgo.com", "www.duckduckgo.com",
  "bing.com", "www.bing.com",
  "search.brave.com", "brave.com",
  "mojeek.com", "www.mojeek.com",
  "startpage.com", "www.startpage.com",
  "searx.be", "www.searx.be",
]);

function hostnameOf(url = "") {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return "";
  }
}

/** True when the URL is a paid-ad redirect rather than an organic result. */
function isAdRedirect(url = "") {
  return AD_URL_PATTERNS.some((re) => re.test(url));
}

/** True when the URL points at a search-engine/portal root (no path content). */
function isHomepageOnly(url = "") {
  try {
    const u = new URL(url);
    if (isAdRedirect(url)) return true;
    if (!HOMEPAGE_HOSTS.has(u.hostname.toLowerCase())) return false;
    const p = u.pathname.replace(/\/+$/, "");
    return p === "" || p === "/index.html" || p === "/index.htm";
  } catch (e) {
    return false;
  }
}

/**
 * Reject junk before it reaches the LLM.
 * @param {{title?:string,url?:string,snippet?:string}} r
 * @returns {boolean} true = drop this result
 */
function isJunkResult(r) {
  if (!r) return true;
  const url = r.url || "";
  const title = (r.title || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) return true;
  if (isAdRedirect(url)) return true;
  if (isHomepageOnly(url)) return true;
  // Empty or near-empty title carries no signal for the model.
  if (title.length === 0) return true;
  return false;
}

/** Filter an array, returning only clean results (order preserved). */
function filterJunk(results = []) {
  return (results || []).filter((r) => !isJunkResult(r));
}

/**
 * Lightweight script detection for language-aware engine gating.
 * We only need the dominant script — no external deps, multilingual-safe.
 * @returns {"cjk"|"cyrillic"|"arabic"|"latin"}
 */
function detectScript(text = "") {
  const s = String(text || "");
  let cjk = 0, cyr = 0, ara = 0, latin = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (
      (c >= 0x4e00 && c <= 0x9fff) || // CJK Unified
      (c >= 0x3040 && c <= 0x30ff) || // Hiragana/Katakana
      (c >= 0xac00 && c <= 0xd7af) || // Hangul
      (c >= 0x3400 && c <= 0x4dbf)    // CJK Ext A
    ) cjk++;
    else if (c >= 0x0400 && c <= 0x04ff) cyr++;
    else if (c >= 0x0600 && c <= 0x06ff) ara++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) latin++;
  }
  if (cjk > 0 && cjk >= latin * 0.3) return "cjk";
  if (cyr > latin * 0.5 && cyr > 0) return "cyrillic";
  if (ara > latin * 0.5 && ara > 0) return "arabic";
  return "latin";
}

/**
 * Map a UI language tag (e.g. "zh-HK", "ru", "en-AU") to the dominant script.
 * Lets the renderer pass the user's language so engine gating is exact instead
 * of relying only on script heuristics from the query text.
 * @returns {"cjk"|"cyrillic"|"arabic"|"latin"}
 */
function langToScript(lang = "") {
  const l = String(lang || "").toLowerCase();
  if (/^(zh|ja|ko)/.test(l)) return "cjk";
  if (/^(ru|uk|be|bg|sr|mk|kk)/.test(l)) return "cyrillic";
  if (/^(ar|fa|ur|he)/.test(l)) return "arabic";
  return "latin";
}

// ── #2 Brave request throttle ────────────────────────────────────────────────
// Live testing fired Brave requests back-to-back and hit HTTP 429 (verified
// 2026-09-16: consecutive floor fires → "Brave HTML HTTP 429"). Space any two
// Brave calls (API or HTML) at least ~1s apart with jitter.
const { sleep: _sleep } = require("../runtime/util/sleep"); // single owner (was a 3-file dup family)

const BRAVE_MIN_GAP_MS = 1000;
let _lastBraveAt = 0;
/**
 * Await so that Brave calls never fire closer than ~1s (+jitter) apart.
 * Shared by search-tiered.js (API) and meta-search.js (HTML) — single point
 * of truth so the two backends can't drift.
 */
async function throttleBrave() {
  const now = Date.now();
  const gap = BRAVE_MIN_GAP_MS + Math.floor(Math.random() * 400);
  // Reserve the next slot synchronously so concurrent callers get distinct
  // fire times instead of all waking from the same sleep and firing together.
  const fireAt = Math.max(now, _lastBraveAt + gap);
  _lastBraveAt = fireAt;
  if (fireAt > now) await _sleep(fireAt - now);
}
/** Test/DI hook — reset the throttle clock. */
function _resetBraveThrottle() { _lastBraveAt = 0; }

// ── #4 Same-host collapse guard ──────────────────────────────────────────────
// If the top of the ranked list is dominated by a single host (3+ of the top 4),
// interleave other hosts upward so the model sees a diverse evidence set.
// Pure reordering — never drops results, never invents new ones.
function collapseSameHost(results = [], opts = {}) {
  const threshold = opts.threshold || 3;
  const windowSize = opts.windowSize || 4;
  const arr = Array.isArray(results) ? results.slice() : [];
  if (arr.length < threshold + 1) return { results: arr, triggered: false };

  const topWindow = arr.slice(0, windowSize);
  const counts = new Map();
  for (const r of topWindow) {
    const h = hostnameOf(r.url);
    if (!h) continue;
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  let dominant = null;
  for (const [h, n] of counts) if (n >= threshold) { dominant = h; break; }
  if (!dominant) return { results: arr, triggered: false };

  // Take the dominant host's entries in order; slot one other-host result
  // between each of them, pulling from the remaining pool.
  const dominantItems = arr.filter((r) => hostnameOf(r.url) === dominant);
  const others = arr.filter((r) => hostnameOf(r.url) !== dominant);
  const out = [];
  let oi = 0;
  for (const d of dominantItems) {
    out.push(d);
    if (oi < others.length) out.push(others[oi++]);
  }
  while (oi < others.length) out.push(others[oi++]);
  return { results: out, triggered: true, dominantHost: dominant };
}

module.exports = {


  isJunkResult,

  detectScript,
  hostnameOf,
  langToScript,
  throttleBrave,
  _resetBraveThrottle,
  collapseSameHost,

};
