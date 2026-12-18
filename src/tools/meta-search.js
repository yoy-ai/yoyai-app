/**
 * meta-search.js — YOY Native Region-Aware Meta-Search
 *
 * Zero-dependency, zero-Docker, zero-API-key fallback search engines.
 * Scrapes HTML search results from regional search engines that work
 * in countries where Google and DuckDuckGo are blocked.
 *
 * Engines:
 *   Baidu    — China dominant search (works when Google/DDG blocked)
 *   Yandex   — Russia dominant search (works when Cloudflare blocked)
 *   Brave    — Privacy HTML scrape (works globally, no API key)
 *   Tavily   — AI-optimized search API (1,000 free credits/month)
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so vi.mock("node-fetch") still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));
const logger = require("../runtime/logger.js");
const searchQuality = require("./search-quality");

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 Edg/119.0.0.0",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
];

function randomUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function stripHtml(text) {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

// ══════════════════════════════════════════════════════════════════════════════
// BAIDU — China's dominant search engine
// ══════════════════════════════════════════════════════════════════════════════
async function searchBaidu(query, count = 10) {
  try {
    const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${count}`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": randomUA(),
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      logger.debug("[MetaSearch] Baidu HTTP", resp.status);
      return [];
    }

    const html = await resp.text();
    const results = [];

    const blockRe = /<div[^>]*class="[^"]*result[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
    let block;
    while ((block = blockRe.exec(html)) !== null && results.length < count) {
      const blockHtml = block[1];
      const titleMatch = blockHtml.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (titleMatch) {
        const rawUrl = titleMatch[1];
        const title = stripHtml(titleMatch[2]);
        if (!title) continue;
        const snippetMatch = blockHtml.match(/<span[^>]*class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
        results.push({
          title,
          url: rawUrl.startsWith("http") ? rawUrl : "https://www.baidu.com" + rawUrl,
          snippet: snippetMatch ? stripHtml(snippetMatch[1]) : "",
          source: "baidu",
        });
      }
    }

    if (results.length === 0) {
      const h3Re = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = h3Re.exec(html)) !== null && results.length < count) {
        const title = stripHtml(m[2]);
        if (!title) continue;
        results.push({
          title,
          url: m[1].startsWith("http") ? m[1] : "https://www.baidu.com" + m[1],
          snippet: "",
          source: "baidu",
        });
      }
    }

    logger.debug("[MetaSearch] Baidu returned " + results.length + " results");
    return results;
  } catch (e) {
    logger.debug("[MetaSearch] Baidu failed:", e.message);
    return [];
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// YANDEX — Russia's dominant search engine
// ══════════════════════════════════════════════════════════════════════════════
async function searchYandex(query, count = 10) {
  try {
    const url = `https://yandex.ru/search/?text=${encodeURIComponent(query)}&lr=213`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": randomUA(),
        "Accept-Language": "ru,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      logger.debug("[MetaSearch] Yandex HTTP", resp.status);
      return [];
    }

    const html = await resp.text();
    const results = [];

    const liRe = /<li[^>]*class="[^"]*serp-item[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let li;
    while ((li = liRe.exec(html)) !== null && results.length < count) {
      const liHtml = li[1];
      const linkMatch = liHtml.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (linkMatch) {
        let linkUrl = linkMatch[1];
        if (linkUrl.includes("yandex.ru/click")) {
          const realUrlMatch = linkUrl.match(/[?&]url=([^&]+)/);
          if (realUrlMatch) linkUrl = decodeURIComponent(realUrlMatch[1]);
        }
        if (!linkUrl.startsWith("http") || linkUrl.includes("yandex.ru/")) continue;
        const title = stripHtml(linkMatch[2]);
        if (!title) continue;
        const snippetMatch = liHtml.match(/<div[^>]*class="[^"]*text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
        results.push({
          title,
          url: linkUrl,
          snippet: snippetMatch ? stripHtml(snippetMatch[1]) : "",
          source: "yandex",
        });
      }
    }

    if (results.length === 0) {
      const organicRe = /<a[^>]*class="[^"]*organic[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = organicRe.exec(html)) !== null && results.length < count) {
        const title = stripHtml(m[2]);
        if (!title || m[1].includes("yandex.")) continue;
        results.push({ title, url: m[1], snippet: "", source: "yandex" });
      }
    }

    logger.debug("[MetaSearch] Yandex returned " + results.length + " results");
    return results;
  } catch (e) {
    logger.debug("[MetaSearch] Yandex failed:", e.message);
    return [];
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// BRAVE HTML — Privacy-focused, no API key needed
// ══════════════════════════════════════════════════════════════════════════════
async function searchBraveHtml(query, count = 10) {
  try {
    await searchQuality.throttleBrave(); // #2 — shared ~1s Brave gap (429 prevention)
    const url = `https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": randomUA(),
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      logger.debug("[MetaSearch] Brave HTML HTTP", resp.status);
      return [];
    }

    const html = await resp.text();
    const results = [];

    const linkRe = /<a[^>]*class="[^"]*result-header[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null && results.length < count) {
      const title = stripHtml(m[2]);
      if (!title || !m[1].startsWith("http")) continue;
      results.push({ title, url: m[1], snippet: "", source: "brave-html" });
    }

    if (results.length === 0) {
      const genericRe = /<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let gm;
      const seen = new Set();
      while ((gm = genericRe.exec(html)) !== null && results.length < count) {
        const title = stripHtml(gm[2]);
        if (!title || title.length < 10) continue;
        if (gm[1].includes("brave.com") || seen.has(gm[1])) continue;
        seen.add(gm[1]);
        results.push({ title, url: gm[1], snippet: "", source: "brave-html" });
      }
    }

    logger.debug("[MetaSearch] Brave HTML returned " + results.length + " results");
    return results;
  } catch (e) {
    logger.debug("[MetaSearch] Brave HTML failed:", e.message);
    return [];
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// TAVILY — AI-optimized search API (1,000 free credits/month)
// ══════════════════════════════════════════════════════════════════════════════
async function searchTavily(query, apiKey, count = 10, onHttp = null) {
  if (!apiKey) return null;
  try {
    // [2026-11-07 spec-align] Tavily deprecated body `api_key` auth — dev-tier
    // keys reject it outright (401). Official docs + SDK use an Authorization
    // Bearer header only: https://docs.tavily.com/documentation/api-reference
    const resp = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query, max_results: count, include_answer: true, search_depth: "basic" }),
      signal: AbortSignal.timeout(15000),
    });
    // D30-F001: this module has its OWN local `fetch`, so its HTTP status never
    // reached search-tiered.js's provider health cache. Forward it via the
    // optional recorder so a 401/403/429 tavily key IS parked.
    if (typeof onHttp === "function" && resp && typeof resp.status === "number") {
      try {
        onHttp(resp.status);
      } catch (_) {
        // optional recorder — best-effort observability hook, non-fatal if it throws
        // [W1110-A77] search must not fail because a health-recorder observer threw
        if (global.YOY_DEBUG) console.warn("[catch:onHttp]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    if (!resp.ok) {
      logger.debug("[MetaSearch] Tavily HTTP", resp.status);
      return null;
    }

    const data = await resp.json();
    const answerText = data.answer || "";
    const results = (data.results || [])
      .slice(0, count)
      .map((r) => ({ title: r.title || "", url: r.url, snippet: r.content || "", source: "tavily" }));
    if (results.length === 0 && !answerText) return null;
    return { answerText, results };
  } catch (e) {
    logger.debug("[MetaSearch] Tavily failed:", e.message);
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// REGION DETECTION — Latency probes to detect blocked services
// ══════════════════════════════════════════════════════════════════════════════

let _detectedRegion = null;
let _detectionTime = 0;
const DETECTION_TTL = 600000; // 10 minutes

// Single owner for the region-probe shape: 3s timeout, UA header, resolve to
// resp.ok. Each probe site used to carry its own byte-identical copy, so a
// transport change (timeout window, header policy) had to land four times and
// could silently drift to one region.
async function probeOk(url) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(3000),
    headers: { "User-Agent": randomUA() },
  });
  return r.ok;
}

async function detectRegion() {
  const now = Date.now();
  if (_detectedRegion && now - _detectionTime < DETECTION_TTL) return _detectedRegion;

  try {
    const probes = await Promise.allSettled([
      probeOk("https://www.google.com/generate_204"),
      probeOk("https://duckduckgo.com/?q=test"),
      probeOk("https://www.baidu.com"),
      probeOk("https://yandex.ru"),
    ]);

    const googleOk = probes[0].status === "fulfilled" && probes[0].value === true;
    const ddgOk = probes[1].status === "fulfilled" && probes[1].value === true;
    const baiduOk = probes[2].status === "fulfilled" && probes[2].value === true;
    const yandexOk = probes[3].status === "fulfilled" && probes[3].value === true;

    if (!googleOk && !ddgOk && baiduOk) {
      _detectedRegion = "china";
      logger.debug("[MetaSearch] Region: China");
    } else if (!googleOk && yandexOk) {
      _detectedRegion = "russia";
      logger.debug("[MetaSearch] Region: Russia");
    } else {
      _detectedRegion = "global";
      logger.debug("[MetaSearch] Region: Global");
    }

    _detectionTime = now;
    return _detectedRegion;
  } catch (e) {
    logger.debug("[MetaSearch] Region detection failed:", e.message);
    _detectedRegion = "global";
    _detectionTime = now;
    return "global";
  }
}

function clearRegionCache() {
  _detectedRegion = null;
  _detectionTime = 0;
}

// ══════════════════════════════════════════════════════════════════════════════
// MAIN META-SEARCH — Region-aware fallback
// ══════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// SEARXNG — OPTIONAL self-hosted aggregator (DORMANT unless configured)
// ══════════════════════════════════════════════════════════════════════════════
// Public / premium builds have no SearXNG instance, so this is inert by default
// (getSearxngUrl() returns "" and the provider is skipped). HQ / enterprise
// servers can self-host SearXNG (70+ engines, no API key) and export
// SEARXNG_URL=http://127.0.0.1:8888 to add a free, unlimited floor provider.
// Verification note (2026-09-16): most public HTML scrapes (Mojeek, DDG-lite)
// now serve CAPTCHAs — a self-hosted aggregator is the durable answer there,
// which is exactly why this hook exists but stays opt-in.
function getSearxngUrl() {
  const u = process.env.SEARXNG_URL || "";
  return /^https?:\/\//i.test(u) ? u.replace(/\/+$/, "") : "";
}

async function searchSearxng(query, count = 10) {
  const base = getSearxngUrl();
  if (!base) return [];
  try {
    const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&safesearch=0`;
    const resp = await fetch(url, {
      headers: { "User-Agent": randomUA(), Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) {
      logger.debug("[MetaSearch] SearXNG HTTP", resp.status);
      return [];
    }
    const data = await resp.json();
    const results = (data.results || []).slice(0, count).map((r) => ({
      title: r.title || "",
      url: r.url,
      snippet: r.content || "",
      source: "searxng",
    }));
    logger.debug("[MetaSearch] SearXNG returned " + results.length + " results");
    return results;
  } catch (e) {
    logger.debug("[MetaSearch] SearXNG failed:", e.message);
    return [];
  }
}

async function searchMeta(query, count = 10, opts = {}) {
  const region = await detectRegion();
  // #3 — prefer the caller's UI language when supplied; otherwise fall back to
  // script detection from the query text. A latin query with zh-HK UI should
  // still be treated as CJK-intent when the user explicitly set that language.
  const queryScript = searchQuality.detectScript(query);
  const langScript = opts && opts.lang ? searchQuality.langToScript(opts.lang) : null;
  const script = queryScript !== "latin" ? queryScript : langScript || "latin";

  // Language gate — only consult a regional engine when its script matches the
  // query. Fixes the live defect where an English query ("best ramen in Sydney")
  // pulled Baidu homepage junk because Brave returned 0 and Baidu filled the gap.
  const wantBaidu = region === "china" || script === "cjk";
  const wantYandex = region === "russia" || script === "cyrillic";

  // Preferred engine first, then the always-on global engine (Brave HTML).
  const tasks = [];
  if (getSearxngUrl()) tasks.push(searchSearxng(query, count)); // self-hosted aggregator (opt-in)
  if (region === "china" && wantBaidu) tasks.push(searchBaidu(query, count));
  if (region === "russia" && wantYandex) tasks.push(searchYandex(query, count));
  tasks.push(searchBraveHtml(query, count));
  if (wantBaidu && region !== "china") tasks.push(searchBaidu(query, count));
  if (wantYandex && region !== "russia") tasks.push(searchYandex(query, count));

  const settled = await Promise.all(tasks.map((t) => t.catch(() => [])));

  const merged = [];
  const seen = new Set();
  for (const set of settled) {
    for (const r of set) {
      if (searchQuality.isJunkResult(r)) continue;
      const key = r.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(r);
      }
      if (merged.length >= count) break;
    }
  }
  logger.debug(
    `[MetaSearch] script=${script} region=${region} baidu=${wantBaidu} yandex=${wantYandex} merged=${merged.length}`,
  );
  return merged;
}

module.exports = {
  searchTavily,
  searchMeta,
  searchBraveHtml,
  searchBaidu,
  searchYandex,
  detectScript: searchQuality.detectScript,
  searchSearxng,
  getSearxngUrl,
};

// China-region global flag (2026-10-11): providers.js + jina-reader consume this.
(function () {
  try {
    if (typeof detectRegion !== "function") return;
    const _orig = detectRegion;
    detectRegion = async function () {
      const r = await _orig.apply(this, arguments);
      try {
        if (global) global.__YOY_REGION__ = r;
      } catch (e) {
        // expected: global write guard — flag is best-effort cache, non-fatal
        // [W1110-A77] original region result r still returned below
        if (global.YOY_DEBUG) console.warn("[catch:region-flag]", e?.message ? e.message : String(e).slice(0, 80));
      }
      return r;
    };
  } catch (e) {
    /* wrap failed — non-fatal */
    if (global.YOY_DEBUG) console.warn("[catch:region-wrap]", e?.message ? e.message : String(e).slice(0, 80));
  }
})();
