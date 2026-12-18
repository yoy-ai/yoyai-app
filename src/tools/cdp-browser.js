/**
 * cdp-browser.js — YOY CDP Browser Controller (Phase 2)
 *
 * Connects to the user's REAL Chrome/Edge browser via Chrome DevTools Protocol.
 * Unlike browser-controller.js (AppleScript — limited to macOS), this works
 * cross-platform and provides full programmatic control:
 *   - Navigate, click, type, screenshot
 *   - Access logged-in sessions (cookies, localStorage)
 *   - Execute JavaScript
 *   - Structured page representation
 *
 * Usage:
 *   1. User enables "Real Chrome" mode in Security tab
 *   2. YOY launches Chrome with --remote-debugging-port=9222 (or connects to existing)
 *   3. All web tools route through CDP instead of Playwright headless
 *
 * Requirements: Chrome or Edge installed. No Playwright needed.
 */

const { findChromeBinary } = require("./cdp-chrome-finder"); // AME C44 - pure discovery zone extracted (was in-file L59-147)
const cdpState = require("./cdp-state"); // AME C45 - accessor seam: 12 mutable lets behind get/set (specs/cdp-browser-accessor-spec.md)
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const {
  CDP_PORT,
  isCDPPortOpen,
  ensureChromeWithDebug,
  LAUNCH_FAIL_COOLDOWN_MS,
} = require("./cdp-launch"); // AME C50 - launch family + port infra extracted (blueprint part 1; launchChromeWithDebug internal to part)
const { getCDP, getCDPClient, disconnect, closeCDP } = require("./cdp-session");
const { selectDropdown } = require("./dropdown-atomic");
// [G12/G13 wiring 2026-11-11] These four modules shipped with tests but were
// never required anywhere — dead code, unreachable at runtime. Bind them here.
const { uploadFiles } = require("./file-upload");
const { dragDrop } = require("./drag-drop");
const { scroll } = require("./scroll-primitive");
const { guard } = require("./beforeunload-guard");
const { hover } = require("./hover-primitive");
const { makeWarnOnce, emsg: _emsg } = require("./warn-once-owner"); // single owner for bounded warn-once
const { noteOnce } = require("../runtime/once-log"); // bounded once-per-site swallow trace
const _warnOnce = makeWarnOnce("cdp-browser");

// [DEBT beat 2026-11-20] single owner for the 4 byte-identical facade
// wiring-failure catch envelopes (upload/dragDrop/hover/guardUnload).
function _wiringFail(e) {
  return { ok: false, code: "WIRING_ERROR", reason: String((e && e.message) || e) };
}

// [AME C52] nav/content/modal/login/tab-read family extracted to cdp-nav.js
// (byte-verbatim @ feacca78). Availability, newTab, clickAt and the window
// family stay here. 31-key export facade unchanged - moved names resolve
// through this destructure. _isConnError/_resetClient moved WITH their
// consumers; head catches in newTab/clickAt/listWindows use them via here.
const {
  navigate,
  getText,
  getHTML,
  executeJS,
  screenshot,
  quickCapture,
  cdpPipe,
  captureFailureEvidence,
  click,
  type,
  handleModal,
  getPageRepresentation,
  clickByRef,
  typeByRef,
  clickLoginButtonViaAX,
  getActiveUrl,
  getTitle,
  _suggestLoggedInTabs,
  listTabs,
  setActiveTab,
  _isConnError,
  _resetClient,
} = require("./cdp-nav"); // AME C52 - blueprint part 3/4



// ── Public API — mirrors browser-controller.js interface ──────────────────────

async function isAvailable() {
  const _launchFailedAt = cdpState.get("_launchFailedAt");
  // Honest availability check: Chrome/Edge installed AND the CDP debug port
  // must actually be reachable (or launchable). A binary existing alone is NOT
  // enough — the cascade previously advertised CDP as ready even when the port
  // never bound, forcing a broken connection attempt every time.
  if (findChromeBinary() === null) return false;
  // Port already open → genuinely available.
  // [W25 2026-10-16] This port probe ALSO serves as cooldown early-release:
  // if Chrome came back during cooldown (user relaunched it, or the failure was
  // transient), we detect it here and clear _launchFailedAt — no 5-minute
  // starvation against a perfectly healthy browser.
  if (await isCDPPortOpen()) { cdpState.set("_launchFailedAt", 0); return true; }
  // NOT open → report availability WITHOUT launching.
  // (Launching here meant a fresh Chrome window on every probe — the window-spam
  // bug. Real launching now happens exactly once, lazily, in ensureChromeWithDebug.)
  // If a launch recently failed, report unavailable so the cascade falls back
  // to Playwright instead of retry-looping into more windows.
  if (_launchFailedAt && Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS) return false;
  return true;
}
async function newTab(url) {
  const _cdpPage = cdpState.get("_cdpPage");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  try {
    // [TabGovernor 2026-10-23] Boss pain "agent 亂開新 tab": EVERY creation is
    // arbitrated L1 same-origin → L2 blank placeholder → L3 new+audited.
    // Reuse path switches to the existing tab instead of spawning another.
    // (listTabs/setActiveTab come from the top-level cdp-nav destructure.)
    const governor = require("./tab-governor");
    let listing = [];
    try {
      const l = await listTabs();
      if (l && l.ok && Array.isArray(l.tabs)) listing = l.tabs;
    } catch (e) {
      console.debug("[TabGovernor] listing unavailable — proceeding unaudited:", e.message);
    }
    const decision = await governor.guardNewTab(
      { wantUrl: url || "about:blank", session: "cdp-main", why: "newTab() called", tabs: listing },
      null, // factory unused — cdp.New below is the real creation (audit-only mode)
    );
    if (decision.action === "reuse-tab" || decision.action === "reuse-blank") {
      try {
        const sw = await setActiveTab(decision.tabId);
        if (sw && sw.ok) {
          return {
            ok: true, url, newTab: false, reused: true,
            reusedTabId: decision.tabId, reason: decision.reason, method: "cdp",
          };
        }
      } catch (e) {
        console.debug("[TabGovernor] reuse-switch failed — creating new tab:", e.message);
      }
    }
    const cdp = await getCDP();
    if (cdp && cdp.New) {
      // Open in the SAME browser (keeps the user's profile/session), then
      // re-point the singleton at the new tab so later calls act on it.
      await cdp.New({ url: url || "about:blank", port: CDP_PORT });
      await disconnect();
      return { ok: true, url: url || "about:blank", newTab: true, method: "cdp", reason: decision.reason || "L3" };
    }
    await _cdpPage.navigate({ url: url || "about:blank" });
    return { ok: true, url: url || "about:blank", newTab: true, method: "cdp" };
  } catch (e) {
    if (_isConnError(e)) _resetClient(e.message);
    return { ok: false, error: `CDP newTab failed: ${e.message}` };
  }
}

// Real mouse click at true CSS-pixel viewport coordinates via the Input domain.
// This is the fix for "pixel click lands on the wrong element": nut.js converts
// screen->viewport with the wrong scale/DPI, whereas CDP dispatches at exact
// viewport coordinates and cannot drift.
async function clickAt(x, y) {
  const _cdpInput = cdpState.get("_cdpInput");
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  // Validate BEFORE connecting — bad input must never spawn/attach a browser.
  const px = Number(x),
    py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    return { ok: false, error: "clickAt requires numeric x,y (CSS viewport pixels)" };
  }
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  try {
    if (_cdpInput && _cdpInput.dispatchMouseEvent) {
      await _cdpInput.dispatchMouseEvent({ type: "mouseMoved", x: px, y: py });
      await _cdpInput.dispatchMouseEvent({
        type: "mousePressed",
        x: px,
        y: py,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await _cdpInput.dispatchMouseEvent({
        type: "mouseReleased",
        x: px,
        y: py,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      return { ok: true, x: px, y: py, method: "cdp" };
    }
    // Fallback: click the topmost element at the point
    const r = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      expression: `(() => { const el = document.elementFromPoint(${px}, ${py}); if (!el) return JSON.stringify({ok:false,error:'no element at point'}); el.click(); return JSON.stringify({ok:true,tag:el.tagName}); })()`,
      returnByValue: true,
    }), { label: "cdp-browser:189" });
    return JSON.parse(r.result.value || "{}");
  } catch (e) {
    if (_isConnError(e)) _resetClient(e.message);
    return { ok: false, error: `CDP clickAt failed: ${e.message}` };
  }
}
// ── [W2-MULTIWINDOW] Window-grouped tab view ─────────────────────────────────
// Boss-flagged pain: multiple Chrome windows each hold different logged-in
// accounts, but the agent saw one flat tab list and could not tell which
// window held the login it needed. Pure grouping function below is
// unit-testable without a live Chrome.

function _groupTabsByWindow(tabs, winMap) {
  // winMap: Map(targetId -> windowId) from Browser.getWindowForTarget.
  // Tabs with unknown window ids fall into one "unknown" bucket — never lost.
  const groups = new Map();
  for (const t of tabs) {
    const wid = (winMap && winMap.get(t.id)) != null ? winMap.get(t.id) : "unknown";
    if (!groups.has(wid)) groups.set(wid, []);
    groups.get(wid).push(t);
  }
  return [...groups.entries()].map(([windowId, windowTabs], i) => ({
    window: i + 1,
    windowId,
    tabCount: windowTabs.length,
    tabs: windowTabs,
  }));
}

// [W2-MULTIWINDOW] Tabs GROUPED BY WINDOW via Browser.getWindowForTarget.
// Complements listTabs (flat): the agent can now see "window 1 = personal
// account, window 2 = work account" and switch deliberately, not blindly.
// [Lane B 2026-11-09 batch 10] Per-tab window lookup is fail-open by design
// (a tab without a windowId reports as "ungrouped"), but a fully dead lookup
// stage silently degraded every tab (same W50 class as browser-sensor batch 8).
// Counter + warn-once; semantics unchanged. Helper extracted so pin tests can
// drive it with a fake browser session (CJS I/O seam — vi.mock cannot see it).
const laneBWindowIssues = { windowLookupFailed: 0 };
// [debt 2026-11-13] warn-once resolves to the single owner (warn-once-owner.js):
// the cdpState flag + local try/catch copy is gone; the warn text is unchanged.
function _warnLaneBWindowOnce() {
  _warnOnce("laneb-window", "listWindows per-tab window lookup failed — tabs will report 'ungrouped' (see windowLookupFailed counter)");
}

async function _resolveWindowMap(browser, pages) {
  const winMap = new Map();
  for (const p of pages) {
    try {
      const { windowId } = await browser.Browser.getWindowForTarget({ targetId: p.targetId });
      winMap.set(p.targetId, windowId);
    } catch (_) {
      // [Lane B 2026-11-09 batch 10] visible degradation, same fail-open semantics
      laneBWindowIssues.windowLookupFailed += 1;
      _warnLaneBWindowOnce();
      winMap.set(p.targetId, null);
    }
  }
  return winMap;
}

async function listWindows() {
  const _activeTargetId = cdpState.get("_activeTargetId");
  const cdp = await getCDP();
  if (!cdp) return { ok: false, error: "chrome-remote-interface not installed" };
  if (!(await isCDPPortOpen())) {
    const launch = await ensureChromeWithDebug();
    if (!launch.ok && !launch.alreadyRunning) return { ok: false, error: launch.error };
  }
  let browser = null;
  try {
    // Browser-level session (no page target) — exposes Target + Browser domains.
    browser = await cdp({ port: CDP_PORT });
    const { targetInfos } = await browser.Target.getTargets();
    const pages = targetInfos.filter((t) => t.type === "page");
    const winMap = await _resolveWindowMap(browser, pages);
    const tabs = pages.map((t, i) => ({
      index: i,
      id: t.targetId,
      title: t.title || "",
      url: t.url || "",
      active: _activeTargetId ? t.targetId === _activeTargetId : i === 0,
    }));
    return { ok: true, windows: _groupTabsByWindow(tabs, winMap), method: "cdp" };
  } catch (e) {
    return { ok: false, error: `CDP listWindows failed: ${e.message}` };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (e) {
        // close() cannot undo the read that already happened, but a failed
        // teardown leaks a CDP socket. One line, once per site, never rethrown.
        noteOnce("cdp-browser:listWindows:browserClose", e);
      }
    }
  }
}


/** Atomic dropdown selection via CDP lane (L1-L5 laws).
 *  Bridge contract: selectDropdown expects evaluate(src, argsJson); cdp executeJS
 *  evaluates a single expression string. We invoke the un-invoked fn expression
 *  with JSON-encoded args and unwrap {ok,result} -> status object. */
async function selectDropdownOption(optionText, rootSelector) {
  const evaluate = async (fnSrc, argsJson) => {
    let args = [null, ""];
    try { const a = JSON.parse(argsJson); if (Array.isArray(a)) args = a; }
    catch (e) { _warnOnce("dropdown-args", "argsJson unparseable (" + _emsg(e) + ') — using [null, ""]'); }
    const rootJson = JSON.stringify(args[0] === undefined ? null : args[0]);
    const optJson = JSON.stringify(args[1] === undefined ? "" : args[1]);
    const expr = "(" + fnSrc + ")(" + rootJson + "," + optJson + ")";
    const out = await executeJS(expr);
    if (!out || out.ok !== true) {
      return { status: "FAIL-FAST", error: out && out.error ? String(out.error) : "execute-js-failed" };
    }
    return out.result;
  };
  return selectDropdown(evaluate, rootSelector, optionText);
}

// ── G12/G13 capability adapters (bind orphaned modules to live CDP) ──────────
// Raw CDP send acquisition is shared: chrome-remote-interface client.send().
async function _rawSend() {
  try {
    const client = await getCDPClient();
    if (!client || client.error) return { error: (client && client.error) || "no-cdp-client" };
    if (typeof client.send !== "function") return { error: "cdp-client-has-no-send" };
    return { send: (method, params) => client.send(method, params) };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

/** Upload files into an <input type=file> via DOM.setFileInputFiles (headless-safe). */
async function uploadFileToInput(selector, filePaths) {
  try {
    const r = await _rawSend();
    if (r.error) return { ok: false, code: "NO_CDP", reason: r.error };
    return await uploadFiles(r.send, selector, filePaths);
  } catch (e) { return _wiringFail(e); }
}

/** Trusted drag & drop between two viewport points. */
async function dragDropTo(spec) {
  try {
    const r = await _rawSend();
    if (r.error) return { ok: false, code: "NO_CDP", reason: r.error };
    return await dragDrop(r.send, spec);
  } catch (e) { return _wiringFail(e); }
}

/** Wheel-scroll the page (trusted mouseWheel, scrollBy fallback, delta-verified). */
async function scrollPage(dir) {
  try {
    const runner = {
      evaluate: async (js) => {
        const r = await _rawSend();
        if (r.error) throw new Error(r.error);
        const res = await withEvaluateTimeout(async () => r.send("Runtime.evaluate", {
          expression: js,
          returnByValue: true,
          awaitPromise: true,
        }), { label: "cdp-browser:351" });
        return res && res.result ? res.result.value : null;
      },
      dispatchMouseEvent: async (params) => {
        const r = await _rawSend();
        if (r.error) throw new Error(r.error);
        return r.send("Input.dispatchMouseEvent", params);
      },
    };
    return await scroll(dir, runner);
  } catch (e) {
    return { status: "FAIL", detail: String((e && e.message) || e) };
  }
}

/** Trusted hover (menus/tooltips arm on real hover; interpolate long moves). */
async function hoverPage(spec) {
  try {
    const runner = {
      evaluate: async (js) => {
        const r = await _rawSend();
        if (r.error) throw new Error(r.error);
        const res = await withEvaluateTimeout(async () => r.send("Runtime.evaluate", {
          expression: js,
          returnByValue: true,
          awaitPromise: true,
        }), { label: "cdp-browser:377" });
        return res && res.result ? res.result.value : null;
      },
      dispatchMouseEvent: async (params) => {
        const r = await _rawSend();
        if (r.error) throw new Error(r.error);
        return r.send("Input.dispatchMouseEvent", params);
      },
    };
    return await hover(runner, spec);
  } catch (e) { return _wiringFail(e); }
}

/** AppleScript beforeunload/confirm dialog handler — stay (default) or leave. */
async function guardUnloadDialog(errText, policy = "stay") {
  const runner = {
    systemEvents: async (src) => {
      try {
        const { execFileSync } = require("child_process");
        const out = execFileSync("osascript", ["-e", src], { encoding: "utf8", timeout: 8000 });
        return { ok: true, stdout: out };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },
  };
  try {
    return await guard(errText, runner, policy);
  } catch (e) { return _wiringFail(e); }
}

module.exports = {
  selectDropdownOption,
  uploadFileToInput,
  dragDropTo,
  scrollPage,
  hoverPage,
  guardUnloadDialog,
  __laneBCounters: () => laneBWindowIssues,
  __laneBResetForTests: () => {
    laneBWindowIssues.windowLookupFailed = 0;
    cdpState.set("_laneBWindowWarned", false);
  },
  _resolveWindowMap,
  navigate,
  clickLoginButtonViaAX,
  getText,
  getHTML,
  executeJS,
  screenshot,
  quickCapture,
  cdpPipe,
  click,
  type,
  getPageRepresentation,
  clickByRef,
  typeByRef,
  getActiveUrl,
  getTitle,
  newTab,
  clickAt,
  listWindows,
  handleModal,
  _groupTabsByWindow,
  _suggestLoggedInTabs,
  captureFailureEvidence,
  listTabs,
  setActiveTab,
  disconnect,
  closeCDP,
  isAvailable,
  isCDPPortOpen,
  ensureChromeWithDebug,
  _resetClient,
};
