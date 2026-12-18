/**
 * URL-to-Markdown Reader — page content fetcher with relay fallback.
 * Primary relay: urltomarkdown (open-source, public instance, no key needed).
 * Backup: direct fetch (works in China for Chinese-hosted sites; no relay).
 *
 * History (2026-11-07, Fay): previously relayed through r.jina.ai (free,
 * anonymous). Jina closed anonymous free access — every read returns HTTP 403
 * (live-verified 2026-11-07) — removed per Boss directive. urltomarkdown
 * measured 200 OK on normal pages and honest 4xx/502 on bot-walled pages
 * (reports the upstream status instead of fabricating content).
 * Module filename kept (jina-reader.js) so consumer import contracts
 * (web-tools.js, p3-164 test) stay unchanged.
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so vi.mock("node-fetch") still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));

const READER_BASE = "https://urltomarkdown.herokuapp.com";
const TIMEOUT_MS = 20000;

let _chinaMode = null; // null=unknown, true=prefer direct fetch, false=reader ok

// Single owner (reader-shared.js); fetch injected so this file's safe-fetch wrap governs.
const { directFetch: _sharedDirectFetch } = require("./reader-shared");
const _directFetch = (url, opts) => _sharedDirectFetch(fetch, url, opts);

// Region-aware chain: detect once, then prefer the reliable path.
// In China: the reader relay is often slow/unreachable -> direct fetch first.
// Outside China: reader first (clean markdown), direct as backup.
async function fetchViaReader(url, opts = {}) {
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

async function _detectChinaMode() {
  // Probe the reader relay with a short timeout: unreachable => likely China
  // (or relay down) => direct-first.
  try {
    const resp = await fetch(READER_BASE + "/?url=" + encodeURIComponent("https://example.com"), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/plain" },
    });
    return !resp.ok;
  } catch {
    return true;
  }
}

async function _readerFetch(url, { maxChars = 6000, timeout = TIMEOUT_MS } = {}) {
  if (!url) return { success: false, error: "No URL provided" };
  if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
  try {
    const resp = await fetch(READER_BASE + "/?url=" + encodeURIComponent(url), {
      signal: AbortSignal.timeout(timeout),
      headers: { Accept: "text/plain" },
    });
    if (!resp.ok) return { success: false, error: "Reader HTTP " + resp.status };
    let content = await resp.text();
    if (!content || content.length < 50) return { success: false, error: "Reader returned empty content" };
    let title = "";
    const titleMatch = content.match(/^# (.+)$/m);
    if (titleMatch) title = titleMatch[1].trim();
    if (content.length > maxChars) content = content.substring(0, maxChars) + "\n\n...[truncated]";
    return { success: true, content, title };
  } catch (e) {
    return { success: false, error: "Reader fetch failed: " + e.message };
  }
}

async function isReaderAvailable() {
  try {
    const resp = await fetch(READER_BASE + "/?url=" + encodeURIComponent("https://example.com"), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "text/plain" },
    });
    return resp.ok;
  } catch {
    return false;
  }
}

module.exports = {
  fetch: fetchViaReader,
  fetchViaReader,
  // Back-compat aliases: all route to the same reader chain. r.jina.ai no
  // longer exists in this module — the aliases only preserve import shapes.
  fetchViaJina: fetchViaReader,
  isJinaAvailable: isReaderAvailable,
  isReaderAvailable,
  directFetch: _directFetch,
  fetchDirect: _directFetch,
};
