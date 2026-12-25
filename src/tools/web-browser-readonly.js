/**
 * web-browser-readonly.js — read-only web tools (web_navigate / web_get_text /
 * web_get_html / web_extract_links / web_get_page_representation / …)
 * Extracted from web-browser.js [AME C80] — byte-verbatim zones.
 * Public API stays on the web-browser.js facade (runTool / setBrowserAgentCallbacks).
 */
/**
 * web-browser.js — YOY Web Browser Automation Tool
 *
 * Read-only tools (web_navigate, web_get_text, web_get_html, web_extract_links)
 *   → use node-fetch (always available, no extra install)
 *
 * Interactive tools (web_click, web_type, web_screenshot, web_search_google, web_wait_for)
 *   → require Playwright. If not installed, returns a clear install instruction.
 *
 * Session state: last navigated URL and HTML cached per process lifetime.
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so vi.mock("node-fetch") still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));
const _fs = require("fs");
const _path = require("path");
const { getDataDir } = require("../runtime/paths");
const { buildPageRepresentation, buildPageRepresentationFromHTML } = require("./page-representation");

// [PERCEPTION-GOVERNOR 2026-11-09] Browser DOM reads publish to the shared
// registry. web_get_text is the cheapest accurate source on the ladder
// (~100-300 ms, zero image tokens, exact text) — before this wiring it was
// invisible to telemetry and unusable by the next step without a re-read.
const perceptionGovernor = require("./perception-governor");

// ── Single owner: Playwright page acquisition ────────────────────────────────
// [W-UNIFY] getPage() can THROW when the Playwright browser binary is missing —
// never let that escape as an exception (agents get [] and stall). Every
// interactive tool returns the same shaped { ok:false, error }; this preamble
// used to be hand-copied in web_screenshot / web_click / web_type / web_wait_for.
const _PW_MISSING =
  'Browser automation requires Playwright. Run: npm install playwright && npx playwright install chromium (or set browserMode "user" to use your real Chrome).';
const _pwUnavailable = (m) =>
  `Browser automation unavailable: ${m.slice(0, 140)}. Install: npm install playwright && npx playwright install chromium — or select browserMode "user" to drive your real Chrome.`;

/** Acquire the Playwright page, or return the shaped tool error. */
async function _acquirePage(onUnavailable = _pwUnavailable, onMissing = _PW_MISSING) {
  let page = null;
  try {
    page = await getPage();
  } catch (e) {
    return { ok: false, error: onUnavailable(String(e?.message || e)) };
  }
  if (!page) return { ok: false, error: onMissing };
  return { ok: true, page };
}

/** Key a browser perception by origin so two sites never share an entry. */
function _govOrigin(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return "*";
  }
}
// ── single owner: bounded trail for intentional fail-open swallows ─────────
// Degradation paths in this file deliberately keep going instead of throwing.
// They all report through here: one place to bound, one place to change.
// Bounded to 200 chars and log-only — a trail must never become a new failure.
function _wbrTrail(site, e) {
  const why = String((e && e.message) || e || "unknown").slice(0, 200);
  console.debug(`[web-readonly] ${site}:`, why);
}
const turndownExtractor = require("./turndown-extractor");

// In-process page state (lightweight — no real browser process for read tools)
let _lastUrl = null;
let _lastHtml = null;
let _lastText = null;
let _lastPageRep = null; // structured page representation (Phase 1)
// [LaneB 2026-11-09 S5] Nav-stage degradation counters (see web_navigate Phase 1).
const _navIssues = { pageRepBuildFailed: 0 };
let _warnedPageRepBuildFailed = false;
// [LaneB test seam] Hermetic I/O boundaries for pin tests (batch 4-9 family
// convention — vi.mock cannot intercept these CJS require() calls). Additive
// only; null in production. See laneb-reader-tail-silent-catch.test.js.
let __laneBNavFetch = null; // (url, opts) => Promise<Response>
let __laneBPageRep = null; // (html, url) => { text } — may throw
function __setLaneBNavForTest(seams) {
  __laneBNavFetch = (seams && seams.fetch) || null;
  __laneBPageRep = (seams && seams.pageRep) || null;
}

// ── [W-UNIFY 2026-10-24] REAL-BROWSER LANE ────────────────────────────
// Historically web_click/web_type ALWAYS drove a throwaway Playwright Chromium,
// even when the user had chosen browserMode "user"/"auto" and CDP was attached
// to their real Chrome (with their logins). Result: agents logged in twice, or
// failed on sites where the Playwright profile had no cookies.
// Now: if CDP is attached OR the user asked for the real browser, the verbs go
// through the CDP lane (trusted input, isTrusted=true) and say so via lane:"cdp".
// Playwright remains the fallback when CDP is unreachable (fail-open, never throw).
function _cdpAttached() {
  try {
    return !!require("./cdp-state").get("_cdpRuntime");
  } catch (e) {
    console.debug("[web-lane] cdp-state probe fail-open:", e?.message);
    return false;
  }
}

function _wantsRealBrowser() {
  try {
    const cfg = require("../runtime/runtime-config-reader").readConfig();
    const envMode = process.env.YOY_BROWSER_MODE;
    // [TEST-ISOLATION 2026-10-29] The lane must never be decided by THIS machine's
    // real config during a unit test. On a box with security.browserMode="user",
    // every web_* test silently took the CDP lane, and cdp-launch.js -- finding
    // Chrome running WITHOUT a debug port -- osascript-QUIT the user's real browser
    // and relaunched it: 16.6s stall measured against 127.0.0.1, every open tab
    // gone. w-nav-authwall NAV-A8 timed out at 15s purely from that relaunch.
    // A test that WANTS the lane says so explicitly via YOY_BROWSER_MODE, so the
    // env var still wins; only the ambient config is ignored.
    const mode = envMode || (_isTestEnv() ? null : cfg?.security?.browserMode);
    return mode === "user" || mode === "auto";
  } catch (e) {
    console.debug("[web-lane] config read fail-open:", e?.message);
    return false;
  }
}

function _isTestEnv() {
  return !!(process.env.VITEST || process.env.NODE_ENV === "test");
}

function _useCdpLane() {
  return _wantsRealBrowser() || _cdpAttached();
}

// ── [P2-3] scrape-first hard gate ───────────────────────────────────────────
// Static fetch is useful only for public, server-rendered pages. Before paying
// for a second navigation or asking the model to interpret a blank shell, detect
// the common SPA/JS-shell response and return an explicit escalation signal.
// The CDP lane is never blocked: it is the authoritative rendered-page path.
const _SCRAPE_GATE_RE =
  /<(?:div|main|body)[^>]*(?:id|class)=["'][^"']*(?:app-root|root|__next|nuxt|react|vue)[^"']*["'][^>]*>\s*<\/?(?:div|main|body)?\s*>/i;
function _scrapeFirstGate(html, text) {
  if (process.env.YOY_DISABLE_SCRAPE_FIRST_GATE === "1") return { blocked: false, disabled: true };
  const h = String(html || "");
  const t = String(text || "").trim();
  const scriptCount = (h.match(/<script\b/gi) || []).length;
  const visibleText = t.replace(/\s+/g, " ").trim();
  const shell = _SCRAPE_GATE_RE.test(h) || (scriptCount >= 3 && visibleText.length < 160);
  if (!shell) return { blocked: false };
  return {
    blocked: true,
    reason: "javascript-rendered-shell",
    hint: "Static scrape returned an app shell. Escalate once to the rendered CDP/browser lane; do not retry fetch blindly.",
  };
}

// ── [W-NAV-AUTHWALL 2026-10-24] Silent-failure killers ────────────────────────
// Boss pain: web_navigate failed 34x with an EMPTY error (bare-jargon or login
// walls returning HTTP 200 login pages). An agent that can't read the failure
// retries blindly. Every failure path below must return a human/LLM-actionable
// reason + a next-step hint. Never an empty error string.
const _AUTH_HOST_RE =
  /(^|[/.@])(accounts\.google\.|login\.|signin\.|sso\.|okta\.com|auth0\.com|microsoftonline\.com|appleid\.apple\.com|login\.live\.com)/i;
const _AUTH_PATH_RE = /\/(login|signin|sign-in|auth|sso|oauth2?|session\/new|users\/sign_in)(\/|$|\?)/i;

function _authWallHint(finalUrl, signal) {
  return (
    "AUTH WALL" +
    (signal ? " (" + signal + ")" : "") +
    ": the fetch path has NO user session, so this URL returned a login page. " +
    "Do NOT retry web_navigate on the same URL. Escalate the WEAPON, in this order: " +
    "(1) API/token route — most consoles (Shopify, Google Ads, analytics, hosting) let the owner mint " +
    "an API token; one authenticated call beats hours of UI automation; " +
    "(2) real-profile session — use the CDP / browserMode=user path so the browser with the user's " +
    "logins is driven; (3) ask the user to log in ONLY after (1) and (2) are ruled out. " +
    "Landing URL: " +
    finalUrl
  );
}

/** Detect login walls: auth-host redirect OR a rendered login form (HTTP 200 traps). */
function _detectAuthWall(finalUrl, html) {
  try {
    const u = String(finalUrl || "");
    if (_AUTH_HOST_RE.test(u) || _AUTH_PATH_RE.test(u)) {
      return { wall: true, signal: "auth-host-or-path", url: u };
    }
    const h = String(html || "");
    const pwInputs = (h.match(/type\s*=\s*["']?password["']?/gi) || []).length;
    const loginForm = /<form[^>]*(login|signin|sign-in|auth)/i.test(h);
    const signWords = /(sign\s*in|log\s*in|登入|登录|iniciar\s*sesión|connexion|anmelden)/i.test(h.slice(0, 6000));
    if (pwInputs > 0 && (loginForm || signWords)) {
      return { wall: true, signal: "login-form" };
    }
  } catch (_) {
    /* detection is best-effort — never block navigation on it */
    _wbrTrail("auth-wall detection skipped", _);
  }
  return { wall: false };
}

/** Turn any fetch exception into an actionable, never-empty reason. */
function _navErrorReason(url, e) {
  const name = e?.name || "Error";
  const msg = e?.message || "";
  const cause = (e?.cause && (e.cause.code || e.cause.message)) || "";
  if (/timeout|abort/i.test(name) || /timeout|abort/i.test(msg)) {
    return (
      "Timeout after 15s navigating to " +
      url +
      ". The site is slow, blocking non-browser clients, or needs JS to render. " +
      "Next: retry ONCE; if it fails again use the CDP browser path (real browser, JS enabled) — do not loop."
    );
  }
  if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH/i.test(cause) || /ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return (
      "DNS/network unreachable for " +
      url +
      " (" +
      (cause || msg) +
      "). Check connectivity or the host name — do not retry blindly."
    );
  }
  if (/CERT|SSL|TLS/i.test(cause) || /CERT|SSL|TLS/i.test(msg)) {
    return "TLS/certificate failure for " + url + " (" + (cause || msg) + "). Report to the user; do not retry.";
  }
  if (!msg) {
    return (
      "Navigation failed with no message (" +
      name +
      (cause ? ": " + cause : "") +
      ") for " +
      url +
      ". This is usually a blocked/aborted request — use the CDP browser path instead of repeating this call."
    );
  }
  return "Failed to navigate to " + url + ": " + msg;
}

// Applied at every point _lastHtml is written AND before web_get_html returns.
// Defense-in-depth: two layers (write-time + read-time).
function sanitiseHtml(html) {
  if (!html) return html;
  // Replace value attribute content inside any <input> tag whose type is password.
  // Handles all attribute orderings (type before or after value).
  return html.replace(/<input([^>]*)>/gi, (match, attrs) => {
    if (/\btype\s*=\s*["']?password["']?/i.test(attrs)) {
      // Quoted value: value="..." or value='...'
      attrs = attrs.replace(/\bvalue\s*=\s*(['"])[^'"]*\1/gi, 'value="[REDACTED]"');
      // Unquoted value: value=anything (no spaces)
      attrs = attrs.replace(/\bvalue\s*=\s*([^\s"'>]+)/gi, 'value="[REDACTED]"');
    }
    return `<input${attrs}>`;
  });
}

// ── HTML to plain text ────────────────────────────────────────────────────────
function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .substring(0, 8000);
}

// ── Extract links ─────────────────────────────────────────────────────────────
function extractLinks(html, baseUrl) {
  const links = [];
  const re = /<a[^>]+href=['"]([^'"]+)['"]/gi;
  let m;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = re.exec(html)) !== null) {
    try {
      const href = new URL(m[1], baseUrl).toString();
      if (href.startsWith("http")) links.push(href);
    } catch (e) {
      /* expected: skip malformed href — non-fatal, safe to ignore */
      _wbrTrail("malformed href skipped", e);
    }
  }
  return [...new Set(links)].slice(0, 30);
}

// ── Tool implementations ──────────────────────────────────────────────────────
// --- web_click single-owner helpers (complexity decomposition, behaviour-preserving) ---
async function _clickViaCdpLane(selector) {
  // Single owner of the CDP trusted-input attempt.
  // Returns { handled: true, result } when CDP decided the outcome, else { handled: false } to fail-open.
  if (!_useCdpLane()) return { handled: false };
  try {
    const r = await require("./cdp-input").trustedClick(selector, { verify: true, verifySettleMs: 600 });
    if (r?.ok) {
      return {
        handled: true,
        result: {
          ok: true,
          lane: "cdp",
          message: `Clicked "${selector}" via trusted input (isTrusted=true)${r.verify?.verified ? " — state changed" : ""}`,
          verify: r.verify,
          ...(r.warning ? { warning: r.warning } : {}),
        },
      };
    }
    // CDP failed for a real reason (not-found / no session) → fall through to Playwright
    if (r && (r.reason === "not-found" || r.reason === "bad-args")) {
      return {
        handled: true,
        result: {
          ok: false,
          lane: "cdp",
          error: `web_click failed: selector not found (${selector}). Tip: re-read the page (web_get_text) or use browser_render_control fresh_nav.`,
        },
      };
    }
  } catch (e) {
    console.debug("[web-lane] click cdp fail-open → Playwright:", e?.message);
  }
  return { handled: false };
}

function _normaliseClickSelector(selector) {
  // Normalise selector: if it looks like a text description rather than CSS/XPath,
  // wrap it in Playwright text= engine to avoid CSS parse errors
  let sel = selector;
  if (
    sel &&
    !sel.startsWith("text=") &&
    !sel.startsWith("xpath=") &&
    !sel.startsWith("//") &&
    !/^[.#[*]|^[a-z]+[.[: ]/.test(sel)
  ) {
    sel = `text=${sel}`;
  }
  return sel;
}

async function _syncPostClickState(page, site) {
  // Single owner of post-click cache sync: _lastUrl/_lastHtml/_lastText + optional page-rep rebuild.
  _lastUrl = page.url();
  _lastHtml = sanitiseHtml(await page.content());
  _lastText = htmlToText(_lastHtml);
  // Phase 1: Rebuild page representation after click
  try {
    const r = await buildPageRepresentation(page);
    _lastPageRep = r.text;
  } catch (e) {
    /* optional: page-rep rebuild — cached _lastText still returned */
    console.debug(`[web-readonly] ${site} rep rebuild skipped:`, e?.message);
  }
}

async function _clickTextFallback(page, selector) {
  // Fallback owner: retry as text= click when the primary click failed.
  // Returns { clicked: true, result } on success, else { clicked: false }.
  if (selector.startsWith("text=")) return { clicked: false };
  try {
    await page.click(`text=${selector}`, { timeout: 5000 });
    await _syncPostClickState(page, "post-text-click");
    return { clicked: true, result: { ok: true, message: `Clicked text "${selector}" on ${_lastUrl}` } };
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
  return { clicked: false };
}

const TOOLS = {
  async web_navigate({ url }) {
    if (!url) return { ok: false, error: "No URL provided" };
    // [W-UNIFY] Real-browser lane: navigate the user's actual Chrome via CDP
    // (keeps their cookies/logins) instead of an anonymous fetch.
    if (_useCdpLane()) {
      try {
        const r = await require("./cdp-nav").navigate(url);
        if (r && (r.ok || r.loginWall)) {
          try {
            const t = await require("./cdp-nav").getText();
            if (t?.ok) {
              _lastText = t.text;
              _lastHtml = sanitiseHtml(t.text);
            }
          } catch (e) {
            console.debug("[web-lane] post-nav text sync skipped:", e?.message);
          }
          _lastUrl = r.url || url;
          return { ...r, lane: "cdp" };
        }
      } catch (e) {
        console.debug("[web-lane] navigate cdp fail-open → fetch:", e?.message);
      }
    }
    try {
      const res = await (__laneBNavFetch || fetch)(url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; YOY-Browser/1.0)" },
        redirect: "follow",
        signal: AbortSignal.timeout(15000),
      });
      _lastHtml = sanitiseHtml(await res.text());
      _lastText = htmlToText(_lastHtml);
      _lastUrl = res.url || url;
      const _scrapeGate = _scrapeFirstGate(_lastHtml, _lastText);
      if (_scrapeGate.blocked) {
        return {
          ok: false,
          url: _lastUrl,
          status: res.status,
          method: "fetch",
          scrapeGate: _scrapeGate,
          hint: _scrapeGate.hint,
        };
      }
      // [W-NAV-AUTHWALL 2026-10-24] HTTP 200 login-page trap + auth redirects.
      // Returned as ok:true + loginWall:true (mirrors the CDP path's contract) so
      // callers can branch without treating it as a hard error.
      const _wall = _detectAuthWall(_lastUrl, _lastHtml);
      if (_wall.wall || res.status === 401 || res.status === 403) {
        return {
          ok: true,
          url: _lastUrl,
          status: res.status,
          method: "fetch",
          loginWall: true,
          authSignal: _wall.signal || "http-" + res.status,
          hint: _authWallHint(_lastUrl, _wall.signal || "HTTP " + res.status),
        };
      }
      // Phase 1: Build structured page representation (6x token savings)
      // [LaneB 2026-11-09 S5] A builder crash used to silently null the page
      // rep — the 6x token-saving layer dies invisibly and every consumer
      // quietly gets raw text. Fail-open is UNCHANGED: rep=null, nav still
      // succeeds. This only counts + warns once so the degradation is visible.
      try {
        const rep = (__laneBPageRep || buildPageRepresentationFromHTML)(_lastHtml, _lastUrl);
        _lastPageRep = rep.text;
      } catch (e) {
        console.debug("[web-readonly] page-rep build failed, falling back to raw text:", e?.message);
        _lastPageRep = null; // fail-open pinned: navigation itself still ok:true
        _navIssues.pageRepBuildFailed += 1;
        if (!_warnedPageRepBuildFailed) {
          _warnedPageRepBuildFailed = true;
          console.warn("[web-browser-readonly] page-representation build failed:", e?.message);
        }
      }
      // Phase 4: Turndown local HTML→Markdown (replaces Jina Reader API)
      try {
        const extracted = turndownExtractor.extractFromHTML(_lastHtml, _lastUrl, { maxChars: 8000 });
        if (extracted.success && extracted.markdown) {
          _lastText = extracted.markdown;
          _lastPageRep = extracted.markdown.substring(0, 6000);
        }
      } catch (_) {
        /* Turndown optional — fallback to htmlToText */
        _wbrTrail("turndown extract skipped", _);
      }
      return { ok: true, url: _lastUrl, status: res.status, message: `Navigated to ${_lastUrl}` };
    } catch (e) {
      return { ok: false, error: _navErrorReason(url, e), failedUrl: url };
    }
  },

  async web_get_text() {
    // [W-UNIFY] Real-browser lane: read the LIVE page from the user's Chrome.
    if (_useCdpLane()) {
      try {
        const t = await require("./cdp-nav").getText();
        if (t?.ok && typeof t.text === "string") {
          _lastText = t.text;
          try {
            _lastUrl = (await require("./cdp-nav").getActiveUrl()) || _lastUrl;
          } catch (e) {
            console.debug("[web-lane] swallowed:", e?.message);
          }
          perceptionGovernor.record({
            surface: "browser",
            source: "dom",
            key: _govOrigin(_lastUrl),
            elements: null,
            payload: { ok: true, lane: "cdp", text: t.text, url: _lastUrl },
          });
          return { ok: true, lane: "cdp", text: t.text, url: _lastUrl };
        }
      } catch (e) {
        console.debug("[web-lane] get_text cdp fail-open → cached:", e?.message);
      }
    }
    if (!_lastText) return { ok: false, error: "No page loaded. Call web_navigate first." };
    const _cachedResult = {
      ok: true,
      text: _lastText,
      url: _lastUrl,
      // Phase 1: Include structured representation if available
      ...(_lastPageRep ? { pageRepresentation: _lastPageRep } : {}),
    };
    perceptionGovernor.record({
      surface: "browser",
      source: "dom",
      key: _govOrigin(_lastUrl),
      elements: null,
      payload: _cachedResult,
    });
    return _cachedResult;
  },

  async web_get_html() {
    if (!_lastHtml) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // Defense-in-depth: re-sanitise at read time in case _lastHtml was set by an unguarded path
    const safeHtml = sanitiseHtml(_lastHtml);
    return { ok: true, html: safeHtml.substring(0, 50000), url: _lastUrl };
  },

  async web_extract_links() {
    if (!_lastHtml) return { ok: false, error: "No page loaded. Call web_navigate first." };
    const links = extractLinks(_lastHtml, _lastUrl);
    return { ok: true, links, count: links.length, url: _lastUrl };
  },

  // ── Phase 1: Structured page representation ──────────────────────────────────

  async web_get_page_representation() {
    if (!_lastUrl) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // If we have a cached representation from navigate, return it
    if (_lastPageRep) {
      return { ok: true, text: _lastPageRep, url: _lastUrl };
    }
    // If Playwright page is available, build fresh
    let page = null;
    try {
      page = await getPage();
    } catch (e) {
      // expected: playwright binary missing → fall through to cached representation
      console.debug("[web-readonly] getPage unavailable, using cached rep:", e?.message);
      page = null;
    }
    if (page && _lastUrl) {
      try {
        const rep = await buildPageRepresentation(page);
        return { ok: true, text: rep.text, elements: rep.elements, tokenEstimate: rep.tokenEstimate, url: _lastUrl };
      } catch (e) {
        return { ok: false, error: `Page representation failed: ${e.message}` };
      }
    }
    // Fallback to text
    if (_lastText) return { ok: true, text: _lastText, url: _lastUrl };
    return { ok: false, error: "No page content available." };
  },

  // ── Interactive tools — require Playwright ──────────────────────────────────

  async web_screenshot() {
    const _acq = await _acquirePage();
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    if (!_lastUrl) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // [win#984 port] Only reload when the live page is on a DIFFERENT url (hash ignored) —
    // reloading every capture discarded typed text, scroll position and dynamic content.
    const _stripHash = (u) => String(u || "").split("#")[0];
    if (_stripHash(page.url()) !== _stripHash(_lastUrl)) {
      await page.goto(_lastUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    }
    const buf = await page.screenshot({ type: "png", fullPage: false });
    const b64 = buf.toString("base64");
    return { ok: true, screenshot: b64, mimeType: "image/png", url: _lastUrl };
  },

  async web_click({ selector }) {
    // [W-UNIFY] Real-browser lane: CDP trusted input against the user's Chrome.
    const cdp = await _clickViaCdpLane(selector);
    if (cdp.handled) return cdp.result;
    const _acq = await _acquirePage();
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    if (!_lastUrl) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // NOTE: Do NOT re-navigate — page is already loaded; re-goto resets form state
    try {
      const sel = _normaliseClickSelector(selector);
      await page.waitForSelector(sel, { timeout: 5000 }).catch((e) => _wbrTrail("click selector wait skipped", e));
      await page.click(sel, { timeout: 10000 });
      await _syncPostClickState(page, "post-click");
      return { ok: true, message: `Clicked "${sel}" on ${_lastUrl}` };
    } catch (e) {
      const fb = await _clickTextFallback(page, selector);
      if (fb.clicked) return fb.result;
      return {
        ok: false,
        error: `web_click failed: ${e.message}. Tip: use CSS selector (e.g. "button[type=submit]") or prefix with "text=" for text-based selection.`,
      };
    }
  },

  async web_type({ selector, text, submit }) {
    // [W-UNIFY] Real-browser lane: trusted typing (CJK-safe + React native setter).
    if (_useCdpLane()) {
      try {
        const r = await require("./cdp-input").trustedType(selector, text, { append: false });
        if (r?.ok) {
          if (submit) {
            try {
              await require("./cdp-input").trustedKeySeq(["Enter"]);
            } catch (e) {
              console.debug("[web-lane] swallowed:", e?.message);
            }
          }
          return {
            ok: true,
            lane: "cdp",
            message: `Typed into "${selector}"${submit ? " and submitted" : ""} (trusted)`,
          };
        }
        if (r && r.reason === "not-found") {
          return {
            ok: false,
            lane: "cdp",
            error: `web_type failed: selector not found (${selector}). Tip: use a CSS selector, or call browser_render_control fresh_nav first.`,
          };
        }
      } catch (e) {
        console.debug("[web-lane] type cdp fail-open → Playwright:", e?.message);
      }
    }
    const _acq = await _acquirePage();
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    if (!_lastUrl) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // NOTE: Do NOT re-navigate — page is already loaded
    try {
      await page.waitForSelector(selector, { timeout: 5000 }).catch((e) => _wbrTrail("type selector wait skipped", e));
      await page.fill(selector, text, { timeout: 10000 });
      if (submit) await page.press(selector, "Enter");
      return { ok: true, message: `Typed into "${selector}"${submit ? " and submitted" : ""}` };
    } catch (e) {
      return {
        ok: false,
        error: `web_type failed: ${e.message}. Tip: use a CSS selector (e.g. "input[name=email]" or "#search-box").`,
      };
    }
  },

  async web_search_google({ query }) {
    if (!query) return { ok: false, error: "No search query provided" };
    // Lightweight version — use Google's search without a real browser
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    const nav = await TOOLS.web_navigate({ url: searchUrl });
    if (!nav.ok) return nav;
    // Extract result snippets from HTML
    const results = [];
    const re = /<h3[^>]*>(.*?)<\/h3>/gi;
    let m;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
    while ((m = re.exec(_lastHtml || "")) !== null && results.length < 8) {
      const t = m[1].replace(/<[^>]+>/g, "").trim();
      if (t) results.push(t);
    }
    if (!results.length) {
      // CDP navigation can expose rendered text rather than the original HTML.
      // Use the same real tiered search floor as the core web_search tool so
      // this connector never reports ok:true with an empty result set.
      try {
        const { tieredSearch } = require("./search-tiered");
        const fallback = await tieredSearch(query, 8);
        const fallbackResults = Array.isArray(fallback?.results)
          ? fallback.results
              .filter((r) => typeof r?.title === "string" && typeof r?.url === "string" && r.title && r.url)
              .map((r) => ({ title: r.title, url: r.url }))
          : [];
        if (fallback?.success && fallbackResults.length) {
          return { ok: true, query, results: fallbackResults, text: fallback.message || "", url: _lastUrl };
        }
        return {
          ok: false,
          query,
          results: [],
          text: _lastText,
          url: _lastUrl,
          error: fallback?.error || `Google search returned no parseable results for "${query}"`,
        };
      } catch (e) {
        return {
          ok: false,
          query,
          results: [],
          text: _lastText,
          url: _lastUrl,
          error: `Google search unavailable: ${e.message}`,
        };
      }
    }
    return {
      ok: true,
      query,
      results,
      text: _lastText,
      url: _lastUrl,
      message: `Google search results for: "${query}"\n\n${results.join("\n")}`,
    };
  },

  async web_wait_for({ selector, timeout }) {
    const _acq = await _acquirePage(
      (m) =>
        `web_wait_for: browser unavailable (${m.slice(0, 120)}). Or use browser_render_control wait_settled on the CDP lane.`,
      "web_wait_for requires Playwright.",
    );
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    if (!_lastUrl) return { ok: false, error: "No page loaded. Call web_navigate first." };
    // Do NOT re-navigate — wait on the already-loaded page
    try {
      await page.waitForSelector(selector, { timeout: timeout || 10000 });
      return { ok: true, message: `Element "${selector}" is visible on ${_lastUrl}` };
    } catch (e) {
      return { ok: false, error: `web_wait_for timed out waiting for "${selector}": ${e.message}` };
    }
  },

  // [2026-12-24 WEB-UPLOAD] attach local files to an <input type=file> in the
  // backend (headless) browser. Playwright setInputFiles sets the input value
  // directly — no OS file-chooser dialog is ever opened, so it works headless.
  async web_upload({ selector, filePaths, files }) {
    const list = Array.isArray(filePaths) ? filePaths : Array.isArray(files) ? files : null;
    if (!selector || typeof selector !== "string") {
      return { ok: false, code: "BAD_ARGS", error: "selector is required" };
    }
    if (!list || list.length === 0) {
      return {
        ok: false,
        code: "BAD_ARGS",
        error: "filePaths must be a non-empty array of absolute local paths",
      };
    }
    if (list.length > 20) {
      return { ok: false, code: "TOO_MANY_FILES", error: "max 20 files per upload" };
    }
    const nodePath = require("path");
    const nodeFs = require("fs");
    for (const p of list) {
      if (typeof p !== "string" || !nodePath.isAbsolute(p)) {
        return { ok: false, code: "NOT_ABSOLUTE", error: `path must be absolute: ${p}` };
      }
      if (!nodeFs.existsSync(p)) {
        return { ok: false, code: "FILE_NOT_FOUND", error: p };
      }
    }
    const _acq = await _acquirePage(
      (m) => `web_upload: browser unavailable (${m.slice(0, 120)}).`,
      "web_upload requires Playwright.",
    );
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    try {
      await page.setInputFiles(selector, list);
      return { ok: true, selector, count: list.length, message: `Attached ${list.length} file(s) to ${selector}` };
    } catch (e) {
      return { ok: false, error: `web_upload failed: ${e.message}` };
    }
  },

  // [2026-12-24 WEB-DRAGDROP] trusted drag & drop in the backend (headless)
  // browser. Playwright drives real mouse events, so drag-and-drop widgets
  // (file drop zones, kanban, sliders) respond the way a human sees.
  async web_drag_drop({ fromX, fromY, toX, toY, step, dwell }) {
    for (const [k, v] of Object.entries({ fromX, fromY, toX, toY })) {
      if (!Number.isFinite(v)) {
        return { ok: false, code: "BAD_ARGS", error: `${k} must be a finite number (viewport CSS px)` };
      }
    }
    const _acq = await _acquirePage(
      (m) => `web_drag_drop: browser unavailable (${m.slice(0, 120)}).`,
      "web_drag_drop requires Playwright.",
    );
    if (!_acq.ok) return _acq;
    const page = _acq.page;
    try {
      const steps = Number.isFinite(step) ? Math.max(1, Math.min(40, step)) : 8;
      await page.mouse.move(fromX, fromY);
      await page.mouse.down();
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(fromX + ((toX - fromX) * i) / steps, fromY + ((toY - fromY) * i) / steps);
      }
      if (Number.isFinite(dwell) && dwell > 0) await page.waitForTimeout(Math.min(dwell, 2000));
      await page.mouse.up();
      return { ok: true, fromX, fromY, toX, toY, message: `Dragged (${fromX},${fromY}) -> (${toX},${toY})` };
    } catch (e) {
      return { ok: false, error: `web_drag_drop failed: ${e.message}` };
    }
  },
};

const { getPage } = require("./web-browser-agent");

module.exports = {
  TOOLS,
  _detectAuthWall,
  _navErrorReason,
  _scrapeFirstGate,
  __laneBCounters: _navIssues,
  __setLaneBNavForTest,
};
