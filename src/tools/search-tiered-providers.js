/**
 * search-tiered-providers.js — provider implementations + shared plumbing for
 * the tiered search architecture (split from search-tiered.js L37-632, AME
 * Cycle 29, byte-verbatim). Consumers require search-tiered.js (the facade);
 * this module is an internal collaborator, not a public entry.
 *
 * Contents: HTTP-status log (_httpLog/_recordHttp) + node-fetch wrapper
 * (telemetry), provider health cache (_keyHealth family, 10-min parking on
 * 401/403/429), UA utils, and the 10 provider implementations
 * (brave/perplexity/openai/gemini/anthropic/qwen/ddg/google-electron/zai/xai)
 * plus merge/format helpers. getHttpLog/resetHttpLog expose the log state to
 * the facade (per-attempt re-arm + classification read).
 */
// ── HTTP status capture — feeds the provider health cache (#1) ───────────────
// Every fetch records its response status so _tryApiKey can tell WHY a key
// produced nothing (401/403 = bad key, 429 = rate-limited) instead of treating
// all failures as "no results".
let _httpLog = [];
function _recordHttp(status) {
  _httpLog.push(status);
  if (_httpLog.length > 25) _httpLog.shift();
}
const fetch = async (...args) => {
  const mod = await import("node-fetch");
  const f = mod.default;
  // 2026-10-25 fleet crash (HugoDay 06:43 uncaughtException AbortError, stack:
  // abort()→reject from a 15s AbortSignal.timeout): the rejection escaped every
  // caller try/catch and killed the agent mid web_search. Attach an observer at
  // the source so the promise is always marked handled; `await p` below still
  // rejects into the caller's catch — cascade semantics unchanged, no swallow
  // (YOY_DEBUG log only).
  const p = f(...args);
  p.catch((e) => {
    if (process.env.YOY_DEBUG) console.warn("[Search] fetch rejected:", e && e.message);
  });
  const resp = await p;
  // Second fatal vector: node-fetch's abort listener emits 'error' on the
  // response body — if the body has zero error listeners (e.g. non-ok response
  // discarded via `continue`, or json() already finished and detached), an
  // EventEmitter 'error' with no listener is thrown process-fatal. Pre-attach
  // an observer so a late abort can't kill the agent this way either.
  try {
    if (resp && resp.body && typeof resp.body.on === "function") {
      resp.body.on("error", (e) => {
        if (process.env.YOY_DEBUG) console.warn("[Search] response body error:", e && e.message);
      });
    }
  } catch (attachErr) {
    if (process.env.YOY_DEBUG) console.warn("[Search] body-guard attach failed:", attachErr && attachErr.message);
  }
  try {
    if (resp && typeof resp.status === "number") _recordHttp(resp.status);
  } catch (e) {
    // best-effort: HTTP telemetry must never break a request — status probe is optional
    if (process.env.YOY_DEBUG) console.warn("[Search] status record skipped:", e && e.message);
  }
  return resp;
};

// ── POST+JSON+auth single owner ─────────────────────────────────────────────
// Before: every provider hand-copied the same 4-field fetch option object
// (method POST / JSON content-type / Bearer auth / timeout), so a change to
// the auth header had to be made in six places at once. One owner now.
const _postJson = (url, apiKey, payload, timeoutMs) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

// ── #1 Provider health cache ─────────────────────────────────────────────────
// A key that returns 401/403 (bad/expired) or 429 (rate-limited) is parked for
// 10 minutes instead of being re-tried on every single query. Live evidence:
// dead keys were retried on every search, and Brave HTML returned 429 on
// back-to-back fires — both wasted latency on every request.
const _keyHealth = new Map(); // id -> { until, reason }
const HEALTH_COOLDOWN_MS = 10 * 60 * 1000;
function _keyId(provider, key) {
  return `${provider}:${String(key || "").slice(-8)}`;
}
function _isKeyCoolingDown(provider, key) {
  const id = _keyId(provider, key);
  const h = _keyHealth.get(id);
  if (!h) return false;
  if (h.until <= Date.now()) {
    _keyHealth.delete(id);
    return false;
  }
  return true;
}
function _coolKey(provider, key, reason) {
  _keyHealth.set(_keyId(provider, key), { until: Date.now() + HEALTH_COOLDOWN_MS, reason });
  logger.debug(`[Search] ${provider} parked 10m — HTTP ${reason}`);
}
function _authStatusFrom(log = []) {
  return log.find((s) => s === 401 || s === 403 || s === 429) || null;
}
/** Test hooks. */
function _resetKeyHealth() {
  _keyHealth.clear();
}
function _keyHealthSnapshot() {
  return Array.from(_keyHealth.entries()).map(([id, v]) => ({ id, until: v.until, reason: v.reason }));
}

const serperSearch = require("./serper-search");
const metaSearch = require("./meta-search");
const sourceTrust = require("./source-trust");
const searchQuality = require("./search-quality");
const logger = require("../runtime/logger.js");

// ── Registry-verified search model resolution ────────────────────────────────
// WHY THIS EXISTS (verified 2026-11-07): every search backend used to pick its
// model as `getDefaultChatModel()?.modelId || "<hardcoded string>"`. The global
// default chat model belongs to whichever vendor the user routed chat to, so a
// user running GLM for chat would POST `model: "glm-5.3"` to api.openai.com /
// generativelanguage.googleapis.com — a hard 400 that is invisible: the caller
// just sees "no results" and falls through to the floor. Gemini/Anthropic/xAI/
// Qwen guarded this with a regex on the model name; OpenAI had NO guard at all.
//
// Resolution order:
//   1. the user's default chat model — but only if it belongs to THIS provider
//      and the registry does not mark it web-search-incapable;
//   2. otherwise the cheapest registry model of this provider flagged
//      capabilities.webSearch === true (search proxying does not need a
//      flagship model, and cheap = fast + low blast radius on the user's bill);
//   3. otherwise the caller's static fallback (last resort only).
const PROVIDER_MODEL_ALIAS = {
  gemini: "google",
  claude: "anthropic",
  grok: "xai",
  glm: "zai",
  dashscope: "qwen",
  alibaba: "qwen",
  "x-ai": "xai",
};
function _canonProvider(provider) {
  return PROVIDER_MODEL_ALIAS[provider] || provider;
}
function _resolveSearchModel(provider, fallback) {
  const canon = _canonProvider(provider);
  try {
    const rl = require("../ai/registry-loader");
    const d = typeof rl.getDefaultChatModel === "function" ? rl.getDefaultChatModel() : null;
    if (d && d.provider === canon && d.modelId && d.capabilities?.webSearch === true) return d.modelId;
    const models = (typeof rl.getModelsByProvider === "function" && rl.getModelsByProvider(canon)) || [];
    const usable = models.filter((m) => m.capabilities?.webSearch === true && m.chatRole);
    if (usable.length > 0) {
      // [2026-11-08 P1] Quality floor: a web-search answer is only as good as the
      // model that synthesises it, and nano/lite tiers hallucinate citation
      // snippets. Rank cost-first among NON-lite models; only fall back to a lite
      // model when it is the provider's sole web-search-capable entry.
      const solid = usable.filter((m) => !/nano|lite/i.test(String(m.modelId || "")));
      const pool = solid.length > 0 ? solid : usable;
      const cheapest = pool.slice().sort((a, b) => (a.costIn ?? 999) - (b.costIn ?? 999))[0];
      if (cheapest?.modelId) return cheapest.modelId;
    }
  } catch (e) {
    logger.debug("[Search] model resolve failed for", provider, ":", e.message);
  }
  return fallback;
}

// ── User agents pool ──────────────────────────────────────────────────────────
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
function jitter(base = 300, spread = 400) {
  return base + Math.floor(Math.random() * spread);
}

// ── URL normaliser (deduplication) ───────────────────────────────────────────
function normaliseUrl(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/$/, "").toLowerCase();
  } catch (e) {
    return url.toLowerCase();
  }
}

// ── Result merger / deduplicator ─────────────────────────────────────────────
function mergeResults(primary = [], secondary = [], limit = 10) {
  const seen = new Set();
  const merged = [];
  const addResult = (r) => {
    if (searchQuality.isJunkResult(r)) return; // drop ad redirects / portal homepages / empty titles
    const key = normaliseUrl(r.url);
    if (!seen.has(key) && r.url && r.url.startsWith("http")) {
      seen.add(key);
      merged.push(r);
    }
  };
  const maxLen = Math.max(primary.length, secondary.length);
  for (let i = 0; i < maxLen && merged.length < limit; i++) {
    if (i < primary.length) addResult(primary[i]);
    if (i < secondary.length) addResult(secondary[i]);
  }
  return merged.slice(0, limit);
}

// ── Format results for AI consumption ────────────────────────────────────────
function formatResults(results, query) {
  if (!results || results.length === 0) return null;
  // Wave 2 F5: annotate with trust tier + date + stale-risk BEFORE formatting
  const scored = sourceTrust.scoreResults(results, query);
  const formatted = scored
    .map(
      (r, i) =>
        `${i + 1}. **${r.title}**\n   ${r.url}${sourceTrust.trustTag(r)}${r.snippet ? `\n   ${r.snippet}` : ""}`,
    )
    .join("\n\n");
  let msg = `Search results for "${query}":\n\n${formatted}`;
  // Wave 2 F3-lite: time-sensitive queries get inline verification discipline
  msg += sourceTrust.formatWarning(query, scored);
  return msg;
}

// ══════════════════════════════════════════════════════════════════════════════
// API KEY BACKENDS (Tier 1)
// ══════════════════════════════════════════════════════════════════════════════

// ── Brave Search API ──────────────────────────────────────────────────────────
async function searchBrave(query, apiKey, count = 10) {
  try {
    await searchQuality.throttleBrave(); // #2 — never fire Brave closer than ~1s apart
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
    const resp = await fetch(url, {
      headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      logger.debug("[Search] Brave HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const results = (data.web?.results || [])
      .slice(0, count)
      .map((r) => ({ title: r.title || "", url: r.url, snippet: r.description || "", source: "brave" }));
    return results.length > 0 ? results : null;
  } catch (e) {
    logger.debug("[Search] Brave failed:", e.message);
    return null;
  }
}

// ── Perplexity Sonar ──────────────────────────────────────────────────────────
async function searchPerplexity(query, apiKey, count = 10) {
  try {
    const resp = await _postJson("https://api.perplexity.ai/chat/completions", apiKey, {
      model: _resolveSearchModel("perplexity", "sonar"),
      messages: [{ role: "user", content: query }],
      stream: false,
    }, 15000);
    if (!resp.ok) {
      logger.debug("[Search] Perplexity HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content;
    const sources = (data.citations || []).slice(0, count);
    if (!text) return null;
    return {
      answerText: text,
      results: sources.map((url, i) => ({ title: `Source ${i + 1}`, url, snippet: "", source: "perplexity" })),
    };
  } catch (e) {
    logger.debug("[Search] Perplexity failed:", e.message);
    return null;
  }
}

// ── OpenAI Responses API + web_search (GA) ───────────────────────────────────
async function searchOpenAI(query, apiKey, count = 10) {
  try {
    const resp = await _postJson("https://api.openai.com/v1/responses", apiKey, {
      model: _resolveSearchModel("openai", "gpt-5.4"),
      tools: [{ type: "web_search" }], // 2026-11-08: GA tool per developers.openai.com (web_search_preview is legacy)
      input: query,
      max_output_tokens: 800,
    }, 25000);
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      logger.debug("[Search] OpenAI HTTP", resp.status, "—", err?.error?.message?.slice(0, 80) || "unknown");
      return null;
    }
    const data = await resp.json();
    const msgOutput = (data.output || []).find((o) => o.type === "message");
    const textContent = (msgOutput?.content || []).find((c) => c.type === "output_text");
    if (!textContent) return null;

    const answerText = textContent.text || "";
    const annotations = (textContent.annotations || []).filter((a) => a.type === "url_citation" && a.url);
    const results = annotations.slice(0, count).map((a) => ({
      title: a.title || a.url,
      url: a.url,
      snippet: answerText
        .substring(a.start_index, Math.min(a.end_index, a.start_index + 200))
        .replace(/\*\*/g, "")
        .trim(),
      source: "openai",
    }));
    return { answerText, results };
  } catch (e) {
    logger.debug("[Search] OpenAI failed:", e.message);
    return null;
  }
}

// ── Google Gemini + googleSearch grounding ────────────────────────────────────
async function searchGemini(query, apiKey, count = 10) {
  try {
    // Grounding works on any current Gemini; keep it on the registry default when
    // that default is a Gemini model, otherwise a current fallback.
    // [2026-11-08 P1] Registry-verified: the old `/^gemini/` regex accepted any
    // Gemini chat model even when it was not grounding-capable. Resolve through
    // the registry so search always lands on a model flagged webSearch === true.
    const _gm = _resolveSearchModel("google", "gemini-3.5-flash");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${_gm}:generateContent?key=${apiKey}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tools: [{ googleSearch: {} }],
        contents: [{ role: "user", parts: [{ text: query }] }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) {
      logger.debug("[Search] Gemini HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const candidate = data.candidates?.[0];
    const answerText = candidate?.content?.parts?.[0]?.text || "";
    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const results = chunks
      .slice(0, count)
      .map((c) => ({
        title: c.web?.title || c.web?.uri || "",
        url: c.web?.uri || "",
        snippet: "",
        source: "gemini",
      }))
      .filter((r) => r.url.startsWith("http"));
    if (!answerText && results.length === 0) return null;
    return { answerText, results };
  } catch (e) {
    logger.debug("[Search] Gemini failed:", e.message);
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// FLOOR BACKENDS (always-available, no API key)
// ══════════════════════════════════════════════════════════════════════════════

// ── Anthropic Claude — server-side web_search tool ───────────────────────────
// Docs: https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
// 2026-11-08 check: web_search_20250305 remains current for basic search;
// web_search_20260318 adds dynamic filtering (not needed for our usage).
// The search runs server-side on the user's own Anthropic key, so the same chat
// key powers search with no extra setup.
async function searchAnthropic(query, apiKey, count = 10) {
  try {
    // [2026-11-08 P1] Registry-verified model (see _resolveSearchModel).
    const model = _resolveSearchModel("anthropic", "claude-sonnet-5");
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        messages: [{ role: "user", content: query }],
        tools: [
          { type: "web_search_20250305", name: "web_search", max_uses: Math.min(5, Math.max(1, Math.ceil(count / 2))) },
        ],
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!resp.ok) {
      logger.debug("[Search] Anthropic HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const blocks = Array.isArray(data.content) ? data.content : [];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text || "")
      .join("\n")
      .trim();
    const seen = new Set();
    const results = [];
    for (const b of blocks) {
      for (const c of b.citations || []) {
        if (!c.url || seen.has(c.url)) continue;
        seen.add(c.url);
        results.push({
          title: c.title || c.url,
          url: c.url,
          snippet: (c.cited_text || "").slice(0, 300),
          source: "anthropic",
        });
      }
    }
    if (!text && results.length === 0) return null;
    return { answerText: text, results: results.slice(0, count) };
  } catch (e) {
    logger.debug("[Search] Anthropic failed:", e.message);
    return null;
  }
}

// ── Qwen / DashScope — enable_search grounding on the chat endpoint ──────────
// Docs: DashScope compatible-mode chat completions accepts enable_search:true.
async function searchQwen(query, apiKey, count = 10, entry = null) {
  try {
    // [2026-11-08 P1 fix] Honour the user's saved DashScope endpoint. The old
    // code hardcoded the international endpoint, silently ignoring China-region
    // / custom workspace baseURLs saved with the key (Boss directive: every
    // saved key's provider endpoint config must be used as-is).
    const ep = (() => {
      const saved = String(entry?.endpoint || "").trim();
      if (!/^https?:\/\//.test(saved)) {
        return "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions";
      }
      const base = saved.replace(/\/+$/, "");
      if (base.endsWith("/chat/completions")) return base;
      if (base.includes("/compatible-mode")) return base + "/chat/completions";
      return base + "/compatible-mode/v1/chat/completions";
    })();
    logger.debug("[Search] Qwen endpoint:", ep);
    // [2026-11-08 P1] Registry-verified model (see _resolveSearchModel).
    const model = _resolveSearchModel("qwen", "qwen3.8-max");
    const resp = await _postJson(ep, apiKey, {
      model,
      messages: [{ role: "user", content: query }],
      enable_search: true,
      search_options: { forced_search: true, enable_source: true },
      max_tokens: 1024,
      stream: false,
    }, 30000);
    if (!resp.ok) {
      logger.debug("[Search] Qwen HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content;
    if (!text) return null;
    const results = [];
    const seen = new Set();
    for (const item of data.choices?.[0]?.message?.annotations || []) {
      const url = item.url || item?.source?.url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      results.push({
        title: item.title || item?.source?.title || url,
        url,
        snippet: (item.summary || "").slice(0, 300),
        source: "qwen",
      });
    }
    return { answerText: String(text), results };
  } catch (e) {
    logger.debug("[Search] Qwen failed:", e.message);
    return null;
  }
}

// ── DuckDuckGo HTML scrape ────────────────────────────────────────────────────
function ddgInstantResults(data, query, count) {
  const results = [];
  if (data.AbstractText && data.AbstractURL) {
    results.push({
      title: data.Heading || query,
      url: data.AbstractURL,
      snippet: data.AbstractText,
      source: "ddg",
    });
  }
  for (const t of (data.RelatedTopics || []).filter((t) => t.Text && t.FirstURL)) {
    results.push({
      title: t.Text.split(" - ")[0] || t.Text.substring(0, 60),
      url: t.FirstURL,
      snippet: t.Text,
      source: "ddg",
    });
    if (results.length >= count) break;
  }
  return results;
}

function ddgDecodeHref(rawHref) {
  let url = rawHref;
  try {
    const uddgMatch = rawHref.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) url = decodeURIComponent(uddgMatch[1]);
    else if (!rawHref.startsWith("http")) url = "https:" + rawHref;
  } catch (_) {
    // safe to ignore: uddg decode failure — keep rawHref as the URL
    if (process.env.YOY_DEBUG) console.warn("[Search] uddg decode failed:", _?.message);
  }
  return url;
}

function ddgHtmlResults(html, count) {
  const resultRe = /<a rel="nofollow" class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  const results = [];
  let m;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = resultRe.exec(html)) !== null && results.length < count) {
    const rawHref = m[1].replace(/&amp;/g, "&");
    const title = m[2]
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&#x27;/g, "'")
      .trim();
    if (!title) continue;
    const url = ddgDecodeHref(rawHref);
    if (url?.startsWith("http")) results.push({ title, url, snippet: "", source: "ddg" });
  }
  let s;
  let si = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((s = snippetRe.exec(html)) !== null && si < results.length) {
    results[si].snippet = s[1]
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .trim();
    si++;
  }
  return results;
}

async function searchDDG(query, count = 10) {
  // Try DDG Instant Answer API first (fast, structured)
  try {
    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    const resp = await fetch(ddgUrl, { headers: { "User-Agent": randomUA() }, signal: AbortSignal.timeout(8000) });
    if (resp.ok) {
      const results = ddgInstantResults(await resp.json(), query, count);
      if (results.length >= 2) return results;
    }
  } catch (e) {
    // expected: DDG API may fail or return <2 results — fall through to HTML scrape fallback
    if (process.env.YOY_DEBUG) console.warn("[Search] DDG instant-answer failed:", e && e.message);
  }

  // DDG HTML scrape (more results, slightly slower)
  try {
    await delay(jitter(100, 200));
    const htmlResp = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { "User-Agent": randomUA(), "Accept-Language": "en-US,en;q=0.9", Accept: "text/html" },
      signal: AbortSignal.timeout(12000),
    });
    if (!htmlResp.ok) {
      logger.debug("[Search] DDG HTML HTTP", htmlResp.status);
      return [];
    }
    const results = ddgHtmlResults(await htmlResp.text(), count);
    if (results.length === 0) logger.debug("[Search] DDG HTML returned 0 results (rate-limit or parse miss)");
    return results;
  } catch (e) {
    logger.debug("[Search] DDG HTML failed:", e.message);
    return [];
  }
}

// ── Google via hidden Electron BrowserWindow ─────────────────────────────────
async function searchGoogleElectron(query, count = 10) {
  let win = null;
  try {
    const { BrowserWindow } = require("electron");
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: { nodeIntegration: false, contextIsolation: true, javascript: true },
    });
    await win.webContents.session.setUserAgent(randomUA());
    await delay(jitter(200, 500));

    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=${Math.min(count, 10)}&hl=en`;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Google load timeout")), 15000);
      win.webContents.once("did-finish-load", () => {
        clearTimeout(timeout);
        resolve();
      });
      win.webContents.once("did-fail-load", (_, errCode, errDesc) => {
        clearTimeout(timeout);
        reject(new Error(`Google load failed: ${errDesc}`));
      });
      win.loadURL(searchUrl);
    });
    await delay(jitter(300, 500));

    const pageTitle = await win.webContents.executeJavaScript("document.title");
    if (/unusual traffic|captcha|verify|blocked|access denied/i.test(pageTitle)) {
      logger.debug("[Search] Google blocked (CAPTCHA). Skipping Google tier.");
      win.destroy();
      win = null;
      return [];
    }

    const results = await win.webContents.executeJavaScript(`
      (() => {
        const items = []; const seen = new Set();
        const containers = document.querySelectorAll('div.g, div.tF2Cxc, div[data-hveid] > div > div');
        containers.forEach(el => {
          const titleEl   = el.querySelector('h3');
          const linkEl    = el.querySelector('a[href]');
          const snippetEl = el.querySelector('.VwiC3b, .s3v9rd, .IsZvec, [data-sncf="1"], .lEBKkf');
          if (titleEl && linkEl && linkEl.href) {
            const url = linkEl.href;
            if (!url.startsWith('http') || seen.has(url)) return;
            if (url.includes('google.com/') && !url.includes('webcache')) return;
            seen.add(url);
            items.push({ title: titleEl.innerText.trim(), url, snippet: snippetEl ? snippetEl.innerText.trim() : '', source: 'google' });
          }
        });
        if (items.length === 0) {
          document.querySelectorAll('h3').forEach(h3 => {
            const link = h3.closest('a') || h3.querySelector('a') || h3.parentElement?.querySelector('a');
            if (link && link.href && link.href.startsWith('http') && !link.href.includes('google.com/')) {
              const url = link.href;
              if (!seen.has(url)) { seen.add(url); items.push({ title: h3.innerText.trim(), url, snippet: '', source: 'google' }); }
            }
          });
        }
        return items.slice(0, ${count});
      })()
    `);
    win.destroy();
    win = null;
    return Array.isArray(results) ? results : [];
  } catch (e) {
    logger.debug("[Search] Google/Electron failed:", e.message);
    if (win) {
      try {
        win.destroy();
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
      win = null;
    }
    return [];
  }
}

// ── Z.AI / GLM web_search (search-prime engine) ──────────────────────────────
// Docs: POST https://api.z.ai/api/paas/v4/web_search  (standalone search API)
// Coding-plan keys are scoped to /api/coding/paas/v4 — try that base as fallback.
// Response: { search_result: [{ title, content, link, media, publish_date }] }
async function searchZai(query, apiKey, count = 10, entry = null) {
  // [2026-11-08 P0 fix] Coding-plan keys are scoped to /api/coding/paas/v4.
  // The old fixed order tried STANDARD first even for zai-coding keys, so
  // every coding-plan search burned a doomed request before succeeding.
  // Route by the key's actual provider: coding-first for zai-coding.
  const STANDARD = "https://api.z.ai/api/paas/v4/web_search";
  const CODING = "https://api.z.ai/api/coding/paas/v4/web_search";
  const savedEp = String(entry?.endpoint || "").trim();
  const endpoints =
    String(entry?.provider || "") === "zai-coding"
      ? [CODING, STANDARD]
      : savedEp.includes("/coding/")
        ? [savedEp, STANDARD]
        : [STANDARD, CODING];
  for (const ep of endpoints) {
    try {
      const resp = await _postJson(ep, apiKey, {
        search_engine: "search-prime",
        search_query: query,
        count: Math.min(50, Math.max(1, count)),
      }, 15000);
      if (!resp.ok) {
        logger.debug("[Search] Z.AI HTTP", resp.status, "at", ep, "— skipping");
        continue;
      }
      const data = await resp.json();
      const rows = data.search_result || data.data || [];
      const results = rows
        .slice(0, count)
        .map((r) => ({
          title: r.title || r.link || "",
          url: r.link || r.url || "",
          snippet: (r.content || r.snippet || "").slice(0, 300),
          date: r.publish_date || undefined,
          source: "zai",
        }))
        .filter((r) => r.url);
      if (results.length > 0) return results;
    } catch (e) {
      logger.debug("[Search] Z.AI failed at", ep, ":", e.message);
    }
  }
  return null;
}

// ── xAI / Grok Live Search (Responses-style web_search tool) ─────────────────
// Docs: tools: [{ type: "web_search" }] on the xAI chat/responses API.
async function searchXai(query, apiKey, count = 10) {
  try {
    // 2026-11-08 aligned with current xAI docs (docs.x.ai/developers/tools/web-search):
    // live web search ships on the Responses API (/v1/responses + tools:[{type:"web_search"}]);
    // Chat Completions is legacy/deprecated and the old fallback model was retired 2026-05-15.
    // Must be a grok model: the global default chat model may belong to another
    // provider (e.g. OpenAI) and xAI rejects it. Current flagship fallback: grok-4.7.
    // [2026-11-08 P0] grok-4.7 exists in the registry but is NOT flagged
    // capabilities.webSearch, so POSTing tools:[{type:"web_search"}] to it is a
    // hard 400 and every xAI search silently fell through to the floor. Resolve
    // through the registry (grok-4.6 is the current webSearch-capable flagship)
    // instead of hardcoding a name that has no search capability.
    const model = _resolveSearchModel("xai", "grok-4.6");
    const resp = await _postJson("https://api.x.ai/v1/responses", apiKey, {
      model,
      input: [{ role: "user", content: query }],
      tools: [{ type: "web_search" }],
      stream: false,
    }, 25000);
    if (!resp.ok) {
      logger.debug("[Search] xAI HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    // Responses API shape: output[] -> message -> content[] -> output_text (+annotations)
    const msgOutput = (data.output || []).find((o) => o.type === "message");
    const textContent = (msgOutput?.content || []).find((c) => c.type === "output_text");
    const text = textContent?.text || "";
    // Inline citations (annotations.url_citation: url+title) + top-level `citations`
    // ("All Citations" URL list, returned by default) — per docs.x.ai/developers/tools/citations.
    const seen = new Set();
    const results = [];
    for (const a of (textContent?.annotations || []).filter((x) => x.type === "url_citation" && x.url)) {
      if (seen.has(a.url)) continue;
      seen.add(a.url);
      results.push({ title: a.title || `Source ${results.length + 1}`, url: a.url, snippet: "", source: "xai" });
    }
    for (const c of data.citations || []) {
      if (results.length >= count) break;
      const url = typeof c === "string" ? c : c?.url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      results.push({
        title: (typeof c === "object" && c?.title) || `Source ${results.length + 1}`,
        url,
        snippet: "",
        source: "xai",
      });
    }
    if (!text && results.length === 0) return null;
    return { answerText: text, results: results.slice(0, count) };
  } catch (e) {
    logger.debug("[Search] xAI failed:", e.message);
    return null;
  }
}

// ── OpenRouter — model-agnostic web plugin ───────────────────────────────────
// Docs: https://openrouter.ai/docs/guides/features/plugins/web-search
// POST /api/v1/chat/completions with plugins:[{id:"web"}] (equivalent to the
// ":online" model suffix). NOTE the annotation payload is NESTED under
// url_citation — { type:"url_citation", url_citation:{ url, title, content } } —
// which differs from OpenAI's flat shape. Reading .url off the annotation
// entry itself returns undefined and silently drops every citation.
async function searchOpenRouter(query, apiKey, count = 10) {
  try {
    const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "https://yoyai.io",
        "X-Title": "YOY",
      },
      body: JSON.stringify({
        model: "openrouter/auto",
        messages: [{ role: "user", content: query }],
        plugins: [{ id: "web", max_results: Math.min(10, Math.max(1, count)) }],
        stream: false,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!resp.ok) {
      logger.debug("[Search] OpenRouter HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const msg = data.choices?.[0]?.message || {};
    const answerText = msg.content || "";
    const anns = Array.isArray(msg.annotations) ? msg.annotations : Array.isArray(msg.citations) ? msg.citations : [];
    const seen = new Set();
    const results = [];
    for (const a of anns) {
      const c = a && a.url_citation ? a.url_citation : a; // nested (current) or flat/string (legacy)
      const url = typeof c === "string" ? c : c && c.url;
      if (!url || !String(url).startsWith("http") || seen.has(url)) continue;
      seen.add(url);
      results.push({
        title: (typeof c === "object" && c.title) || url,
        url,
        snippet: (typeof c === "object" && c.content ? String(c.content) : "").slice(0, 300),
        source: "openrouter",
      });
      if (results.length >= count) break;
    }
    if (!answerText && results.length === 0) return null;
    return { answerText, results };
  } catch (e) {
    logger.debug("[Search] OpenRouter failed:", e.message);
    return null;
  }
}

// ── Moonshot / Kimi — standalone web search ──────────────────────────────────
// Docs: https://platform.kimi.ai/docs/api/tools-search
// POST /v1/tools/search { text_query, limit, timeout_seconds }
//   -> { search_results:[{ title, url, snippet, text, date, site_name }] }
// The legacy chat-completions builtin tool ($web_search / type:"builtin_function")
// was deprecated 2026-10-20 and a chat-tool implementation now returns
// ungrounded/fabricated answers — this standalone endpoint is the supported path.
async function searchMoonshot(query, apiKey, count = 10) {
  try {
    const resp = await _postJson("https://api.moonshot.ai/v1/tools/search", apiKey, {
      text_query: query,
      limit: Math.min(20, Math.max(1, count)),
      timeout_seconds: 15,
    }, 25000);
    if (!resp.ok) {
      logger.debug("[Search] Moonshot HTTP", resp.status, "— skipping");
      return null;
    }
    const data = await resp.json();
    const rows = Array.isArray(data.search_results) ? data.search_results : [];
    const results = rows
      .slice(0, count)
      .map((r) => ({
        title: r.title || r.url || "",
        url: r.url || "",
        snippet: String(r.snippet || r.text || "").slice(0, 300),
        date: r.date || undefined,
        source: "moonshot",
      }))
      .filter((r) => r.url.startsWith("http"));
    return results.length > 0 ? results : null;
  } catch (e) {
    logger.debug("[Search] Moonshot failed:", e.message);
    return null;
  }
}

// ── Accessors for the shared HTTP-status log (#1 health cache) ────────────────
// search-tiered.js (dispatcher facade) re-arms the log per key attempt and
// reads it back to classify 401/403/429. Kept beside the state they own.
function getHttpLog() {
  return _httpLog;
}
function resetHttpLog() {
  _httpLog = [];
}

module.exports = {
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
  _resolveSearchModel,
  getHttpLog,
  resetHttpLog,
};
