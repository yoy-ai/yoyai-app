const logger = require("../runtime/logger.js");
/**
 * Serper.dev — Google Search API
 * Free tier: 2,500 queries/month per key (email sign-up). Paid tiers above.
 * Returns real Google results via JSON API.
 *
 * Usage: Add SERPER_API_KEY to YOY's API key config.
 * Without key: module loads but search() returns null (graceful skip).
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so vi.mock("node-fetch") still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));

// Simple query counter for free tier tracking
// [P0-search 2026-11-02] Cap RAISED + configurable. Serper's real free tier is
// 2,500 queries/MONTH; the old hard-coded 2500 cap self-disabled the module at
// 2500 LIFETIME queries. Monthly roll already fixed that, but 2500 is now just
// the smallest paid tier — default raised to 10,000/month (Boss directive:
// 「整高啲」). Override with SERPER_MONTHLY_LIMIT env var. Exhaustion stays SOFT:
// a 4xx from the API skips this provider via the D30 health cache — no hard wall.
let queryCount = 0;
const FREE_TIER_LIMIT = Math.max(1, parseInt(process.env.SERPER_MONTHLY_LIMIT || "10000", 10));
const WARN_THRESHOLD = 0.8; // Warn at 80% usage

// Serper's free tier is MONTHLY. The calendar roll keeps the counter honest
// across month boundaries (queryCount is per-process; restarts also reset it).
let _usageMonth = "";
let _warned = false;

function _monthKey() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

function _rollUsageMonth() {
  const m = _monthKey();
  if (_usageMonth !== m) {
    _usageMonth = m;
    queryCount = 0;
    _warned = false;
  }
}

/**
 * Search Google via Serper.dev API.
 * @param {string} query - Search query
 * @param {string} apiKey - Serper.dev API key
 * @param {number} [count=10] - Max results
 * @returns {Promise<Array<{title: string, url: string, snippet: string, source: string}>|null>}
 */
async function searchSerper(query, apiKey, count = 10, onHttp = null) {
  if (!apiKey) return null;

  _rollUsageMonth();
  queryCount++;
  if (!_warned && queryCount >= FREE_TIER_LIMIT * WARN_THRESHOLD) {
    _warned = true;
    console.warn(
      `[Search] Serper.dev usage: ${queryCount}/${FREE_TIER_LIMIT} (${Math.round((queryCount / FREE_TIER_LIMIT) * 100)}%) — approaching search quota limit`,
    );
  }
  if (queryCount >= FREE_TIER_LIMIT) {
    console.warn(`[Search] Serper.dev monthly quota reached (${queryCount}/${FREE_TIER_LIMIT}) — skipping`);
    return null;
  }

  try {
    const resp = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: query,
        num: count,
        gl: "us", // Country
        hl: "en", // Language
      }),
      signal: AbortSignal.timeout(10000),
    });

    // D30-F001: this module has its OWN local `fetch`, so its HTTP status never
    // reached search-tiered.js's provider health cache. Forward it via the
    // optional recorder so a 401/403/429 serper key IS parked (not retried on
    // every query). Telemetry must never break the search.
    if (typeof onHttp === "function" && resp && typeof resp.status === "number") {
      try {
        onHttp(resp.status);
      } catch (e) {
        // W1110-A96: telemetry must never break the search (catch stays), but a
        // broken recorder means 429/401 keys never get parked in the D30
        // health cache and retry on every query — leave a bounded trail so
        // that failure mode is findable. console.debug is NOT YOY_DEBUG-gated
        // (logger.debug is invisible in production — A94/A95 precedent),
        // bounded to e && e.message only.
        console.debug("[Search] Serper onHttp recorder failed:", e && e.message);
      }
    }

    if (!resp.ok) {
      logger.debug("[Search] Serper HTTP", resp.status, "— skipping");
      return null;
    }

    const data = await resp.json();
    const results = [];

    // Organic results
    for (const r of (data.organic || []).slice(0, count)) {
      results.push({
        title: r.title || "",
        url: r.link || "",
        snippet: r.snippet || "",
        source: "serper",
      });
    }

    // Knowledge graph (if present, add as first result)
    if (data.knowledgeGraph) {
      const kg = data.knowledgeGraph;
      results.unshift({
        title: kg.title || "Knowledge Graph",
        url: kg.descriptionLink || "",
        snippet: kg.description || "",
        source: "serper-kg",
      });
    }

    // Answer box (if present, add as first result)
    if (data.answerBox) {
      const ab = data.answerBox;
      results.unshift({
        title: ab.title || "Answer Box",
        url: ab.link || "",
        snippet: (ab.snippet || ab.answer || "") + (ab.title ? ` — ${ab.title}` : ""),
        source: "serper-answer",
      });
    }

    return results.length > 0 ? results : null;
  } catch (e) {
    logger.debug("[Search] Serper failed:", e.message);
    return null;
  }
}

/**
 * Get current usage stats.
 * @returns {{used: number, limit: number, percent: number}}
 */
function getUsage() {
  _rollUsageMonth();
  return { used: queryCount, limit: FREE_TIER_LIMIT, percent: Math.round((queryCount / FREE_TIER_LIMIT) * 100) };
}

module.exports = { searchSerper };
