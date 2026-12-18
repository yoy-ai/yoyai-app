/**
 * search-tiered.js — YOY Tiered Search Architecture
 *
 * ARCHITECTURE (matches image-gen key-scan pattern):
 *
 *   Tier 1 — User's saved API keys, scanned in preference order
 *     Each key that supports web search is tried in turn until one succeeds.
 *     Supported providers:
 *       • brave      — Brave Search API (dedicated search key)
 *       • perplexity — Sonar model (grounded search with citations)
 *       • openai     — current registry chat model + web_search (Responses API)
 *       • google /
 *         gemini     — Gemini + googleSearch grounding tool
 *       • zai / glm  — Z.AI search-prime standalone web_search API
 *       • xai / grok — Grok live web_search tool
 *       • serper     — Serper.dev Google SERP API
 *       • tavily     — Tavily search API
 *     If the user's dedicated web-search config (Skills → Web Search) has a
 *     provider set, that key is promoted to the front of the list.
 *
 *   Floor (always runs if Tier 1 fails or no keys configured)
 *     DDG HTML scrape + hidden Electron→Google run in parallel.
 *     This tier NEVER produces an error — empty = no internet, not a code bug.
 *
 *   Error
 *     Only emitted when Floor also returns nothing (= no internet connection).
 *     Message is contextual: distinguishes "no keys + floor empty" from
 *     "keys present but all failed + floor empty".
 *
 * DESIGN:
 *   ✅ Same scan-in-order pattern as image generation — no hardcoded priority
 *   ✅ DDG+Google is the unconditional permanent floor, never an error state
 *   ✅ Auto-detects which stored keys support web search — zero user setup
 *   ✅ Source tagged on every result (brave|perplexity|openai|gemini|google|zai|xai|serper|tavily|ddg)
 */

// ── Split provenance (AME Cycle 29, 2026-10-18) ─────────────────────────────
// Provider implementations + the HTTP-status log, key-health cache and fetch
// wrapper (original L37-632) now live verbatim in search-tiered-providers.js;
// this facade keeps every consumer contract unchanged.
const {
  _recordHttp,
  fetch,
  _isKeyCoolingDown,
  _coolKey,
  _authStatusFrom,
  _resetKeyHealth,
  _keyHealthSnapshot,
  serperSearch,
  metaSearch,
  logger,
  formatResults,
  mergeResults,
  searchBrave,
  searchPerplexity,
  searchOpenAI,
  searchGemini,
  searchAnthropic,
  searchQwen,
  searchDDG,
  searchGoogleElectron,
  searchZai,
  searchXai,
  searchOpenRouter,
  searchMoonshot,
  getHttpLog,
  resetHttpLog,
} = require("./search-tiered-providers");
// [2026-10-28 P0] The AME Cycle 29 split moved the provider bodies (and their
// sourceTrust / searchQuality imports) into search-tiered-providers.js, but the
// floor path below kept CALLING them. For any user with no saved search key —
// i.e. most real users — every web_search reached the floor and threw
// `ReferenceError: sourceTrust is not defined` instead of returning results.
// Key-holders never saw it because Tier 1 returns before the floor runs.
const sourceTrust = require("./source-trust");
const searchQuality = require("./search-quality");
// ══════════════════════════════════════════════════════════════════════════════
// MAIN DISPATCHER
// ══════════════════════════════════════════════════════════════════════════════

// ── Envelope owners (2026-11-18 single-owner collapse) ───────────────────────
// _tryApiKey was a 13-branch provider if-chain carrying five verbatim copies
// of the grounded-answer settle block (via the settleAnswer closure) plus one
// more inline under openrouter, and four copies of the plain-results envelope
// (sonarjs cognitive complexity 61). Each output form now has exactly one
// module-level owner; the registry below only supplies calls and labels.

/** Plain ranked-results envelope — brave / zai / serper / moonshot form. */
function _plainEnvelope(tier, results, query) {
  return {
    success: true,
    tier,
    results,
    message: formatResults(results, query),
    resultCount: results.length,
  };
}

/**
 * Single owner for the grounded-answer tiers (extracted 2026-11-13; hoisted to
 * module scope 2026-11-18). openai / gemini / anthropic / qwen / xai-grok used
 * it via the local closure and openrouter carried a sixth verbatim inline copy
 * — only the provider call, the fallback URL and the tier/source label
 * differed, so any change to the result contract had to be made six times.
 * Deliberately NOT folded in: tavily assembles its message from
 * msgParts and still ships the Sources list when answerText is empty, where
 * this form falls back to formatResults() — merging it would change output.
 */
function _settleAnswer(query, tier, source, fallbackUrl, r) {
  const results =
    r.results.length > 0
      ? r.results
      : [{ title: `Answer for "${query}"`, url: fallbackUrl, snippet: r.answerText.slice(0, 300), source }];
  const message = r.answerText
    ? `Search results for "${query}":\n\n${r.answerText}` +
      (r.results.length > 0
        ? "\n\nSources:\n" + r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}`).join("\n")
        : "")
    : formatResults(results, query);
  return { success: true, tier, results, message, resultCount: results.length };
}

/** Tavily envelope — msgParts form: ships Sources even when answerText is empty. */
function _tavilyEnvelope(r, query) {
  const results =
    r.results.length > 0
      ? r.results
      : [
          {
            title: 'Answer for "' + query + '"',
            url: "https://tavily.com",
            snippet: r.answerText.slice(0, 300),
            source: "tavily",
          },
        ];
  const msgParts = [];
  if (r.answerText) {
    msgParts.push('Search results for "' + query + '":\n\n' + r.answerText);
  }
  if (r.results.length > 0) {
    msgParts.push("\n\nSources:\n" + r.results.map((x, i) => i + 1 + ". " + x.title + "\n   " + x.url).join("\n"));
  }
  const message = msgParts.length > 0 ? msgParts.join("") : formatResults(results, query);
  return { success: true, tier: "tavily", results, message, resultCount: results.length };
}

/** Perplexity envelope — url-only Sources line, resultCount floors at 1. */
function _perplexityEnvelope(r) {
  const message =
    r.answerText +
    (r.results.length > 0 ? "\n\nSources:\n" + r.results.map((x, i) => `${i + 1}. ${x.url}`).join("\n") : "");
  return { success: true, tier: "perplexity", results: r.results, message, resultCount: r.results.length || 1 };
}

/**
 * Custom OpenAI-compatible search endpoint (extracted verbatim from _tryApiKey,
 * 2026-11-18). Allows users to route search through any OpenAI-compatible chat
 * API (e.g., a private Perplexity-compatible server, local LLM with web access).
 */
async function _searchCustomEndpoint(keyEntry, key, query) {
  try {
    const authHeader = keyEntry.authHeader || "Authorization";
    const authPrefix = keyEntry.authPrefix || "Bearer ";
    const resp = await fetch(keyEntry.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [authHeader]: authPrefix + key,
      },
      body: JSON.stringify({
        model: keyEntry.model || "default",
        messages: [
          {
            role: "user",
            content: `Search the web for: "${query}". Return a concise, factual summary of the top results.`,
          },
        ],
        stream: false,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content;
    if (!text) return null;
    return { success: true, tier: "custom", results: [], message: text, resultCount: 1 };
  } catch (e) {
    logger.debug("[Search] Custom provider failed:", e.message);
    return null;
  }
}

// ── Provider registry ────────────────────────────────────────────────────────
// The dispatch was a 13-branch if-chain over provider aliases (the CC-61
// source). It is now data: one entry per alias. Aliases are disjoint across
// providers, so lookup order cannot change behaviour. tieredSearch derives
// its supported-provider set from these keys — the old hand-maintained mirror
// once silently skipped zai/glm, xai/grok and tavily even though the handlers
// existed.
const _handlerBrave = async (keyEntry, query, count) => {
  const results = await searchBrave(query, keyEntry.key, count);
  return results ? _plainEnvelope("brave", results, query) : null;
};
const _handlerZai = async (keyEntry, query, count) => {
  const results = await searchZai(query, keyEntry.key, count, keyEntry);
  return results ? _plainEnvelope("zai", results, query) : null;
};
const _handlerXai = async (keyEntry, query, count) => {
  const r = await searchXai(query, keyEntry.key, count);
  return r ? _settleAnswer(query, "xai", "xai", "https://x.ai", r) : null;
};
const _handlerAnthropic = async (keyEntry, query, count) => {
  const r = await searchAnthropic(query, keyEntry.key, count);
  return r ? _settleAnswer(query, "anthropic", "anthropic", "https://claude.ai", r) : null;
};
const _handlerQwen = async (keyEntry, query, count) => {
  const r = await searchQwen(query, keyEntry.key, count, keyEntry);
  return r ? _settleAnswer(query, "qwen", "qwen", "https://www.alibabacloud.com/product/model-studio", r) : null;
};
const _handlerSerper = async (keyEntry, query, count) => {
  const { key } = keyEntry;
  const results = await serperSearch.searchSerper(query, key, count, _recordHttp);
  return results ? _plainEnvelope("serper", results, query) : null;
};
const _handlerTavily = async (keyEntry, query, count) => {
  const { key } = keyEntry;
  const r = await metaSearch.searchTavily(query, key, count, _recordHttp);
  return r ? _tavilyEnvelope(r, query) : null;
};
const _handlerPerplexity = async (keyEntry, query, count) => {
  const r = await searchPerplexity(query, keyEntry.key, count);
  return r ? _perplexityEnvelope(r) : null;
};
const _handlerOpenAI = async (keyEntry, query, count) => {
  const r = await searchOpenAI(query, keyEntry.key, count);
  return r ? _settleAnswer(query, "openai", "openai", "https://openai.com", r) : null;
};
const _handlerGemini = async (keyEntry, query, count) => {
  const r = await searchGemini(query, keyEntry.key, count);
  return r ? _settleAnswer(query, "gemini", "gemini", "https://google.com", r) : null;
};
const _handlerCustom = async (keyEntry, query) =>
  keyEntry.endpoint ? _searchCustomEndpoint(keyEntry, keyEntry.key, query) : null;
const _handlerOpenRouter = async (keyEntry, query, count) => {
  const r = await searchOpenRouter(query, keyEntry.key, count);
  return r ? _settleAnswer(query, "openrouter", "openrouter", "https://openrouter.ai", r) : null;
};
const _handlerMoonshot = async (keyEntry, query, count) => {
  const results = await searchMoonshot(query, keyEntry.key, count);
  return results ? _plainEnvelope("moonshot", results, query) : null;
};

const _PROVIDER_HANDLERS = new Map([
  ["brave", _handlerBrave],
  ["zai", _handlerZai],
  ["zai-coding", _handlerZai],
  ["glm", _handlerZai],
  ["xai", _handlerXai],
  ["x-ai", _handlerXai],
  ["grok", _handlerXai],
  ["anthropic", _handlerAnthropic],
  ["claude", _handlerAnthropic],
  ["qwen", _handlerQwen],
  ["dashscope", _handlerQwen],
  ["alibaba", _handlerQwen],
  ["serper", _handlerSerper],
  ["tavily", _handlerTavily],
  ["perplexity", _handlerPerplexity],
  ["openai", _handlerOpenAI],
  ["google", _handlerGemini],
  ["gemini", _handlerGemini],
  ["custom", _handlerCustom],
  ["openrouter", _handlerOpenRouter],
  ["moonshot", _handlerMoonshot],
  ["kimi", _handlerMoonshot],
]);

/**
 * Try one API key and return a standardised result object, or null if the
 * backend returned nothing usable.
 *
 * @param {{ provider: string, key: string }} keyEntry
 * @param {string} query
 * @param {number} count
 * @returns {Promise<{ success, tier, results, message, resultCount }|null>}
 */
async function _tryApiKey(keyEntry, query, count) {
  const handler = _PROVIDER_HANDLERS.get(keyEntry.provider);
  if (!handler) return null; // provider doesn't support web search
  return handler(keyEntry, query, count);
}


// ── tieredSearch stage owners (2026-11-19, row 234 CC-40 decomposition) ─────
// tieredSearch inlined all five stages (key-list build / Tier-1 key walk /
// floor fan-out + regional meta fallback / merge + same-host collapse /
// terminal error envelope) in one body — sonarjs cognitive complexity 40.
// Each stage now has a single owner; the orchestrator only sequences them.
// Strings, call order, early returns and envelopes are byte-identical.

/** Stage 1 — ordered key list: webSearchKeys array + legacy single-key compat. */
function _collectSearchKeys(options, legacyBraveKey) {
  const webSearchKeys = options?.webSearchKeys || [];

  // Legacy back-compat: if old callers pass braveKey / openAiKey, append them
  if (legacyBraveKey && !webSearchKeys.some((k) => k.provider === "brave")) {
    webSearchKeys.push({ provider: "brave", key: legacyBraveKey });
  }
  if (options?.openAiKey && !webSearchKeys.some((k) => k.provider === "openai")) {
    webSearchKeys.push({ provider: "openai", key: options.openAiKey });
  }
  return webSearchKeys;
}

/**
 * Stage 2 — Tier 1: the user's API keys, tried in preference order.
 * NOTE: derived from _PROVIDER_HANDLERS (single owner, 2026-11-18). The old
 * hand-maintained literal listed only brave/perplexity/openai/google/gemini/
 * custom/serper, silently skipping zai/glm, xai/grok and tavily even though
 * their handlers existed — deriving the set makes that drift impossible.
 */
async function _runTier1Keys(webSearchKeys, query, numResults) {
  const supportedProviders = new Set(_PROVIDER_HANDLERS.keys());
  for (const keyEntry of webSearchKeys) {
    if (!supportedProviders.has(keyEntry.provider)) continue;
    // #1 — skip keys parked for a recent 401/403/429 instead of re-trying them
    // on every query (dead keys used to cost latency on every single search).
    if (_isKeyCoolingDown(keyEntry.provider, keyEntry.key)) {
      logger.debug(`[Search] Skipping ${keyEntry.provider} — key parked (recent 401/429)`);
      continue;
    }
    logger.debug(`[Search] Trying ${keyEntry.provider} key…`);
    resetHttpLog();
    const result = await _tryApiKey(keyEntry, query, numResults);
    if (result) {
      logger.debug(`[Search] ${keyEntry.provider} returned ${result.resultCount} results`);
      return result;
    }
    const bad = _authStatusFrom(getHttpLog());
    if (bad) _coolKey(keyEntry.provider, keyEntry.key, bad);
    logger.debug(`[Search] ${keyEntry.provider} returned nothing — trying next key`);
  }

  if (webSearchKeys.length > 0) {
    logger.debug("[Search] All API keys failed or returned nothing — falling back to DDG+Google floor");
  }
  return null;
}

/**
 * Stage 3 — keyless floor: Google Electron + Brave HTML + DDG in parallel,
 * then the regional meta-search fallback and the scored/interleaved merge.
 * Returns the success envelope, or null when there is nothing to return.
 */
async function _runFloor(query, numResults, options) {
  // Brave HTML promoted from the 3rd-level meta fallback to the PRIMARY floor.
  // Live testing (2026-09-16) showed it returns real, high-quality results
  // (Reddit + Broadsheet for a Sydney query) while DDG Instant-Answer served ads.
  const [ddgResults, googleResults, braveResults] = await Promise.all([
    searchDDG(query, numResults),
    searchGoogleElectron(query, numResults),
    metaSearch.searchBraveHtml(query, numResults).catch(() => []),
  ]);

  if (ddgResults.length === 0 && googleResults.length === 0 && braveResults.length === 0) {
    logger.debug("[Search] Floor returned 0 results (DDG/Google/Brave: 0) — trying regional meta-search");

    // ── Meta-search fallback: Baidu (China), Yandex (Russia), Brave HTML ──
    // This activates when DDG and Google are both blocked (China, Russia, etc.)
    const metaResults = await metaSearch.searchMeta(query, numResults, { lang: options?.lang });
    if (metaResults.length > 0) {
      logger.debug("[Search] Meta-search returned " + metaResults.length + " results from " + metaResults[0].source);
      const region = metaResults[0].source.includes("baidu")
        ? "baidu"
        : metaResults[0].source.includes("yandex")
          ? "yandex"
          : "brave-html";
      const _metaScored = sourceTrust.scoreResults(metaResults, query);
      return {
        success: true,
        tier: region,
        results: _metaScored,
        message: formatResults(metaResults, query),
        resultCount: metaResults.length,
      };
    }
    logger.debug("[Search] Meta-search also returned 0 — possible no-internet");
  } else if (ddgResults.length === 0) {
    logger.debug("[Search] DDG returned 0 — using Google results only");
  } else if (googleResults.length === 0) {
    logger.debug("[Search] Google returned 0 — using DDG results only");
  }

  const merged = mergeResults(mergeResults(googleResults, braveResults, numResults), ddgResults, numResults);
  if (merged.length > 0) {
    const parts = [];
    if (googleResults.length > 0) parts.push("google");
    if (braveResults.length > 0) parts.push("brave");
    if (ddgResults.length > 0) parts.push("ddg");
    const tier = parts.length > 0 ? parts.join("+") : "ddg";
    const _mergedScored = sourceTrust.scoreResults(merged, query);
    // #4 — if one host dominates the top of the list, interleave it so the
    // model sees diverse evidence (pure reorder; never drops results).
    const collapsed = searchQuality.collapseSameHost(_mergedScored);
    if (collapsed.triggered) {
      logger.debug(
        `[Search] Same-host collapse triggered (dominant: ${collapsed.dominantHost}) — reordered for diversity`,
      );
    }
    const finalResults = collapsed.results;
    return {
      success: true,
      tier,
      results: finalResults,
      message: formatResults(finalResults, query),
      resultCount: finalResults.length,
    };
  }
  return null;
}

/** Stage 4 — terminal envelope, only reached when there is literally no internet. */
function _floorErrorEnvelope(webSearchKeys) {
  const keyHint =
    webSearchKeys.length === 0
      ? "No API keys configured and no internet — add a key in Settings → API Keys for offline-tolerant search."
      : "All configured API keys failed and internet appears unreachable — check your connection.";
  return { success: false, tier: "none", results: [], message: "", error: keyHint };
}

/**
 * Main search function — thin orchestrator over the four stage owners above.
 *
 * @param {string} query
 * @param {number} count — max results (default 5)
 * @param {string|null} _legacyBraveKey — kept for back-compat; prefer webSearchKeys
 * @param {object} options
 * @param {Array<{provider:string,key:string}>} [options.webSearchKeys] — ordered API keys to try
 * @param {string} [options.openAiKey] — legacy single-key compat
 */
async function tieredSearch(query, count = 5, _legacyBraveKey = null, options = {}) {
  if (!query) return { success: false, error: "No query provided", message: "" };

  const numResults = Math.min(10, Math.max(1, count));

  const webSearchKeys = _collectSearchKeys(options, _legacyBraveKey);
  const tier1 = await _runTier1Keys(webSearchKeys, query, numResults);
  if (tier1) return tier1;

  const floor = await _runFloor(query, numResults, options);
  if (floor) return floor;

  // ── Only reached when there is literally no internet ─────────────────────
  return _floorErrorEnvelope(webSearchKeys);
}


module.exports = {
  tieredSearch,
  // Test hooks (#1 provider health cache)
  _resetKeyHealth,
  _keyHealthSnapshot,
  _coolKey,
  _isKeyCoolingDown,
};
