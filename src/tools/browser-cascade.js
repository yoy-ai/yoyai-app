/**
 * YOY Browser Cascade Router
 *
 * Same proven pattern as the embedding cascade.
 * Tries each browser control method in order, falls back gracefully.
 *
 * Cascade order:
 *   1. CDP (real Chrome/Edge with user logins) — best, programmatic
 *   2. Playwright (isolated Chromium) — works but no user logins
 *   3. AppleScript (macOS only) — limited but no setup needed
 *   4. Give up gracefully with helpful error
 *
 * Health check: If primary fails, probe it every 5 min to auto-recover.
 */

// Single owner for the quote escape (was esc/esc1/esc2) and for the defensive Safari tab
// read that replaces 4 empty catch blocks: readTab flags `stale`, hostOf never throws.
const escDq = (s) => s.replace(/"/g, '\\"');
// Single owner for the osascript shell-quote escape (was 5 inline .replace twins).
const osaEsc = (s) => s.replace(/'/g, "'\\''");
const JXA_TAB_FIELDS = `function readTab(t) { try { return { url: t.url() || '', title: t.name() || '', stale: false }; } catch (e) { return { url: '', title: '', stale: true }; } }\nfunction hostOf(u) { u = u || ''; const i = u.indexOf('://'); if (i < 0) return ''; const r = u.slice(i + 3); let j = r.length; for (const ch of ['/', '?', '#']) { const k = r.indexOf(ch); if (k >= 0 && k < j) j = k; } return r.slice(0, j).toLowerCase(); }`;

class BrowserCascade {
  constructor() {
    this._cdp = null;
    this._playwright = null;
    this._activeMethod = null; // 'cdp' | 'playwright' | 'applescript' | null
    this._failedMethods = new Set(); // Methods that failed in this session
    this._lastHealthCheck = 0;
    this._healthCheckInterval = 300000; // 5 minutes
    this._logger = console;
    this._initPromise = null; // Lazy init
  }

  // ── Lazy init: auto-initialize on first operation ─────────────────────
  async _ensureInit() {
    if (!this._initPromise) {
      this._initPromise = this.init().catch((e) => {
        this._logger.warn(`[BrowserCascade] init failed: ${e.message}`);
        this._initPromise = null; // Allow retry on next call
      });
    }
    return this._initPromise;
  }

  // ── Initialize: detect what's available and pick best ──────────────────

  async init() {
    // Try to load CDP module
    try {
      this._cdp = require("./cdp-browser");
    } catch (_) {
      // CDP not loadable — cascade starts at a lower tier (surfaced for observability)
      this._logger.debug(`[BrowserCascade] CDP module unavailable: ${(_ && _.message) || _}`);
    }

    // Try to load Playwright
    try {
      const { chromium } = require("playwright");
      this._playwright = chromium;
    } catch (_) {
      // Playwright not loadable — tier skipped (surfaced for observability)
      this._logger.debug(`[BrowserCascade] playwright unavailable: ${(_ && _.message) || _}`);
    }

    // Select initial method
    this._activeMethod = await this._selectBestMethod();
    return this._activeMethod;
  }

  // ── Select best available method ───────────────────────────────────────

  async _selectBestMethod() {
    const candidates = ["cdp", "playwright", "applescript"];

    for (const method of candidates) {
      if (this._failedMethods.has(method)) continue;

      const available = await this._checkMethodAvailable(method);
      if (available) {
        this._logger.log(`[BrowserCascade] Active method: ${method}`);
        return method;
      }
    }

    this._logger.warn("[BrowserCascade] No browser control method available");
    return null;
  }

  async _checkMethodAvailable(method) {
    switch (method) {
      case "cdp":
        if (!this._cdp) return false;
        return this._cdp.isAvailable();

      case "playwright":
        return !!this._playwright;

      case "applescript":
        return process.platform === "darwin";

      default:
        return false;
    }
  }

  // ── Cascade execution: try active method, fall back on failure ─────────

  async _executeWithCascade(operation, ...args) {
    await this._ensureInit();
    const methods = ["cdp", "playwright", "applescript"]
      .filter((m) => !this._failedMethods.has(m))
      // applescript is macOS-only; never attempt it on Windows/Linux
      .filter((m) => m !== "applescript" || process.platform === "darwin");

    // Put active method first
    if (this._activeMethod && methods.includes(this._activeMethod)) {
      methods.sort((a, b) => (a === this._activeMethod ? -1 : 1));
    }

    const errors = [];
    for (const method of methods) {
      try {
        const result = await this._callMethod(method, operation, args);
        if (result && (result.ok === true || result.success === true)) {
          // Success — update active method if it changed
          if (this._activeMethod !== method) {
            this._logger.log(`[BrowserCascade] Switched to ${method} (cascade recovery)`);
            this._activeMethod = method;
          }
          return { ...result, method };
        }
        errors.push(`${method}: ${result?.error || "unknown"}`);
      } catch (e) {
        this._logger.warn(`[BrowserCascade] ${method}.${operation} failed: ${e.message}`);
        errors.push(`${method}: ${e.message}`);
      }
    }

    return { ok: false, error: `All browser methods failed: ${errors.join("; ")}` };
  }

  // ── Route operation to the right method ────────────────────────────────

  async _callMethod(method, operation, args) {
    switch (method) {
      case "cdp":
        return await this._callCDP(operation, args);
      case "playwright":
        return await this._callPlaywright(operation, args);
      case "applescript":
        return await this._callAppleScript(operation, args);
      default:
        throw new Error(`Unknown method: ${method}`);
    }
  }

  // ── CDP operations ─────────────────────────────────────────────────────

  async _callCDP(operation, argList = []) {
    // [FIX 2026-09-15] `args` was referenced undeclared in the clickByRef/typeByRef
    // cases (ReferenceError). Keep the destructure for readability AND keep the raw
    // list for the ref-based operations.
    const [url, selector, text, code] = argList;
    if (!this._cdp) throw new Error("CDP module not loaded");

    switch (operation) {
      case "navigate":
        return await this._cdp.navigate(url);
      case "getText":
        return await this._cdp.getText();
      case "getHTML":
        return await this._cdp.getHTML();
      case "screenshot":
        return await this._cdp.screenshot();
      case "click":
        return await this._cdp.click(selector);
      case "type":
        return await this._cdp.type(selector, text);
      case "executeJS":
        return await this._cdp.executeJS(code);
      case "getPageRepresentation":
        return await this._cdp.getPageRepresentation();
      case "clickByRef":
        return await this._cdp.clickByRef(argList[0]);
      case "typeByRef":
        return await this._cdp.typeByRef(argList[0], argList[1]);
      // [2026-12-24 WEB-UPLOAD] attach local files to <input type=file>.
      // argList is [null, selector, filePaths] — uploadFileToInput is headless-safe
      // and never opens an OS file dialog (DOM.setFileInputFiles).
      case "upload":
        return await this._cdp.uploadFileToInput(argList[1], argList[2]);
      // [2026-12-24 WEB-DRAGDROP] trusted drag & drop on the CDP (real Chrome) lane.
      // argList is [null, spec] — dragDropTo takes one spec param (W7 never-throw).
      case "dragDrop":
        return await this._cdp.dragDropTo(argList[1]);
      default:
        throw new Error(`Unsupported CDP operation: ${operation}`);
    }
  }

  // ── Playwright operations ──────────────────────────────────────────────

  async _callPlaywright(operation, [url, selector, text, code]) {
    // [FIX 2026-10-20 AME C81] web-browser.js has only ever exported
    // { runTool, setBrowserAgentCallbacks }. The former direct method calls
    // (webBrowser.navigate/.getText/.getHTML/.screenshot/.click/.type/
    // .executeJS/.getPageRepresentation) were latent TypeErrors, masked because
    // this tier only runs after CDP is unavailable. Route through the runTool
    // dispatcher with the real registry keys and arg shapes instead.
    const { runTool } = require("./web-browser");

    switch (operation) {
      case "navigate":
        return await runTool("web_navigate", { url });
      case "getText":
        return await runTool("web_get_text");
      case "getHTML":
        return await runTool("web_get_html");
      case "screenshot":
        return await runTool("web_screenshot");
      case "click":
        return await runTool("web_click", { selector });
      case "type":
        return await runTool("web_type", { selector, text });
      case "executeJS": {
        // No JS-eval key exists in the web-browser runTool registry. Use the
        // agent session's Playwright page if one is live; otherwise return
        // ok:false so the cascade falls through to the AppleScript tier
        // (which does support executeJS via "do JavaScript") instead of
        // throwing a TypeError that would kill the whole cascade.
        const { getPage } = require("./web-browser-agent");
        const page = await getPage();
        if (!page) {
          return { ok: false, error: "Playwright tier: no live agent page for executeJS" };
        }
        try {
          const result = await page.evaluate(code);
          return { ok: true, result: result === undefined ? null : result };
        } catch (e) {
          return { ok: false, error: `Playwright evaluate failed: ${e.message}` };
        }
      }
      case "getPageRepresentation":
        return await runTool("web_get_page_representation");
      case "clickByRef":
        return { ok: false, error: "Ref-based targeting only supported in CDP mode" };
      case "typeByRef":
        return { ok: false, error: "Ref-based targeting only supported in CDP mode" };
      // [2026-12-24 WEB-UPLOAD] Playwright tier file upload via page.setInputFiles.
      // For this operation the 3rd slot ("text") carries the filePaths array.
      case "upload": {
        const { getPage } = require("./web-browser-agent");
        const page = await getPage();
        if (!page) {
          return { ok: false, error: "Playwright tier: no live agent page for upload" };
        }
        try {
          // [2026-12-25 GAP-B parity] selector is OPTIONAL here too: when it is
          // omitted the Playwright tier discovers the page's first input[type=file]
          // instead of throwing on an undefined selector. A provided selector
          // still wins, and an empty string stays invalid (old contract kept).
          const hasSelector = typeof selector === "string" && selector.trim().length > 0;
          if (hasSelector) {
            await page.setInputFiles(selector, text);
            return { ok: true, selector, count: Array.isArray(text) ? text.length : 0 };
          }
          if (typeof selector === "string") {
            return {
              ok: false,
              code: "BAD_ARGS",
              error: "selector must not be empty (omit it to auto-discover)",
            };
          }
          const discovered = page.locator('input[type="file"]').first();
          await discovered.setInputFiles(text, { timeout: 3000 });
          return {
            ok: true,
            selector: 'input[type="file"]',
            autoDiscovered: true,
            count: Array.isArray(text) ? text.length : 0,
          };
        } catch (e) {
          return { ok: false, error: `Playwright setInputFiles failed: ${e.message}` };
        }
      }
      // [2026-12-24 WEB-DRAGDROP] Playwright tier drag via real mouse events.
      case "dragDrop": {
        const { getPage } = require("./web-browser-agent");
        const page = await getPage();
        if (!page) return { ok: false, error: "Playwright tier: no live agent page for drag" };
        const dspec = selector || {};
        // [2026-12-25 GAP-C parity] Playwright has no API to attach REAL files to
        // a drag (mouse.move/down/up carries none). Reporting ok:true here would
        // end the cascade with a silent data loss — the files never arrive. Say so
        // explicitly so the cascade can fall through instead of faking success.
        if (Array.isArray(dspec.filePaths) && dspec.filePaths.length > 0) {
          return {
            ok: false,
            code: "UNSUPPORTED_LANE",
            error: "Playwright tier cannot attach files to a drag — file drops need the CDP lane",
          };
        }
        const dfromX = dspec.fromX,
          dfromY = dspec.fromY,
          dtoX = dspec.toX,
          dtoY = dspec.toY;
        if (![dfromX, dfromY, dtoX, dtoY].every(Number.isFinite)) {
          return { ok: false, code: "BAD_COORDS", error: "fromX/fromY/toX/toY must be finite numbers" };
        }
        try {
          const dsteps = Number.isFinite(dspec.step) ? Math.max(1, Math.min(40, dspec.step)) : 8;
          await page.mouse.move(dfromX, dfromY);
          await page.mouse.down();
          for (let i = 1; i <= dsteps; i++) {
            await page.mouse.move(dfromX + ((dtoX - dfromX) * i) / dsteps, dfromY + ((dtoY - dfromY) * i) / dsteps);
          }
          await page.mouse.up();
          return { ok: true, fromX: dfromX, fromY: dfromY, toX: dtoX, toY: dtoY };
        } catch (e) {
          return { ok: false, error: `Playwright drag failed: ${e.message}` };
        }
      }
      default:
        throw new Error(`Unsupported Playwright operation: ${operation}`);
    }
  }

  // ── AppleScript operations (macOS fallback) ────────────────────────────

  async _callAppleScript(operation, [url, selector, text, code]) {
    const { exec } = require("child_process");
    const execAsync = require("util").promisify(exec);

    switch (operation) {
      case "navigate":
        return this._asNavigate(execAsync, url);
      case "getText": {
        const script = `tell application "Safari" to get document of front window as text`;
        const { stdout } = await execAsync(`osascript -e '${script}'`);
        return { ok: true, text: stdout.slice(0, 20000), method: "applescript" };
      }
      case "executeJS": {
        // Requires "Allow JavaScript from Apple Events" enabled
        const escaped = osaEsc(code);
        const script = `tell application "Safari" to do JavaScript "${escaped}" in document 1`;
        try {
          const { stdout } = await execAsync(`osascript -e '${script}'`);
          return { ok: true, result: stdout, method: "applescript" };
        } catch (e) {
          return {
            ok: false,
            error: "AppleScript JS execution failed. Enable: Safari → Develop → Allow JavaScript from Apple Events",
            method: "applescript",
          };
        }
      }
      case "screenshot": {
        // [C763 2026-11-08] gate BEFORE screencapture — see runtime/screen-permission.js
        const _sg = require("../runtime/screen-permission").screenCaptureGate("Safari screenshot");
        if (_sg) return _sg;
        // Use screencapture for Safari window
        const { stdout } = await execAsync(
          "screencapture -x -o /tmp/yoy-browser-screenshot.png && base64 -i /tmp/yoy-browser-screenshot.png",
        );
        return { ok: true, screenshot: stdout, mimeType: "image/png", method: "applescript" };
      }
      // [W34 2026-10-17 SAFARI-TABS] JXA tab management — Safari has no CDP, so
      // listTabs/setActiveTab run via osascript -l JavaScript (JSON in/out).
      // [W35 2026-10-17 FIREFOX-TABS] Firefox tabs merge into the SAME listing via
      // its Remote Agent (fail-open: no Firefox → Safari-only listing, never throws).
      case "listTabs":
        return this._asListTabs(execAsync);
      case "setActiveTab": {
        // [W35] 'ff:'-prefixed ids (or explicit browser:'firefox') route to the
        // Firefox Remote Agent; everything else stays on the Safari path.
        const raw = String(url);
        const isFf = raw.startsWith("ff:");
        if (isFf) {
          try {
            const ff = require("./firefox-remote");
            const r = await ff.activateTab(raw.slice(3));
            if (r.ok) return { ok: true, tabId: raw, tabIndex: r.tabIndex, method: "firefox-remote" };
            return { ok: false, error: "Firefox setActiveTab failed: " + r.error, method: "firefox-remote" };
          } catch (e) {
            return { ok: false, error: "Firefox setActiveTab failed: " + e.message, method: "firefox-remote" };
          }
        }
        const idx = Math.max(1, parseInt(url, 10) || 1);
        const script = `tell application "Safari" to set current tab of front window to tab ${idx}`;
        try {
          await execAsync(`osascript -e '${script}'`);
          return { ok: true, tabIndex: idx, method: "applescript" };
        } catch (e) {
          return { ok: false, error: "Safari setActiveTab failed: " + e.message, method: "applescript" };
        }
      }
      default:
        throw new Error(`AppleScript doesn't support: ${operation}. Use CDP or Playwright.`);
    }
  }

  // ── Navigate: 4-stage cascade; each stage falls through on failure ────────
  async _asNavigate(execAsync, url) {
    const gov = await this._asGovReuse(execAsync, url);
    if (gov.hit) return gov.hit;
    const ff = await this._asFfSameOrigin(execAsync, url);
    if (ff) return ff;
    const safari = await this._asSafariSameOrigin(execAsync, url, gov.audit);
    if (safari) return safari;
    return this._asFrontDoc(execAsync, url, gov.audit);
  }

  // ── Navigate stage 1: lane-governor reuse (fail-open, never blocks) ────
  async _asGovReuse(execAsync, url) {
    // ── [P0-3 G3 2026-11-07] LANE GOVERNOR ─────────────────────────────
    // Before this, the AppleScript lane (Safari + Firefox) reused tabs by its
    // own silent scan: no audit, no identity, no registry sync — so nothing
    // could answer "which browser / which tab / which login" afterwards.
    // Now the lane asks the SAME governor the CDP lane asks. Fail-open: any
    // error leaves the legacy path below completely untouched.
    let _gov = null;
    let _govAudited = false;
    const _auditGovCreate = () => {
      if (_govAudited) return;
      _govAudited = true;
      try {
        require("./lane-governor").auditCreate({
          lane: "applescript",
          wantUrl: url,
          why: "navigate",
          decision: _gov,
        });
      } catch (_) {
        /* audit is best-effort */
      }
    };
    try {
      const laneGov = require("./lane-governor");
      let govTabs = [];
      try {
        const lr = await this._callAppleScript("listTabs", []);
        govTabs = (lr && lr.tabs) || [];
      } catch (_) {
        // Tab probe is best-effort — empty list keeps the governor fail-open
        this._logger.debug(`[BrowserCascade] lane-governor tab probe failed: ${(_ && _.message) || _}`);
        govTabs = [];
      }
      _gov = laneGov.decide({ lane: "applescript", wantUrl: url, tabs: govTabs, why: "navigate" });
      // Cross-app reuse is deliberately forbidden (a Safari tab cannot be
      // driven by Firefox and vice versa) — only act when the governor's hit
      // belongs to a browser this lane can actually drive.
      if (_gov && _gov.governed && _gov.action === "reuse-tab" && _gov.browser === "firefox") {
        const ff = require("./firefox-remote");
        const nav = await ff.navigateTab(_gov.rawId, url);
        if (nav && nav.ok) {
          return {
            hit: {
              ok: true,
              url,
              method: "firefox-remote",
              tabPolicy: "reuse-governed",
              tabId: _gov.tabId,
              governed: true,
              reason: _gov.reason,
            },
            audit: _auditGovCreate,
          };
        }
      }
      if (_gov && _gov.governed && _gov.action === "reuse-tab" && _gov.browser === "safari") {
        const idx = Number(
          String(_gov.tabId || "")
            .split("-t")
            .pop(),
        );
        if (idx > 0) {
          const reuseGovJxa = `function run() {
            const target = "${escDq(url)}";
            const app = Application('Safari');
            if (!app.running()) return 'miss';
            const wins = app.windows();
            if (!wins.length) return 'miss';
            const w = wins[0];
            const tabs = w.tabs();
            const i = ${idx - 1};
            if (i < 0 || i >= tabs.length) return 'miss';
            tabs[i].url = target;
            w.currentTab = tabs[i];
            return 'reused:' + (i + 1);
          }`;
          const { stdout } = await execAsync(`osascript -l JavaScript -e '${osaEsc(reuseGovJxa)}'`);
          if (
            String(stdout || "")
              .trim()
              .startsWith("reused:")
          ) {
            return {
              hit: {
                ok: true,
                url,
                method: "jxa",
                tabPolicy: "reuse-governed",
                reusedTabIndex: idx,
                governed: true,
                reason: _gov.reason,
              },
              audit: _auditGovCreate,
            };
          }
        }
      }
    } catch (_) {
      // Governor failure must never block navigation — fail-open to legacy path
      this._logger.warn(`[BrowserCascade] lane-governor decide failed (fail-open): ${(_ && _.message) || _}`);
      _gov = null; // fail-open — legacy path continues
    }
    return { hit: null, audit: _auditGovCreate };
  }

  // ── Navigate stage 2: Firefox same-origin reuse via Remote Agent ────────
  // Returns final result or null (fall through to Safari reuse).
  async _asFfSameOrigin(execAsync, url) {
    // [W35 2026-10-17 FIREFOX-TAB-REUSE] Firefox has no JXA dictionary, so its
    // same-origin reuse goes through the Remote Agent instead (fail-open: no
    // Firefox / no remote port → falls through to the Safari policy below).
    try {
      const ff = require("./firefox-remote");
      const hit = await ff.findSameOriginTab(url);
      if (hit.ok) {
        const nav = await ff.navigateTab(hit.tab.id, url);
        if (nav.ok) {
          try {
            require("./lane-governor").auditReuse({ lane: "applescript", wantUrl: url, tabId: "ff:" + hit.tab.id });
          } catch (_) {
            /* best-effort */
          }
          return { ok: true, url, method: "firefox-remote", tabPolicy: "reuse-same-origin", tabId: hit.tab.id };
        }
      }
    } catch (_) {
      /* fall through to Safari reuse */
      this._logger.debug(`[BrowserCascade] Firefox same-origin reuse unavailable: ${(_ && _.message) || _}`);
    }
    return null;
  }

  // ── Navigate stage 3: Safari JXA same-origin reuse / first-open ─────────
  // Returns final result or null (fall through to legacy AppleScript policy).
  async _asSafariSameOrigin(execAsync, url, auditCreate) {
    // [W34 2026-10-17 SAFARI-TAB-REUSE] W1 parity for Safari: before touching the
    // front document, scan ALL tabs for a same-origin match and reuse that tab
    // (login sessions preserved, no tab spam). Falls through to the original
    // front-document policy when no tab matches.
    try {
      const reuseJxa = `function run() {
        ${JXA_TAB_FIELDS}
        const target = "${escDq(url)}";
        const host = hostOf(target);
        const app = Application('Safari');
        if (!app.running()) return 'open';
        const wins = app.windows();
        if (!wins.length) return 'open';
        const w = wins[0];
        const tabs = w.tabs();
        for (let i = 0; i < tabs.length; i++) {
          if (host && hostOf(readTab(tabs[i]).url) === host) {
            tabs[i].url = target;
            w.currentTab = tabs[i];
            return 'reused:' + (i + 1);
          }
        }
        return 'front';
      }`;
      const { stdout } = await execAsync(`osascript -l JavaScript -e '${osaEsc(reuseJxa)}'`);
      const verdict = String(stdout || "").trim();
      if (verdict.startsWith("reused:")) {
        return {
          ok: true,
          url,
          method: "jxa",
          tabPolicy: "reuse-same-origin",
          reusedTabIndex: parseInt(verdict.split(":")[1], 10),
        };
      }
      if (verdict === "open") {
        await execAsync(`osascript -e 'tell application "Safari" to open location "${escDq(url)}"'`);
        // [2026-11-09 FIX] No activate — Safari must not steal focus during automation.
        auditCreate();
        return { ok: true, url, method: "jxa", tabPolicy: "first-open" };
      }
    } catch (e) {
      /* fall through to legacy AppleScript policy */
      this._logger.debug(`[BrowserCascade] Safari tab-reuse probe failed: ${(e && e.message) || e}`);
    }
    return null;
  }

  // ── Navigate stage 4: legacy front-document policy (always returns) ─────
  async _asFrontDoc(execAsync, url, auditCreate) {
    // [P1-1 FIX 2026-09-15] `open location` opens a NEW tab every call (tab spam).
    // Reuse the front document instead; only open a new one when Safari has none.
    const q = escDq(url);
    const script = `if application "Safari" is running then
  tell application "Safari"
if (count of documents) > 0 then
  set URL of front document to "${q}"
else
  open location "${q}"
end if
  end tell
else
  tell application "Safari" to open location "${q}"
end if
`;
    await execAsync(`osascript -e '${osaEsc(script)}'`);
    auditCreate();
    return { ok: true, url, method: "applescript", tabPolicy: "reuse-front" };
  }

  // ── listTabs: Safari JXA + Firefox remote merged listing (fail-open) ────
  async _asListTabs(execAsync) {
    const jxa = `function run() {
      ${JXA_TAB_FIELDS}
      const app = Application('Safari');
      if (!app.running()) return JSON.stringify({tabs:[],running:false});
      const wins = app.windows();
      if (!wins.length) return JSON.stringify({tabs:[],running:true});
      const w = wins[0];
      const cur = w.currentTab();
      const curId = cur && cur.id ? cur.id() : null;
      let stale = 0;
      const out = w.tabs().map(function(t, i) {
        const tab = readTab(t);
        if (tab.stale) stale++;
        const tid = t.id ? t.id() : ('safari-t' + (i + 1));
        return { id: 'safari-w0-t' + (i + 1), tabIndex: i + 1, url: tab.url, title: tab.title, active: tid === curId, windowId: 'w0', browser: 'safari' };
      });
      return JSON.stringify({tabs: out, running: true, staleTabs: stale});
    }`;
    let safariTabs = [];
    let safariOk = false;
    try {
      const { stdout } = await execAsync(`osascript -l JavaScript -e '${osaEsc(jxa)}'`);
      const parsed = JSON.parse(stdout.trim() || '{"tabs":[],"running":false}');
      safariTabs = parsed.tabs || [];
      safariOk = true;
      if (parsed.staleTabs)
        this._logger.debug(`[BrowserCascade] listTabs: ${parsed.staleTabs} Safari tab(s) unreadable (closed mid-scan)`);
    } catch (e) {
      /* Safari absent — fail-open, Firefox may still be there */
      this._logger.debug(`[BrowserCascade] listTabs: Safari JXA unavailable: ${(e && e.message) || e}`);
    }
    let ffTabs = [];
    let ffOk = false;
    try {
      const ff = require("./firefox-remote");
      const ffRes = await ff.listTabs();
      if (ffRes.ok) {
        ffTabs = (ffRes.tabs || []).map((t, i) => ({
          ...t,
          id: "ff:" + t.id,
          tabIndex: i + 1,
          browser: "firefox",
        }));
        ffOk = true;
      }
    } catch (_) {
      /* Firefox absent — fail-open */
      this._logger.debug(`[BrowserCascade] listTabs: Firefox remote unavailable: ${(_ && _.message) || _}`);
    }
    if (!safariOk && !ffOk) {
      return {
        ok: false,
        error: "listTabs failed: no Safari (JXA) and no Firefox (remote agent) available",
        method: "jxa+firefox-remote",
      };
    }
    return { ok: true, tabs: [...safariTabs, ...ffTabs], method: "jxa+firefox-remote" };
  }
  // ── Public API (mirrors cdp-browser.js interface) ──────────────────────

  async navigate(url) {
    return this._executeWithCascade("navigate", url);
  }
  async getText() {
    return this._executeWithCascade("getText");
  }
  async getHTML() {
    return this._executeWithCascade("getHTML");
  }
  async screenshot() {
    return this._executeWithCascade("screenshot");
  }
  async click(selector) {
    return this._executeWithCascade("click", null, selector);
  }
  async type(selector, text) {
    return this._executeWithCascade("type", null, selector, text);
  }
  async executeJS(code) {
    return this._executeWithCascade("executeJS", null, null, null, code);
  }
  async getPageRepresentation() {
    return this._executeWithCascade("getPageRepresentation");
  }
  // [W34 2026-10-17 SAFARI-TABS] tab management parity for non-CDP browsers.
  async listTabs() {
    return this._executeWithCascade("listTabs");
  }
  async setActiveTab(index) {
    return this._executeWithCascade("setActiveTab", String(index));
  }
  async clickByRef(ref) {
    return this._executeWithCascade("clickByRef", ref);
  }
  async typeByRef(ref, text) {
    return this._executeWithCascade("typeByRef", ref, text);
  }
  // [2026-12-24 WEB-UPLOAD] attach local files to an <input type=file> in the
  // current page. Runs in whichever browser tier is live (CDP real Chrome →
  // Playwright backend). No OS file dialog is ever opened.
  async upload(selector, filePaths) {
    return this._executeWithCascade("upload", null, selector, filePaths);
  }

  // [2026-12-24 WEB-DRAGDROP] trusted drag & drop between viewport points.
  async dragDrop(spec) {
    return this._executeWithCascade("dragDrop", null, spec);
  }

  // ── Health check: probe failed methods for recovery ────────────────────

  async _healthCheck() {
    const now = Date.now();
    if (now - this._lastHealthCheck < this._healthCheckInterval) return;
    this._lastHealthCheck = now;

    // If we have failed methods, try them again
    if (this._failedMethods.size === 0) return;

    for (const method of this._failedMethods) {
      const available = await this._checkMethodAvailable(method);
      if (available) {
        this._logger.log(`[BrowserCascade] ${method} recovered — removing from failed list`);
        this._failedMethods.delete(method);

        // If recovered method is better than current, switch back
        if (this._isBetterMethod(method, this._activeMethod)) {
          this._activeMethod = method;
          this._logger.log(`[BrowserCascade] Switched back to ${method} (auto-recovery)`);
        }
      }
    }
  }

  _isBetterMethod(a, b) {
    const priority = { cdp: 3, playwright: 2, applescript: 1 };
    return (priority[a] || 0) > (priority[b] || 0);
  }

  // ── Mark a method as failed (called on error) ─────────────────────────

  markMethodFailed(method, error) {
    this._failedMethods.add(method);
    this._logger.warn(`[BrowserCascade] ${method} marked as failed: ${error}`);
  }

  // ── Get current status ────────────────────────────────────────────────

  getStatus() {
    return {
      activeMethod: this._activeMethod,
      failedMethods: Array.from(this._failedMethods),
      cdpAvailable: !!this._cdp,
      playwrightAvailable: !!this._playwright,
      applescriptAvailable: process.platform === "darwin",
    };
  }
}

// Singleton
const instance = new BrowserCascade();
module.exports = instance;
