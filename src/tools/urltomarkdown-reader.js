/**
 * urltomarkdown-reader.js — Free URL-to-Markdown fetcher (replaces Jina Reader)
 *
 * History: Jina Reader (r.jina.ai) free tier now returns 403 for
 * unauthenticated callers (verified live 2026-11-08, Fay) — retired.
 * Replacement: urltomarkdown (https://urltomarkdown.herokuapp.com) —
 * open-source, no API key, live-verified 2026-11-08 (HTTP 200 markdown).
 *
 * Contract identical to the old jina-reader.js so downstream callers and the
 * P3-164 test stubs keep working unchanged:
 *   fetch(url, { maxChars }) → { success, content, title, via } | { success:false, error }
 *
 * Chain (outside China): urltomarkdown → direct fetch.
 * In China: direct first (service may be unreachable), reader as backup.
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so module patching in tests still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));
const U2MD_BASE = "https://urltomarkdown.herokuapp.com/?url=";
const TIMEOUT_MS = 15000;

let _chinaMode = null; // null=unknown, true=prefer direct fetch, false=reader ok

// Single owner (reader-shared.js); fetch injected so this file's safe-fetch wrap governs.
const { directFetch: _sharedDirectFetch } = require("./reader-shared");
const _directFetch = (url, opts) => _sharedDirectFetch(fetch, url, opts);

async function _readerFetch(url, { maxChars = 6000, timeout = TIMEOUT_MS } = {}) {
  if (!url) return { success: false, error: "No URL provided" };
  if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
  try {
    const resp = await fetch(U2MD_BASE + encodeURIComponent(url), {
      signal: AbortSignal.timeout(timeout),
      headers: { Accept: "text/plain" },
    });
    if (!resp.ok) return { success: false, error: "urltomarkdown HTTP " + resp.status };
    let content = await resp.text();
    if (!content || content.length < 50) return { success: false, error: "urltomarkdown returned empty content" };
    let title = "";
    const titleMatch = content.match(/^# (.+)$/m);
    if (titleMatch) title = titleMatch[1].trim();
    if (content.length > maxChars) content = content.substring(0, maxChars) + "\n\n...[truncated]";
    return { success: true, content, title, via: "urltomarkdown" };
  } catch (e) {
    return { success: false, error: "urltomarkdown fetch failed: " + e.message };
  }
}

async function _detectChinaMode() {
  // Probe the reader service with a short timeout: unreachable => likely China
  // (or the service is down) => direct-first.
  try {
    const resp = await fetch(U2MD_BASE + encodeURIComponent("https://example.com"), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/plain" },
    });
    return !resp.ok; // responded but erroring => still prefer direct
  } catch {
    return true;
  }
}

// Region-aware chain: detect once, then prefer the reliable path.
async function fetchChain(url, opts = {}) {
  if (!url) return { success: false, error: "No URL provided" };
  if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
  if (_chinaMode === null) _chinaMode = await _detectChinaMode();
  const chain = _chinaMode ? [_directFetch, _readerFetch] : [_readerFetch, _directFetch];
  let lastErr = "";
  for (const fn of chain) {
    const r = await fn(url, opts);
    if (r.success) return r;
    lastErr = r.error || "unknown";
  }
  return { success: false, error: "All fetch paths failed. Last: " + lastErr };
}

async function isAvailable() {
  try {
    const resp = await fetch(U2MD_BASE + encodeURIComponent("https://example.com"), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/plain" },
    });
    return resp.ok;
  } catch {
    return false;
  }
}

module.exports = {
  fetch: fetchChain,
  fetchViaUrltomarkdown: _readerFetch,
  isAvailable,
  directFetch: _directFetch,
  fetchDirect: _directFetch,
};
