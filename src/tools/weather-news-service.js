"use strict";
/**
 * weather-news-service.js — auto-first weather + news data for YOY agents.
 *
 * WHY THIS EXISTS
 *   morning-briefing.js asked the model to "Use web search" for weather and
 *   headlines, so every briefing paid for a full browser research loop.
 *   These two sources are fetch-only — no browser, no login, structured data.
 *
 * WEATHER — auto chain (no key):
 *   1. MET Norway (api.met.no) — CC BY 4.0, commercial use permitted, requires a
 *      descriptive User-Agent (https://api.met.no/doc/TermsOfService).
 *   2. Open-Meteo — no key, but the FREE tier is non-commercial only
 *      (https://open-meteo.com/en/terms) → opt-in fallback, never the default.
 *   Geocoding: Nominatim (OpenStreetMap) — no key, UA required.
 *
 * NEWS — auto chain (no key): curated publisher RSS feeds (BBC / Guardian /
 *   ABC AU / NYT / Al Jazeera), filtered by topic + location keywords.
 *   Optional keyed providers (newsapi / gnews) are accepted via `apiKey`.
 */

const { parseExternalJson } = require("../runtime/safe-json");

const UA = "YOY-AI/1.0 (https://yoyai.io; weather-news)";
const TIMEOUT_MS = 12000;

// ── TTL cache ──────────────────────────────────────────────────────────────
// Nominatim's usage policy requires cached results, MET Norway asks callers to
// cache forecasts, and it makes repeat calls instant.
const _cache = new Map();
function _cached(key, ttlMs, fn) {
  const now = Date.now();
  const hit = _cache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.p;
  const p = Promise.resolve().then(fn);
  _cache.set(key, { at: now, p });
  p.catch(() => {
    const cur = _cache.get(key);
    if (cur && cur.p === p) _cache.delete(key);
  });
  return p;
}
function clearCache() {
  _cache.clear();
}

async function httpText(url, { accept = "application/json", timeoutMs = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: accept },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function httpJson(url, opts) {
  return parseExternalJson(await httpText(url, opts), "weather-news");
}

// ── Geocoding (Nominatim, no key) ──────────────────────────────────────────
async function geocode(location) {
  const q = String(location || "").trim();
  if (!q) throw new Error("location is required");
  const latlon = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(q);
  if (latlon) return { name: q, lat: Number(latlon[1]), lon: Number(latlon[2]) };
  return _cached("geo:" + q.toLowerCase(), 24 * 3600 * 1000, async () => {
    const url = "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(q);
    const rows = await httpJson(url);
    if (!Array.isArray(rows) || !rows.length) throw new Error(`could not geocode "${q}"`);
    const r = rows[0];
    return { name: r.display_name || q, lat: Number(r.lat), lon: Number(r.lon) };
  });
}

// ── Weather ────────────────────────────────────────────────────────────────
const WMO_TEXT = {
  0: "clear",
  1: "mainly clear",
  2: "partly cloudy",
  3: "overcast",
  45: "fog",
  48: "fog",
  51: "light drizzle",
  53: "drizzle",
  55: "heavy drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "rain showers",
  81: "rain showers",
  82: "violent rain showers",
  85: "snow showers",
  86: "snow showers",
  95: "thunderstorm",
  96: "thunderstorm",
  99: "thunderstorm",
};

function summarizeMetNo(json, days) {
  const ts = (json && json.properties && json.properties.timeseries) || [];
  if (!ts.length) throw new Error("MET Norway returned an empty timeseries");
  const byDate = new Map();
  for (const pt of ts) {
    const day = String(pt.time || "").slice(0, 10);
    if (!day) continue;
    const d = pt.data || {};
    const inst = (d.instant && d.instant.details) || {};
    const next = d.next_1_hours || d.next_6_hours || d.next_12_hours || {};
    const sym = (next.summary && next.summary.symbol_code) || "";
    const precip = (next.details && next.details.precipitation_amount) || 0;
    let agg = byDate.get(day);
    if (!agg) {
      agg = { date: day, min: Infinity, max: -Infinity, symbols: {}, precip: 0 };
      byDate.set(day, agg);
    }
    if (typeof inst.air_temperature === "number") {
      agg.min = Math.min(agg.min, inst.air_temperature);
      agg.max = Math.max(agg.max, inst.air_temperature);
    }
    if (sym) agg.symbols[sym] = (agg.symbols[sym] || 0) + 1;
    agg.precip += Number(precip) || 0;
  }
  const daily = [...byDate.values()].slice(0, days).map((d) => ({
    date: d.date,
    min_c: Number.isFinite(d.min) ? Math.round(d.min * 10) / 10 : null,
    max_c: Number.isFinite(d.max) ? Math.round(d.max * 10) / 10 : null,
    symbol: Object.entries(d.symbols).sort((a, b) => b[1] - a[1])[0]?.[0] || "",
    precipitation_mm: Math.round(d.precip * 10) / 10,
  }));
  const first = (ts[0] && ts[0].data && ts[0].data.instant && ts[0].data.instant.details) || {};
  return {
    provider: "metno",
    current: {
      temperature_c: typeof first.air_temperature === "number" ? Math.round(first.air_temperature * 10) / 10 : null,
      wind_ms: typeof first.wind_speed === "number" ? first.wind_speed : null,
      humidity: typeof first.relative_humidity === "number" ? first.relative_humidity : null,
    },
    daily,
  };
}

async function weatherMetNo(lat, lon, days) {
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`;
  const json = await httpJson(url);
  return summarizeMetNo(json, days);
}

async function weatherOpenMeteo(lat, lon, days) {
  const url =
    "https://api.open-meteo.com/v1/forecast?latitude=" +
    lat +
    "&longitude=" +
    lon +
    "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&timezone=auto&forecast_days=" +
    days;
  const j = await httpJson(url);
  const daily = ((j.daily && j.daily.time) || []).map((d, i) => ({
    date: d,
    min_c: j.daily.temperature_2m_min?.[i] ?? null,
    max_c: j.daily.temperature_2m_max?.[i] ?? null,
    symbol: WMO_TEXT[j.daily.weather_code?.[i]] || String(j.daily.weather_code?.[i] ?? ""),
    precipitation_mm: null,
    precipitation_probability: j.daily.precipitation_probability_max?.[i] ?? null,
  }));
  return {
    provider: "openmeteo",
    current: {
      temperature_c: j.current?.temperature_2m ?? null,
      apparent_c: j.current?.apparent_temperature ?? null,
      wind_ms: j.current?.wind_speed_10m ?? null,
      symbol: WMO_TEXT[j.current?.weather_code] || "",
    },
    daily,
  };
}

/**
 * fetchWeather({ location, days, provider })
 *   provider: "auto" (default) | "metno" | "openmeteo"
 * Returns { success, provider, location, current, daily, text }
 */
async function fetchWeather({ location, days = 3, provider = "auto" } = {}) {
  const geo = await geocode(location);
  const n = Math.max(1, Math.min(Number(days) || 3, 7));
  const order = provider && provider !== "auto" ? [provider] : ["metno", "openmeteo"];
  let lastErr = null;
  for (const p of order) {
    try {
      if (p !== "metno" && p !== "openmeteo") throw new Error(`unknown weather provider: ${p}`);
      const ck = `wx:${p}:${geo.lat},${geo.lon}:${n}`;
      const out = await _cached(ck, 10 * 60 * 1000, () =>
        p === "metno" ? weatherMetNo(geo.lat, geo.lon, n) : weatherOpenMeteo(geo.lat, geo.lon, n),
      );
      return { success: true, location: geo, ...out, text: formatWeatherText(geo.name, out) };
    } catch (e) {
      lastErr = e;
      console.warn("[weather-news] provider " + p + " failed: " + (e && e.message ? e.message : e));
    }
  }
  return { success: false, error: String(lastErr && lastErr.message ? lastErr.message : lastErr) };
}

function formatWeatherText(place, out) {
  const lines = [`Weather — ${place}`];
  if (out.current && out.current.temperature_c != null) {
    lines.push(
      `Now: ${out.current.temperature_c}°C` +
        (out.current.wind_ms != null ? `, wind ${out.current.wind_ms} m/s` : "") +
        (out.current.symbol ? `, ${out.current.symbol}` : ""),
    );
  }
  for (const d of out.daily || []) {
    lines.push(`${d.date}: ${d.min_c ?? "?"}–${d.max_c ?? "?"}°C ${d.symbol || ""}`.trim());
  }
  return lines.join("\n");
}

// ── News (curated publisher RSS, no key) ───────────────────────────────────
const NEWS_FEEDS = [
  { id: "abc-au", name: "ABC News Australia", region: "au", url: "https://www.abc.net.au/news/feed/51120/rss.xml" },
  { id: "bbc-world", name: "BBC World", region: "global", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { id: "guardian-world", name: "The Guardian World", region: "global", url: "https://www.theguardian.com/world/rss" },
  {
    id: "nyt-world",
    name: "NYT World",
    region: "global",
    url: "https://rss.nytimes.com/services/xml/rss/nyt/World.xml",
  },
  { id: "aljazeera", name: "Al Jazeera", region: "global", url: "https://www.aljazeera.com/xml/rss/all.xml" },
];

function stripTags(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRss(xml, feed) {
  const items = [];
  const re = /<item\b[\s\S]*?<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const block = m[0];
    const pick = (tag) => {
      const mm = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
      return mm ? stripTags(mm[1]) : "";
    };
    const title = pick("title");
    if (!title) continue;
    items.push({
      title,
      link: pick("link"),
      summary: pick("description").slice(0, 240),
      published: pick("pubDate"),
      source: feed.name,
      feed: feed.id,
    });
  }
  return items;
}

/**
 * fetchNews({ topic, location, limit, feeds })
 *   topic    — free-text keywords; item must match at least one (empty = all)
 *   location — optional geo keywords (e.g. "Australia", "Sydney")
 * Returns { success, count, items: [{title, link, summary, published, source}], text }
 */
// [w1224b] The Capability tab offers keyed providers (NewsAPI / GNews). Before
// this, fetchNews ignored a provider pick entirely — the card said "NewsAPI"
// while data still came from the built-in RSS. Now: provider is honoured when
// a key exists, and any failure falls back to RSS (never a dead end).
function resolveNewsProvider(provider, apiKey) {
  const p = String(provider || "").toLowerCase();
  if ((p === "newsapi" || p === "gnews") && apiKey) return p;
  return "rss";
}

async function newsViaNewsApi(apiKey, { topic, location, limit }) {
  const q =
    [topic, location]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" ") || "world";
  const url =
    "https://newsapi.org/v2/everything?language=en&sortBy=publishedAt&pageSize=" +
    Math.max(1, Math.min(Number(limit) || 8, 30)) +
    "&q=" +
    encodeURIComponent(q) +
    "&apiKey=" +
    encodeURIComponent(apiKey);
  const j = await httpJson(url);
  if (j && j.status === "error") throw new Error("newsapi: " + (j.message || "error"));
  return ((j && j.articles) || [])
    .map((a) => ({
      title: a.title || "",
      link: a.url || "",
      summary: String(a.description || "").slice(0, 240),
      published: a.publishedAt || "",
      source: (a.source && a.source.name) || "NewsAPI",
      feed: "newsapi",
    }))
    .filter((it) => it.title);
}

async function newsViaGNews(apiKey, { topic, location, limit }) {
  const q =
    [topic, location]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" ") || "world";
  const url =
    "https://gnews.io/api/v4/search?lang=en&max=" +
    Math.max(1, Math.min(Number(limit) || 8, 30)) +
    "&q=" +
    encodeURIComponent(q) +
    "&token=" +
    encodeURIComponent(apiKey);
  const j = await httpJson(url);
  return ((j && j.articles) || [])
    .map((a) => ({
      title: a.title || "",
      link: a.url || "",
      summary: String(a.description || "").slice(0, 240),
      published: a.publishedAt || "",
      source: (a.source && a.source.name) || "GNews",
      feed: "gnews",
    }))
    .filter((it) => it.title);
}

async function _rssItems(feedIds) {
  const feeds = feedIds && feedIds.length ? NEWS_FEEDS.filter((f) => feedIds.includes(f.id)) : NEWS_FEEDS;
  const results = await Promise.all(
    feeds.map(async (f) => {
      try {
        const xml = await httpText(f.url, { accept: "application/rss+xml, application/xml, text/xml" });
        return parseRss(xml, f);
      } catch (e) {
        console.warn("[weather-news] feed " + f.id + " failed: " + e.message);
        return [];
      }
    }),
  );
  return results.flat();
}

async function fetchNews({ topic = "", location = "", limit = 8, feedIds, provider = "auto", apiKey = "" } = {}) {
  let used = resolveNewsProvider(provider, apiKey);
  let items = null;
  if (used !== "rss") {
    try {
      items = await _cached("news:" + used + ":" + topic + "|" + location + "|" + limit, 10 * 60 * 1000, () =>
        used === "newsapi"
          ? newsViaNewsApi(apiKey, { topic, location, limit })
          : newsViaGNews(apiKey, { topic, location, limit }),
      );
      if (!Array.isArray(items) || !items.length) throw new Error(used + " returned no articles");
    } catch (e) {
      console.warn(
        "[weather-news] news provider " + used + " failed, falling back to RSS: " + (e && e.message ? e.message : e),
      );
      items = null;
      used = "rss";
    }
  }
  if (!items) items = await _cached("news:rss", 10 * 60 * 1000, () => _rssItems(feedIds));
  const terms = String(topic || "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((w) => w.length > 2);
  const locTerms = String(location || "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((w) => w.length > 2);
  const hay = (it) => `${it.title} ${it.summary}`.toLowerCase();
  if (terms.length) items = items.filter((it) => terms.some((w) => hay(it).includes(w)));
  if (locTerms.length) {
    const locHits = items.filter((it) => locTerms.some((w) => hay(it).includes(w)));
    if (locHits.length) items = locHits;
  }
  const ts = (it) => {
    const t = Date.parse(it.published);
    return Number.isNaN(t) ? 0 : t;
  };
  items.sort((a, b) => ts(b) - ts(a));
  const n = Math.max(1, Math.min(Number(limit) || 8, 30));
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const key = it.title.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
    if (out.length >= n) break;
  }
  return {
    success: true,
    provider: used,
    count: out.length,
    items: out,
    text: formatNewsText(out),
  };
}

function formatNewsText(items) {
  if (!items.length) return "News — no matching headlines right now.";
  return [
    "News (newest first):",
    ...items.map(
      (it, i) => `${i + 1}. ${it.title} — ${it.source}${it.published ? " · " + it.published : ""}\n   ${it.link}`,
    ),
  ].join("\n");
}

module.exports = {
  fetchWeather,
  fetchNews,
  geocode,
  resolveNewsProvider,
  clearCache,
  parseRss,
  stripTags,
  NEWS_FEEDS,
  WMO_TEXT,
};
