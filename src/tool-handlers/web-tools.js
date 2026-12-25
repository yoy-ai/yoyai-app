/**
 * Web/Browser/Search/Fetch Tools Mixin
 * Extracted from tool-executor.js — Wave 3 split (Boss roadmap)
 * Methods: _webBrowser, _webBrowserOS, _webBrowserCDP, _webSearch, _webFetch
 * Pattern: identical to creative-tools.js mixin
 */

// safe-json is our own module: a missing parser here is a load-time bug, not a runtime condition to paper over.
// (It was briefly destructured inside the optional-logger try below, which block-scoped it away from the call site —
// web_extract_links would have thrown "tryParseExternalJson is not defined".)
const { tryParseExternalJson } = require("../runtime/safe-json");

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // optional: logger module may be absent at mixin load — console fallback is intentional
  logger = console;
}
// Single owner of the "a handled failure was swallowed" log channel: call sites do
// not test logger.debug themselves (that check had drifted into two copies, and one
// site bypassed it with a bare console.warn, so the same event logged two ways).
/**
 * Stamp a result with the lane it actually ran in. "Your Browser" (OS control) only exists on macOS, so on other hosts
 * the call silently falls back to the YOY cascade — and the agent must never be told it drove the user's real browser
 * when it did not. This is the single place that writes `lane` and `note`.
 */
function _markLane(res, ctx) {
  const { osFallback, toolName, method } = ctx || {};
  if (!osFallback || !res || typeof res !== "object" || res.note) return res;
  if (method === "cdp") {
    res.lane = "cdp-chrome";
    res.note =
      'Ran in YOY Browser cascade — "Your Browser" (OS Control) needs macOS; this host is ' + process.platform + ".";
    return res;
  }
  res.lane = "yoy-browser";
  if (method === "isolated") {
    res.note =
      `Ran in YOY Browser (isolated): "Your Browser" mode has no equivalent for ${toolName}. ` +
      `Your Browser mode supports: ${[...OS_BROWSER_TOOLS].join(", ")}.`;
    return res;
  }
  res.note =
    'Ran in YOY Browser cascade — "Your Browser" (OS Control) needs macOS; this host is ' + process.platform + ".";
  return res;
}

const dlog = (...args) => {
  if (typeof logger.debug === "function") logger.debug(...args);
};
const turndownExtractor = require("../tools/turndown-extractor");
const structuredExtractor = require("../tools/structured-extractor");

// ── Screenshot materialisation (2026-11-22, win#984 parity) ────────────────
// `web_screenshot` used to return {success:true} while writing NOTHING to a
// requested path (the tool had no path parameter at all), so a caller that asks
// to save a shot and is told "ok" ended up with no file. One implementation here
// covers BOTH browser lanes (OS cascade + CDP) and turns a failed write into a
// failure instead of a success-shaped lie.
function resolveScreenshotPath(raw) {
  const path = require("path");
  const os = require("os");
  const p = String(raw || "").trim();
  if (!p) return null;
  if (path.isAbsolute(p)) return p;
  const base = process.env.YOY_DATA_ROOT || path.join(os.homedir(), "YOY");
  return path.resolve(base, p);
}

function materializeScreenshot(result, args) {
  const a = args || {};
  const want = a.path || a.file_path || a.filePath || a.filename;
  if (!want) return result;
  if (!result || typeof result !== "object" || result.ok === false || result.success === false) return result;
  const b64 = result.screenshot || result.image || result.base64;
  const fs = require("fs");
  const path = require("path");
  const target = resolveScreenshotPath(want);
  try {
    if (!b64 || typeof b64 !== "string") {
      return {
        ok: false,
        success: false,
        error: `Screenshot not saved: the ${result.method || "browser"} lane returned no image data for ${target}.`,
      };
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const buf = Buffer.from(String(b64).replace(/^data:[^;]+;base64,/, ""), "base64");
    if (!buf.length)
      return { ok: false, success: false, error: `Screenshot not saved: empty image buffer for ${target}.` };
    fs.writeFileSync(target, buf);
    const out = { ...result };
    delete out.screenshot;
    delete out.image;
    delete out.base64;
    return { ...out, path: target, bytes: buf.length, saved: true };
  } catch (e) {
    return { ok: false, success: false, error: `Screenshot not saved to ${target}: ${e.message}` };
  }
}

// Mixin-local (Wave-3 split: tool-executor.js module scope is NOT visible here)
const socialReader = require("../tools/social-readers");
const reader = require("../tools/urltomarkdown-reader");

// ── Search provider key ordering ──────────────────────────────────────
// Pure + exported so the ordering contract is testable by BEHAVIOUR rather than
// by grepping this file's source text (T-005). Priority: dedicated search config
// first, then the user's configured apiKeys order. DDG/Google-Electron is the
// unconditional floor inside tieredSearch and is deliberately NOT in this list.
function buildSearchProviderKeys(config) {
  const cfg = config || {};
  const searchEnh = cfg.security?.enhancements?.search || cfg.enhanced?.webSearch || {};
  const SEARCH_CAPABLE = new Set([
    "brave",
    "perplexity",
    "openai",
    "google",
    "gemini",
    "zai",
    "zai-coding",
    "glm",
    "xai",
    "x-ai",
    "grok",
    "serper",
    "tavily",
    "anthropic",
    "claude",
    "qwen",
    "dashscope",
    "alibaba",
    "openrouter",
    "moonshot",
    "kimi",
    "custom",
  ]);
  const webSearchKeys = [];
  const seen = new Set();

  // endpoint is optional — only used for provider==='custom' (user-supplied URL)
  const addKey = (provider, key, endpoint = null) => {
    const dedupeId = key || endpoint;
    if (!provider || !dedupeId || seen.has(dedupeId)) return;
    if (!SEARCH_CAPABLE.has(provider)) return;
    seen.add(dedupeId);
    webSearchKeys.push({ provider, key, ...(endpoint ? { endpoint } : {}) });
  };

  // 1. Dedicated search config (highest priority — user explicitly chose this)
  // [2026-11-08 P1 Boss directive] Slot 0 is reserved for an EXPLICIT provider
  // choice only. `enhanced.webSearch` (the legacy single-key field) stores
  // { enabled, apiKey } with NO provider, and the old `|| "brave"` default
  // silently promoted that key to the front of every search — so a user holding
  // an OpenAI/Perplexity key still had Brave run first. When the provider is not
  // stated we now let the key join the performance ranking at its natural slot.
  let dedicatedEntry = null;
  const _declaredProvider = searchEnh.provider || null;
  if (searchEnh.apiKey && _declaredProvider && _declaredProvider !== "serpapi") {
    const prov = _declaredProvider;
    const before = webSearchKeys.length;
    addKey(prov, searchEnh.apiKey, prov === "custom" ? searchEnh.endpoint || null : null);
    if (webSearchKeys.length > before) dedicatedEntry = webSearchKeys[webSearchKeys.length - 1];
  } else if (searchEnh.apiKey) {
    // Provider-unspecified search key (legacy enhanced.webSearch shape): still
    // usable, just not privileged. Brave is the only key format that field ever
    // held, so infer brave without granting it the front slot.
    addKey("brave", searchEnh.apiKey, null);
  }

  // 2. General API keys — save order collected first, then performance-ranked below
  for (const k of config.apiKeys || []) {
    if (!k?.key || !k?.provider) continue;
    // Skip keys marked exclusively for image/video generation. A key whose
    // useFor names search explicitly must still be used HERE — the previous
    // chat-only test dropped it and the user's search key never ran.
    if (Array.isArray(k.useFor) && k.useFor.length > 0) {
      const u = k.useFor.map((x) => String(x).toLowerCase());
      const usableForSearch =
        u.includes("chat") || u.includes("search") || u.includes("web") || u.includes("websearch");
      if (!usableForSearch) continue;
    }
    // custom + qwen family: carry the saved endpoint/baseURL into the entry so
    // the adapter calls the user's actual configured endpoint (region-aware).
    addKey(
      k.provider,
      k.key,
      ["custom", "qwen", "dashscope", "alibaba"].includes(k.provider) ? k.baseURL || k.endpoint || null : null,
    );
  }

  // 3. Performance ranking (Boss directive 2026-11-08): scan the highest-performing
  // web-search provider first no matter how the keys were saved. The dedicated
  // search config (slot 0, explicit user choice) always stays in front.
  // LLM-grounded search (answer+citations) > dedicated SERP APIs > regional/chat search.
  // [2026-11-08 P1] Ranked by real web-search QUALITY (answer synthesis +
  // citation fidelity + index coverage), not by how easy each API is to call:
  //   tier A  purpose-built / grounded answer engines with native citations
  //   tier B  dedicated SERP indexes (raw Google/Brave results, no synthesis)
  //   tier C  chat-model "search plugins" (weaker grounding, higher 429 rate)
  const PERFORMANCE_ORDER = [
    "perplexity",
    "openai",
    "google",
    "gemini",
    "anthropic",
    "claude",
    "xai",
    "x-ai",
    "grok",
    "serper",
    "brave",
    "tavily",
    "openrouter",
    "moonshot",
    "kimi",
    "zai",
    "zai-coding",
    "glm",
    "qwen",
    "dashscope",
    "alibaba",
    "custom",
  ];
  const rank = (p) => {
    const i = PERFORMANCE_ORDER.indexOf(p);
    return i === -1 ? PERFORMANCE_ORDER.length : i;
  };
  const head = dedicatedEntry ? [dedicatedEntry] : [];
  const tail = webSearchKeys.filter((k) => k !== dedicatedEntry);
  tail.sort((a, b) => rank(a.provider) - rank(b.provider)); // stable sort keeps alias order
  return [...head, ...tail];
}

// ── OS ("Your Browser") lane coverage ────────────────────────────────────────
// [P3-7 2026-10-27] The AppleScript/CLI lane against the user's REAL browser
// implements exactly these five actions. Every other tool in the web_* family
// (web_agent_* session tools, html/links/wait/google-search) has NO OS
// implementation. Before this gate, browserMode="user" dispatched all 27
// declared web tools to the OS lane and 22 of them answered
// `Tool 'x' not yet supported in OS Browser mode.` in ~3ms — while the tool
// prompt actively pushes web_agent_start as the primary lane, so real tasks
// died on a white turn (fleet audit: Eric 2026-10-26 14:25Z + 14:33Z, Google
// app-password login, 3ms "failures" with zero progress).
// Unsupported tools now FALL THROUGH to the Playwright / YOY-browser lane that
// already implements them (tools/web-browser facade = AGENT_TOOLS + TOOLS).
const OS_BROWSER_TOOLS = new Set([
  "web_navigate",
  "web_get_text",
  "web_screenshot",
  "web_click",
  "web_type",
  "web_select",
]);

// [P3-164 2026-11-01] A REFUSED fetch is not a transport failure — and it must
// fall through to the reader instead of dead-ending on four words.
//
// Fleet evidence (24 h, window opened 2026-11-01T07:30Z): seven `web_fetch`
// rows, every one `HTTP 403: Forbidden`, every one a public government page —
// nsw.gov.au, sa.gov.au, cbos.tas.gov.au, buildingstandards.tas.gov.au,
// environment.nt.gov.au, nt.gov.au, vba.vic.gov.au — spread across 20 hours
// (2026-10-31T07:03Z → 2026-11-01T03:03Z, Fay). Seven turns, zero content, and
// nothing in the answer said "the site is filtering automation, stop re-sending
// it".
//
// The reader fallback (r.jina.ai, which retries from a different network
// identity and returns markdown) was ALREADY in this function — but only in the
// `catch` branch, and a 403 does not throw: `fetch()` resolves. So every refusal
// status skipped the one path that could have worked, and the agent got the
// barest possible string. Both halves are fixed here: refuse → try reader → say
// what happened and what will not help.
function _isRefusalStatus(status) {
  return (
    status === 401 ||
    status === 403 ||
    status === 406 ||
    status === 429 ||
    status === 451 ||
    (typeof status === "number" && status >= 500)
  );
}

async function _tryReader(url, maxChars = 12000) {
  try {
    const r = await reader.fetch(url, { maxChars });
    const content = r?.success && typeof r.content === "string" ? r.content.trim() : "";
    return content.length >= 50 ? content : "";
  } catch (e) {
    dlog("[webFetch] reader fallback after refusal failed:", e?.message);
    return "";
  }
}

function _refusalAdvice(status) {
  return (
    "\n\nNOTHING WAS READ — the page itself was never delivered, so this is not its content and not a " +
    "partial result.\n" +
    `WHY: HTTP ${status} is the server refusing this client (bot wall, rate limit, geo or login wall) — it is ` +
    "not a broken URL and not a timeout, so re-sending the SAME url to web_fetch usually returns the same " +
    `status: do not spend another turn on it. The reader fallback (urltomarkdown) was already tried and did not ` +
    "get through either.\n" +
    "INSTEAD: open the page in the browser lane (a real browser session is what these sites check for), " +
    "take the same fact from another source, or ask the user to paste the content."
  );
}

// One owner for "this HTML was not extractable, so strip it by hand". The same
// five-replace chain was copy-pasted into two catch branches of _webFetch.
function _htmlToPlainText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function applyWebMixin(ToolExecutor) {
  // [2026-12-24 LANE-PIN] Set by the browser meta-tools (automate_browser /
  // control_user_browser) so the injected web_* family actually runs in the lane
  // the agent declared. Without it the DUAL-TRACK exposure was cosmetic: every
  // web_* call still routed off security.browserMode, so in "user" mode a research
  // look-up grabbed the window the user was working in.
  ToolExecutor.prototype.setBrowserLanePin = function (lane) {
    this._browserLanePin = lane === "yoy" || lane === "user" ? lane : null;
    return this._browserLanePin;
  };
  // [2026-12-24 LANE-WORKFLOW] session tools that attach to the USER's live Chrome — same
  // lane rule as the governance family: refused while the turn is pinned to the backend.
  const _USER_LANE_SESSION_TOOLS = new Set(["web_attach_live", "web_open_logged_in"]);
  ToolExecutor.prototype._webBrowser = async function (toolName, args) {
    try {
      if (this._browserLanePin === "yoy" && _USER_LANE_SESSION_TOOLS.has(toolName)) {
        return {
          success: false,
          ok: false,
          code: "lane-mismatch",
          error:
            `${toolName} attaches to the user's real Chrome, but this turn is pinned to the YOY backend ` +
            `lane (Playwright). Use web_navigate / web_get_text in this lane, or call control_user_browser ` +
            `first if the user's own browser is genuinely needed.`,
        };
      }
      // PR #88 — route to OS browser controller when user has picked "Your Browser" tier
      const sec = (this.loadConfig ? this.loadConfig() : {})?.security || {};
      // Browser routing — auto-cascade for best experience
      // "user"     → OS browser controller (AppleScript/CLI)
      // "cdp"      → CDP browser (real Chrome with debug port)
      // "auto"     → CDP cascade (tries CDP first, falls back to Playwright)
      // "isolated" → Playwright sandbox (default — safe, no user data)
      // "off"      → no browser
      // [SITE-CONSENT 2026-12-13] Default MUST be "isolated". It used to be
      // "auto", which cascades into the user's REAL profile clone — so an
      // unset setting made the router silently use the user's identity while
      // the Security UI displayed "YOY Browser". Every other consumer
      // (cdp-launch, security UI) already defaults to "isolated"; this is the
      // one that decides routing, so it is the one that had to match.
      // [2026-12-24 LANE-PIN] the declared lane wins over the saved setting.
      // [2026-12-24 LANE-WORKFLOW] Pin wins: automate_browser pins "yoy" (research
      // never grabs the user's window), control_user_browser pins "user".
      // [2026-12-24 LANE-FIX] With NO pin the SAVED setting decides — it must not
      // collapse to "isolated". The Security tab lets the user pick "My Browser";
      // the UI (security-safety.js), tool-composition.js and file-ops-url-media.js
      // all still read security.browserMode, so ignoring it here made the agent
      // believe it drove the user's real Chrome while a fresh backend browser
      // answered: 0 user tabs, no logins, "完全做唔到嘢" (Boss 2026-12-24 18:03).
      const _pin = this._browserLanePin === "yoy" ? "isolated" : this._browserLanePin === "user" ? "user" : null;
      const browserMode = _pin || sec.browserMode || "isolated";
      // [2026-11-02 L3-u003] PLATFORM GUARD — "Your Browser" (OS Control) is
      // AppleScript = macOS only. On Windows/Linux a stored browserMode:"user"
      // made EVERY web_* call return a dead-end error ("only available on
      // macOS") even though bundled Playwright Chromium was installed and
      // healthy — the agent then reported "Playwright missing" while Playwright
      // was fine. Never dead-end: detect availability and cascade instead.
      let _osAvailable = false;
      if (browserMode === "user") {
        try {
          _osAvailable = require("../runtime/browser-controller").isAvailable() === true;
        } catch (e) {
          _osAvailable = false;
          // Not fatal: OS control is simply unavailable on this host (non-darwin
          // or automation permission not granted). Log it so the reason is not
          // destroyed — this used to be a silent catch.
          dlog("[webBrowser] OS control unavailable:", e && e.message);
        }
      }
      // "user" only owns the five actions the OS lane can actually perform; the
      // rest (and the whole lane when OS control is unavailable) fall through to
      // the YOY Browser cascade instead of returning a dead-end error.
      const osFallback = browserMode === "user" && (!OS_BROWSER_TOOLS.has(toolName) || !_osAvailable);
      if (browserMode === "user" && !osFallback) {
        const r = await this._webBrowserOS(toolName, args);
        // Normalize OS result shape for AI consumption (ok -> success) — same
        // contract as the CDP path below. [2026-10-25 fleet audit] Without this,
        // every OS Browser SUCCESS returned success:undefined → tool-executor
        // logged it as a failure with an EMPTY error (39 rows/14h on Brian:
        // web_navigate/web_get_text that actually worked) and the agent saw a
        // false failure and retried good work.
        if (r && typeof r === "object" && r.success === undefined) {
          r.success = r.ok !== false;
        }
        return r;
      }
      // [2026-11-03 Alex] osFallback must NOT be forced through the CDP lane:
      // _webBrowserCDP only implements the low-level web_* primitives, so every
      // web_agent_* tool came back "Unknown web tool: web_agent_scroll" instead
      // of reaching the YOY-browser cascade that actually implements it (P3-7
      // contract). Let osFallback fall through to the cascade below — markLane()
      // already labels that honestly. The _osAvailable guard above is what stops
      // the Windows "only available on macOS" dead-end.
      if (browserMode === "cdp" || browserMode === "auto") {
        const r = await this._webBrowserCDP(toolName, args);
        // Normalize CDP result shape for AI consumption (ok -> success)
        if (r && typeof r === "object" && r.success === undefined) {
          r.success = r.ok !== false;
        }
        // Honest lane label — one owner decides what the agent is told about where this ran.
        return _markLane(r, { osFallback, toolName, method: r && r.method });
      }

      const webBrowser = require("../tools/web-browser");
      // Honest lane label: the agent must not believe it just drove the user's
      // real browser when the action actually ran in YOY's own isolated one.
      const markLane = (res) => _markLane(res, { osFallback, toolName, method: "isolated" });
      // Wire Wave 3/4 callbacks on every call (idempotent — callbacks are module-level vars)
      if (typeof webBrowser.setBrowserAgentCallbacks === "function") {
        webBrowser.setBrowserAgentCallbacks({
          captchaCallback: this.browserAgentCaptchaCallback,
          getProfileCallback: this.browserAgentGetProfile,
          getPriceMonitorsCallback: this.browserAgentGetMonitors,
          savePriceMonitorsCallback: this.browserAgentSaveMonitors,
        });
      }
      let result = await webBrowser.runTool(toolName, args || {});
      // [win#984 port] a requested file must actually exist before this is reported as done.
      if (toolName === "web_screenshot") result = materializeScreenshot(result, args || {});

      // [2026-12-24 LIVE-CARD] Chatroom mirror of the backend (headless) browser.
      // One frame per backend action so the user SEES what YOY's own browser is
      // doing, instead of a browser silently appearing on their screen.
      // Fail-open: a card failure must never fail the browser action itself.
      try {
        if (typeof this.browserAgentLiveCardCallback === "function") {
          const browserLiveCard = require("../runtime/sdk/browser-live-card");
          let host = "";
          try {
            if (args && args.url) host = new URL(String(args.url)).hostname.toLowerCase();
          } catch (e) {
            host = ""; // unparseable target — the card simply omits the site
            logger.debug("[web-tools] live card: unparseable url target", (e && e.name) || "parse");
          }
          this._browserLiveStep = (this._browserLiveStep || 0) + 1;
          browserLiveCard.emitLiveCard(this.browserAgentLiveCardCallback, {
            site: host,
            what: String(toolName || ""),
            outcome:
              !result || typeof result !== "object"
                ? "failed"
                : result.ok || result.success
                  ? result.loginWall === true
                    ? "login"
                    : "ok"
                  : "failed",
            step: this._browserLiveStep,
          });
          // Login wall reached — ask the user once. The ask card is secret-free by
          // construction: whatever the user types is never carried in the payload.
          if (result && result.loginWall === true) {
            browserLiveCard.emitLoginAskCard(this.browserAgentLiveCardCallback, {
              site: host,
              account: String((args && (args.account || args.username || args.email)) || ""),
              toolName: String(toolName || ""),
              reason: "login wall reached — the backend browser cannot continue without you",
            });
          }
        }
      } catch (e) {
        logger.debug("[web-tools] live card skipped:", (e && e.message) || e);
      }

      // ── Browser Agent Confirmation Gate ─────────────────────────────────
      // web_agent_confirm returns confirmationRequired:true — pause and ask the user
      if (result.confirmationRequired === true) {
        if (this.browserAgentConfirmCallback) {
          const requestId = `ba_confirm_${Date.now()}`;
          const approved = await this.browserAgentConfirmCallback({
            requestId,
            action: result.action || "Browser action",
            summary: result.summary || "YOY is about to perform an action in your browser.",
            details: result.details || {},
          });
          if (approved) {
            return markLane({
              success: true,
              approved: true,
              message: "User approved — proceed with the action.",
            });
          } else {
            return markLane({
              success: true,
              approved: false,
              message: "User cancelled — do not proceed. Report this to the user.",
            });
          }
        }
        // No callback wired (non-desktop context) — return the request object for AI to relay
        const { ok, ...rest } = result;
        return markLane({ success: true, ...rest });
      }

      if (result.ok || result.success) {
        // Strip the 'ok' key, return clean result for AI consumption
        const { ok, ...rest } = result;
        return markLane({ success: true, ...rest });
      }
      return markLane({ success: false, error: result.error || "Browser tool failed" });
    } catch (e) {
      return {
        success: false,
        error: "Browser automation error: " + e.message,
      };
    }
  };

  // ── PR #88: OS Browser Control (macOS AppleScript — user's real browser) ────
  ToolExecutor.prototype._webBrowserOS = async function (toolName, args) {
    const bc = require("../runtime/browser-controller");
    if (!bc.isAvailable()) {
      return {
        success: false,
        error: "Your Browser (OS Control) is only available on macOS. Switch to YOY Browser in Settings → Security.",
      };
    }
    try {
      switch (toolName) {
        case "web_navigate":
          return await bc.navigate(args.url);
        case "web_get_text":
          return await bc.getText();
        case "web_screenshot":
          return await bc.screenshot();
        case "web_click":
          return await bc.click(args.selector);
        case "web_type":
          return await bc.typeText(args.selector, args.text);
        case "web_select":
          return await bc.selectOption(args.selector, {
            value: args.value,
            label: args.label,
            index: args.index,
          });
        default:
          // Defensive only: _webBrowser now routes non-OS tools to YOY Browser
          // before reaching here (P3-7). Keep the branch actionable in case a
          // caller invokes the OS lane directly.
          return {
            success: false,
            error:
              `Tool '${toolName}' has no "Your Browser" (OS) implementation. ` +
              `Supported in Your Browser mode: ${[...OS_BROWSER_TOOLS].join(", ")}. ` +
              `Call one of those, or use YOY Browser mode (Settings → Security) for web_agent_* session tools.`,
          };
      }
    } catch (e) {
      return { success: false, error: `OS Browser error: ${e.message}` };
    }
  };

  // ============================================
  // WEB SEARCH & FETCH — Always available, no security gating (v1.5.85)
  // ============================================
  // Phase 2 — CDP Browser (Real Chrome via DevTools Protocol)
  // Session-bridge dispatcher — [debt row 192] verbatim owner of the W3-WIRED
  // live-browser session tools, extracted from _webBrowserCDP (CC43→≤30).
  // (browser-registry + read-only attach + consent-gate). This wiring kills
  // the login-wall: read the REAL logged-in tabs, no clean isolated profile.
  ToolExecutor.prototype._webSessionTool = async function (toolName, args) {
    const lb = require("../tools/live-browser");
    const sb = require("../tools/session-bridge");
    const a0 = args || {};

    if (toolName === "web_list_browsers") return { success: true, browsers: lb.listBrowsers() };

    // W36 — capability explanation for any channel (Telegram-friendly tiers).
    if (toolName === "web_browser_capabilities") {
      return { success: true, ...sb.describeAvailability() };
    }

    // W36 — Tier 2: make a LOGGED-IN browser reachable.
    //   attach  → zero risk, browser already has a debug port
    //   clone   → private copy of the profile, live browser untouched (default)
    //   profile → real profile + debug port, requires browser quit + consent
    if (toolName === "web_open_logged_in") {
      // W37: a one-tap Approve on Telegram persists a grant, so the retry
      // after the tap succeeds without asking the user a second time.
      const consentStore = require("../chatroom/telegram-consent");
      const CLONE_SCOPE = consentStore.SCOPES.BROWSER_PROFILE_CLONE;
      const PROFILE_SCOPE = consentStore.SCOPES.BROWSER_REAL_PROFILE;
      const explicitConsent = a0.consent === true;
      const grantedConsent = !explicitConsent && consentStore.hasGrant(CLONE_SCOPE);

      const r = await sb.openLoggedInBrowser({
        browser: a0.browser || "chrome",
        port: a0.port,
        consent: explicitConsent || grantedConsent,
        allowProfileLaunch: a0.allowProfileLaunch === true,
        forceStrategy: a0.strategy || null,
      });

      // Surface WHICH scope needs approval so the channel can render a
      // one-tap prompt instead of making the user type "yes".
      if (r && r.code === "CONSENT_REQUIRED") {
        const wantsRealProfile = a0.allowProfileLaunch === true || r.strategy === "profile";
        return {
          success: false,
          ...r,
          consentRequired: true,
          consentScope: wantsRealProfile ? PROFILE_SCOPE : CLONE_SCOPE,
          grantSource: grantedConsent ? "persisted-grant" : null,
          hint:
            "Render a one-tap Approve/Deny prompt with telegram.requestConsent({ scope, question, details }). " +
            "The tap persists a grant; then re-call this tool and it will proceed.",
        };
      }

      return r.ok
        ? { success: true, ...r, consentGranted: explicitConsent || grantedConsent }
        : { success: false, ...r };
    }

    // web_attach_live — guard against YOY's OWN headless endpoint.
    // Before W36 this silently "succeeded" against the Playwright
    // chrome-headless-shell on 9222 (zero user logins) and then died at the
    // first authenticated page. That false positive is now impossible.
    const port = a0.port || sb.DEFAULT_PORT;
    const owner = sb.describeEndpointOwner(port);
    if (owner.yoyOwned) {
      return {
        success: false,
        code: "YOY_OWN_ENDPOINT",
        browser: a0.browser || "Chrome",
        port,
        endpointOwner: owner,
        error: `Port ${port} belongs to YOY's own isolated headless browser (${owner.command || "headless"}). None of your logins exist there.`,
        nextStep:
          "Call web_open_logged_in with consent:true — YOY will build a private clone of your real profile and attach to that.",
      };
    }
    const r = await lb.readTabs(a0.browser || "Chrome", port);
    return r.ok ? { success: true, ...r } : { success: false, ...r };
  };

  // CDP primitives dispatcher — [debt row 192] verbatim owner of the low-level
  // web_* primitives switch, extracted from _webBrowserCDP (CC43→≤30).
  ToolExecutor.prototype._webCdpTool = async function (toolName, args) {
    const cdp = require("../tools/browser-cascade");
    const a = args || {};

    switch (toolName) {
      case "web_navigate":
        return await cdp.navigate(a.url);
      case "web_get_text": {
        // Try structured page representation first (Phase 1 integration)
        const rep = await cdp.getPageRepresentation();
        if (rep.ok) return rep;
        return await cdp.getText();
      }
      case "web_get_page_representation":
        return await cdp.getPageRepresentation();
      case "web_get_html":
        return await cdp.getHTML();
      case "web_screenshot": {
        const r = await cdp.screenshot();
        const m = materializeScreenshot(r, a);
        if (m && typeof m === "object" && m.success === undefined) m.success = m.ok !== false;
        return m;
      }
      case "web_click":
        return await cdp.click(a.selector);
      case "web_type": {
        const result = await cdp.type(a.selector, a.text);
        if (a.submit && result.ok) {
          // [FIX 2026-09-13] Enter keydown on the input often fails on React
          // forms (framework swallows synthetic events). Try in order:
          // 1) click the form's submit button (most reliable),
          // 2) requestSubmit() on the owning form,
          // 3) Enter keydown as last resort.
          await cdp.executeJS(
            `(() => {
                const el = document.querySelector(${JSON.stringify(a.selector)});
                if (!el) return;
                const form = el.closest('form');
                const btn = form && form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
                if (btn && !btn.disabled) { btn.click(); return; }
                if (form && form.requestSubmit) { form.requestSubmit(); return; }
                el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
              })()`,
          );
        }
        return result;
      }
      case "web_search_google": {
        const navResult = await cdp.navigate(`https://www.google.com/search?q=${encodeURIComponent(a.query)}`);
        if (!navResult.ok) return navResult;
        await new Promise((r) => setTimeout(r, 1500));
        return await cdp.getPageRepresentation();
      }
      case "web_extract_links": {
        const result = await cdp.executeJS(`
            JSON.stringify([...document.querySelectorAll('a[href]')].slice(0, 30).map(a => {
              const href = a.href;
              const text = (a.textContent || '').trim().substring(0, 60);
              return { text, url: href };
            }).filter(l => l.url && !l.url.startsWith('javascript:')))
          `);
        const links = (() => {
          if (typeof result.result !== "string") return [];
          const _p = tryParseExternalJson(result.result, "web-links");
          return _p.ok && Array.isArray(_p.value) ? _p.value : [];
        })();
        return { ok: true, links, count: links.length };
      }
      case "web_wait_for": {
        // Poll for element existence
        const timeout = a.timeout || 10000;
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const exists = await cdp.executeJS(`!!document.querySelector(${JSON.stringify(a.selector)})`);
          if (exists.result)
            return {
              ok: true,
              message: `Element "${a.selector}" is visible`,
            };
          await new Promise((r) => setTimeout(r, 500));
        }
        return { ok: false, error: `Timed out waiting for "${a.selector}"` };
      }
      // [2026-12-24 WEB-UPLOAD] file input upload — the browser engine could
      // already do it (cdp-browser.uploadFileToInput) but no tool exposed it,
      // so every "attach a file" step dead-ended on the OS file dialog.
      case "web_upload": {
        const files = Array.isArray(a.filePaths) ? a.filePaths : Array.isArray(a.files) ? a.files : null;
        // [2026-12-25 GAP-B] selector is OPTIONAL: omit it and the engine discovers
        // the page's <input type=file> (document, open shadow roots, same-origin
        // iframes). Passing an empty/whitespace string is still a malformed arg.
        if (a.selector !== undefined && a.selector !== null && typeof a.selector !== "string") {
          return { ok: false, code: "BAD_ARGS", error: "selector must be a CSS string when provided" };
        }
        if (typeof a.selector === "string" && a.selector.trim().length === 0) {
          return { ok: false, code: "BAD_ARGS", error: "selector must not be empty (omit it to auto-discover)" };
        }
        if (!files || files.length === 0) {
          return {
            ok: false,
            code: "BAD_ARGS",
            error: "filePaths must be a non-empty array of absolute local paths",
          };
        }
        return await cdp.upload(a.selector, files);
      }
      // [2026-12-24 WEB-DRAGDROP] trusted drag & drop between two viewport
      // points. The engine (cdp-browser.dragDropTo -> drag-drop.js) already
      // existed with a JS-synthesis fallback; nothing exposed it to the model.
      case "web_drag_drop": {
        for (const [k, v] of Object.entries({ fromX: a.fromX, fromY: a.fromY, toX: a.toX, toY: a.toY })) {
          if (!Number.isFinite(v)) {
            return { ok: false, code: "BAD_ARGS", error: `${k} must be a finite number (viewport CSS px)` };
          }
        }
        // [2026-12-25 GAP-C] filePaths rides through to CDP dragData.files so a
        // real file can actually be dropped on a file drop zone.
        return await cdp.dragDrop({
          fromX: a.fromX,
          fromY: a.fromY,
          toX: a.toX,
          toY: a.toY,
          step: a.step,
          dwell: a.dwell,
          data: a.data,
          filePaths: a.filePaths,
        });
      }
      default:
        return { success: false, error: `Unknown web tool: ${toolName}` };
    }
  };

  // Thin sequencer — [debt row 192] routes session-bridge tools to
  // _webSessionTool, low-level CDP primitives to _webCdpTool; owns the
  // top-level error boundary (verbatim catch from the original CC43 body).
  ToolExecutor.prototype._webBrowserCDP = async function (toolName, args) {
    const SESSION_TOOLS = new Set([
      "web_list_browsers",
      "web_attach_live",
      "web_open_logged_in",
      "web_browser_capabilities",
    ]);
    try {
      if (SESSION_TOOLS.has(toolName)) return await this._webSessionTool(toolName, args);
      return await this._webCdpTool(toolName, args);
    } catch (e) {
      return { success: false, error: `CDP browser error: ${e.message}` };
    }
  };

  ToolExecutor.prototype._webSearch = async function (query, count) {
    if (!query) return { success: false, error: "No search query provided" };
    const numResults = Math.min(10, Math.max(1, count || 5));

    const config = this.loadConfig();
    const searchEnh = config.security?.enhancements?.search || config.enhanced?.webSearch || {};

    // ── Build ordered web-search key list (same scan-in-order pattern as image gen) ──
    //
    // Priority:
    //   1. Dedicated web-search config (Skills → Web Search tab) — user explicitly set this
    //   2. All API keys in user's preference order — auto-detect which support web search
    //
    // Supported providers: brave, perplexity, openai, google/gemini, zai/glm, xai/grok, serper, tavily, custom
    // DDG + Google Electron is the unconditional FLOOR — wired inside tieredSearch.
    // It is NOT in this key list; it always runs when all API keys fail or none configured.

    const webSearchKeys = buildSearchProviderKeys(config);

    // ── Dispatch to tiered search (API keys → DDG+Google floor) ──────────────
    try {
      const { tieredSearch } = require("../tools/search-tiered");
      // #3 — pass the user's UI language so search backends can gate engines
      // exactly. Falls back to query-script detection when unset.
      const uiLang =
        (config.ui && config.ui.language) || (config.settings && config.settings.language) || config.language || null;
      const result = await tieredSearch(query, numResults, null, {
        webSearchKeys,
        lang: uiLang,
      });
      if (result.success && result.message) {
        let message = result.message;
        let placesVerified = false;
        // ── Wave 3: Google Places verification for place-related queries ─────
        // Splice authoritative open/closed + hours ABOVE web results so the
        // LLM reads live Google data before any stale directory snippet.
        try {
          const { verifyPlaceBlock } = require("../tools/place-verify");
          const pv = await verifyPlaceBlock(query, config);
          placesVerified = !!(pv && pv.verified);
          if (placesVerified && pv.block) {
            message = pv.block + "\n\n" + message;
          }
        } catch (pvErr) {
          logger.debug("[PlaceVerify] skip:", pvErr.message);
        }
        return {
          success: true,
          message,
          resultCount: result.resultCount,
          tier: result.tier,
          placesVerified,
          results: result.results || [],
        };
      }
      if (result.error) {
        return { success: false, error: result.error };
      }
    } catch (e) {
      logger.debug("[WebSearch] Tiered search error:", e.message);
    }

    return {
      success: false,
      error: "Web search unavailable — check your internet connection.",
    };
  };

  ToolExecutor.prototype._webFetch = async function (url) {
    if (!url) return { success: false, error: "No URL provided" };
    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;

    // P1-4: Social Reader Pre-filter — try Reddit/YouTube/Twitter/RSS/HN before generic fetch
    try {
      const socialResult = await socialReader.readSocial(url);
      if (socialResult?.content) {
        return {
          success: true,
          message: socialResult.content,
          source: socialResult.platform,
        };
      }
    } catch (_socialErr) {
      // expected: social reader may reject unsupported platforms — fall through to generic fetch
      dlog("[webFetch] social reader skipped:", _socialErr?.message);
    }

    try {
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(15000),
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        },
      });
      if (!resp.ok) {
        const status = resp.status;
        const refused = _isRefusalStatus(status);
        if (refused) {
          const viaReader = await _tryReader(url);
          if (viaReader) {
            return {
              success: true,
              message:
                `Content from ${url} — fetched via the urltomarkdown reader because the direct request was refused ` +
                `with HTTP ${status} (the site blocks plain clients; this is the same page, not a substitute):` +
                `\n\n${viaReader}`,
            };
          }
        }
        return {
          success: false,
          error: `HTTP ${status}: ${resp.statusText}` + (refused ? _refusalAdvice(status) : ""),
        };
      }

      const contentType = resp.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const json = await resp.json();
        const text = JSON.stringify(json, null, 2).substring(0, 8000);
        return {
          success: true,
          message: `JSON from ${url}:\n\`\`\`json\n${text}\n\`\`\``,
        };
      }

      let html = await resp.text();
      const rawHtml = html; // P1-2: preserve raw HTML for structured data extraction

      // P0-2: Turndown Extractor — local extraction (Readability → Turndown → Markdown)
      try {
        const extracted = turndownExtractor.extractFromHTML(html, url, {
          maxChars: 12000,
        });
        if (extracted.success && extracted.markdown) {
          // P1-2: Structured data extraction (JSON-LD, OpenGraph, product/article metadata)
          try {
            const structured = structuredExtractor.extract(rawHtml, url);
            if (structured.block) {
              html = structured.block + extracted.markdown;
            } else {
              html = extracted.markdown;
            }
          } catch (_structErr) {
            // best-effort: structured-data extraction is optional — plain markdown is a valid fallback
            html = extracted.markdown;
          }
        } else {
          html = _htmlToPlainText(html);
        }
      } catch (extractErr) {
        dlog("[webFetch] Turndown extraction failed:", extractErr.message);
        html = _htmlToPlainText(html);
      }

      // Reader fallback — _tryReader is the only caller of the reader in this file
      if (html.length < 500) {
        const viaReader = await _tryReader(url);
        if (viaReader.length > html.length) html = viaReader;
      }

      // Truncate to reasonable size
      const maxChars = 12000;
      if (html.length > maxChars) html = html.substring(0, maxChars) + "\n\n...[truncated]";

      return { success: true, message: `Content from ${url}:\n\n${html}` };
    } catch (e) {
      // Primary fetch failed — same single reader owner, not a third copy of it
      const viaReader = await _tryReader(url);
      if (viaReader) {
        return { success: true, message: `Content from ${url} (via Jina Reader):\n\n${viaReader}` };
      }
      return { success: false, error: `Failed to fetch ${url}: ${e.message}` };
    }
  };
}

module.exports = { applyWebMixin, buildSearchProviderKeys };
