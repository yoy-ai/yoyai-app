/**
 * URL & Media Tools Mixin
 * Extracted from file-ops-tools.js — [AME C493]
 * Methods: _openUrl, _cacheRemoteImageLocally
 * FIX C493: turndownExtractor + structuredExtractor were USED but NEVER required
 * in file-ops-tools.js (silent closure loss during C481 extraction) — ReferenceError
 * bomb on every open_url HTML path. This module requires them explicitly.
 * Beat 1052 split: _openUrl CC62 -> single-owner helpers (validator, tag-strip,
 * extractor, fetcher, browser-open). Behaviour pinned by w1110 + w1116 suites.
 */

const boundary = require("../runtime/util/boundary-fs");
const path = require("path");
const { execFile } = require("child_process");
const _getPath = require("../runtime/paths").getPath;
const socialReader = require("../tools/social-readers");
const turndownExtractor = require("../tools/turndown-extractor");
const structuredExtractor = require("../tools/structured-extractor");
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // expected: runtime/logger unavailable at module load — console fallback keeps every trail path alive (non-fatal, safe to ignore)
  logger = console;
}

// ── single-owner helpers (beat 1052) ─────────────────────────────────────────

/**
 * Validate an open_url input. Single owner of every input rejection guard.
 * @returns {{ ok: false, error: string } | { ok: true, urlObj: URL }}
 */
function _validateOpenUrlInput(url) {
  if (!url) return { ok: false, error: "No URL provided" };
  // D01: Hard guard — local file paths must use shell_exec or read_file, not open_url
  if (url.startsWith("file://")) {
    return {
      ok: false,
      error: "[Invalid URL] To read a local file, use shell_exec or read_file instead. open_url is for web URLs only.",
    };
  }
  // [DEEP-237] open_url accepts http(s) only and never carries shell metacharacters.
  let _openUrlObj = null;
  try {
    _openUrlObj = new URL(url);
  } catch (_e) {
    // expected: malformed URL — rejected by the http(s) protocol guard below with an explicit error (non-fatal)
    _openUrlObj = null;
  }
  if (!_openUrlObj || !/^https?:$/.test(_openUrlObj.protocol)) {
    return {
      ok: false,
      error: "[Invalid URL] open_url only accepts http:// or https:// URLs.",
    };
  }
  const _unsafeUrl = /["`;&|<>^\s]/.test(url);
  if (_unsafeUrl) {
    return {
      ok: false,
      error: "[Invalid URL] URL contains characters that are not allowed.",
    };
  }
  // Windows cmd.exe expands %VAR% even via argv - block that pattern only.
  if (process.platform === "win32" && /%[A-Za-z_][A-Za-z0-9_]*%/.test(url)) {
    return {
      ok: false,
      error: "[Invalid URL] URL contains a Windows environment variable reference.",
    };
  }
  return { ok: true, urlObj: _openUrlObj };
}

/** Tag-strip fallback — single owner (was inlined twice before beat 1052). */
function _stripHtmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .substring(0, 8000);
}

/**
 * Extract { title, summary } from an HTML page body. Single owner of the
 * Readability→Turndown pipeline and the structured-data degrade path.
 */
function _extractPageSummary(html, url) {
  let pageTitle = "";
  let pageSummary = "";
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  pageTitle = titleMatch ? titleMatch[1].trim() : "";
  // P0-2: Turndown Extractor — local HTML→Markdown (no external API)
  // Pipeline: Readability (article extraction) → Turndown (HTML→Markdown)
  // Preserves tables, code blocks, lists, links — 6x better than tag stripping
  try {
    const extracted = turndownExtractor.extractFromHTML(html, url, {
      maxChars: 8000,
    });
    if (extracted.success && extracted.markdown) {
      // P1-2: Structured data extraction (JSON-LD, OpenGraph, product/article metadata)
      try {
        const structured = structuredExtractor.extract(html, url);
        if (structured.block) {
          pageSummary = structured.block + extracted.markdown;
        } else {
          pageSummary = extracted.markdown;
        }
      } catch (_structErr) {
        // expected: optional structured-data seam — markdown-only fallback (non-fatal, safe to ignore)
        logger.debug("[file-ops] structured data extraction failed, markdown-only:", _structErr.message);
        pageSummary = extracted.markdown;
      }
      if (extracted.title) pageTitle = extracted.title;
    } else {
      pageSummary = _stripHtmlToText(html);
    }
  } catch (extractErr) {
    logger.debug("[ToolExecutor] Turndown extraction failed:", extractErr.message);
    pageSummary = _stripHtmlToText(html);
  }
  return { pageTitle, pageSummary };
}

/**
 * Fetch readable page text for a URL. Single owner of the
 * social-reader pre-filter, abort-aware fetch, and content-type dispatch.
 * @returns {Promise<{ aborted?: true, pageTitle?: string, pageSummary?: string, fetchError?: string }>}
 */
async function _fetchPageText(url, abortSignal) {
  let pageTitle = "";
  let pageSummary = "";
  let fetchError = "";
  try {
    const socialResult = await socialReader.readSocial(url);
    if (socialResult?.content) {
      pageSummary = socialResult.content;
      const titleMatch = socialResult.content.match(/^## (.+)$/m);
      if (titleMatch) pageTitle = titleMatch[1].trim();
    } else {
      // ── Fetch page content (always) so AI can reply in chatroom ──────────────
      // Abort-aware: if user clicked Stop, reject immediately
      if (abortSignal?.aborted) {
        return { aborted: true };
      }
      const resp = await fetch(url, {
        signal: abortSignal || AbortSignal.timeout(12000),
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; YOY-AI-Agent/1.6)",
        },
      });
      if (resp.ok) {
        const contentType = resp.headers.get("content-type") || "";
        if (contentType.includes("text/html") || contentType.includes("text/plain")) {
          const html = await resp.text();
          const extracted = _extractPageSummary(html, url);
          pageTitle = extracted.pageTitle;
          pageSummary = extracted.pageSummary;
        } // close if (contentType)
      } // close if (resp.ok)
    } // close social reader else
  } catch (e) {
    fetchError = e.message;
    console.warn("[file-ops] fetch reader failed:", e.message);
  }
  return { pageTitle, pageSummary, fetchError };
}

/**
 * Open a URL in the user's OS-default browser. Single owner of the
 * [DEEP-237] argv-form platform dispatch. Resolves true when launched.
 */
async function _openInDesktopBrowser(safeUrl) {
  try {
    await new Promise((res, rej) => {
      const _done = (e) => (e ? rej(e) : res());
      if (process.platform === "win32") {
        execFile("cmd", ["/c", "start", "", safeUrl], { timeout: 5000, windowsHide: true }, _done);
      } else if (process.platform === "darwin") {
        execFile("open", [safeUrl], { timeout: 5000, windowsHide: true }, _done);
      } else {
        execFile("xdg-open", [safeUrl], { timeout: 5000, windowsHide: true }, _done);
      }
    });
    return true;
  } catch (_) {
    /* non-fatal */
  }
  return false;
}

function applyUrlMediaMixin(ToolExecutor) {
  // [2026-12-24 LANE-WORKFLOW] default false — open_url is a READ tool. A desktop browser
  // opens only inside the user lane (control_user_browser pinned this turn) and never headless.
  ToolExecutor.prototype._openUrl = async function (url, openBrowser = false) {
    // ── Input validation (single owner: _validateOpenUrlInput) ────────────────
    const validation = _validateOpenUrlInput(url);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }
    const _openUrlObj = validation.urlObj;

    // ── P1-4: fetch page text (social reader first, then direct fetch) ────────
    const page = await _fetchPageText(url, this._abortSignal);
    if (page.aborted) {
      return { success: false, aborted: true, error: "Task stopped by user." };
    }
    const { pageTitle, pageSummary, fetchError } = page;

    // ── Open in desktop browser (optional) ──────────────────────────────────
    // SECURITY FIX: always check browserMode before opening the user's real browser.
    // 'user'     → open with OS command (user's default Chrome/Safari/Edge)
    // 'isolated' → YOY's own Playwright sandbox — never open the user's real browser
    // 'off'      → no browser opening at all
    let opened = false;
    // [2026-12-24 HEADLESS LANE] a headless worker has no user and no screen — never
    // launch the OS default browser (Safari) from open_url, even if browserMode is "user".
    if (openBrowser !== false && !require("../runtime/headless-mode").isHeadless() && this._browserLanePin === "user") {
      const sec = (this.loadConfig ? this.loadConfig() : {})?.security || {};
      const browserMode = sec.browserMode || "isolated";
      if (browserMode === "user") {
        // [DEEP-237] argv form: the URL is an argument and is never shell-parsed.
        const _safeUrl = _openUrlObj ? _openUrlObj.href : url;
        opened = await _openInDesktopBrowser(_safeUrl);
      }
      // 'isolated' or 'off' → page content already fetched above; never open user's desktop browser
    }

    // ── Build result for AI ─────────────────────────────────────────────────
    if (pageSummary) {
      return {
        success: true,
        url,
        opened,
        title: pageTitle,
        message: `URL: ${url}\nTitle: ${pageTitle || "(no title)"}\nOpened in browser: ${opened}\n\nPage content:\n${pageSummary}`,
      };
    }
    return {
      success: true,
      url,
      opened,
      message: fetchError
        ? `Opened in browser: ${opened}. Could not fetch page content: ${fetchError}`
        : `Opened in browser: ${opened}. URL: ${url}`,
    };
  };
  // IMAGE GENERATION — Multi-Provider with Failsafe Key Chain (v1.5.85)
  ToolExecutor.prototype._cacheRemoteImageLocally = async function (imageUrl) {
    try {
      if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return null;
      const response = await fetch(imageUrl, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) {
        logger.debug(`[ImageGen] Remote image fetch failed: ${response.status}`);
        return null;
      }
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const contentType = response.headers.get("content-type") || "image/png";
      const ext = contentType.includes("jpeg") ? "jpg" : contentType.includes("webp") ? "webp" : "png";
      const imgDir = _getPath("media", this.dataDir);
      if (!boundary.exists(imgDir)) boundary.mkdirp(imgDir);
      const filePath = path.join(imgDir, `img_${Date.now()}.${ext}`);
      boundary.write(filePath, buffer);
      logger.debug(`[ImageGen] Cached remote image locally: ${filePath}`);
      return {
        filePath,
        dataUri: `data:${contentType};base64,${buffer.toString("base64")}`,
      };
    } catch (e) {
      logger.debug(`[ImageGen] Remote cache error: ${e.message}`);
      return null;
    }
  };
}

module.exports = { applyUrlMediaMixin };
