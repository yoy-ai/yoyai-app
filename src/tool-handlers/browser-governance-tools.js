"use strict";
/**
 * Browser governance mixin (W4 2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * Exposes the W1-W3 browser-control modules to agents via tool-executor:
 *   browser_tab_arbitrate → TabGovernor.arbitrate with LIVE tab listing
 *   browser_identity      → IdentityCard check/list/assert
 *   safari_control        → SafariActions navigate/get_state/do_js/activate
 *
 * Doctrine: fail-open — a governance error returns {ok:false} with a plain
 * reason, NEVER throws; agents always get an actionable answer.
 */
const governor = require("../tools/tab-governor");
const identity = require("../tools/identity-card");
const safari = require("../tools/safari-actions");
const firefox = require("../tools/firefox-remote");
const cdpInput = require("../tools/cdp-input");
const cdpRender = require("../tools/cdp-render");
const cdpRenderRecovery = require("../tools/cdp-render-recovery"); // [P2-4] bounded recovery ladder
const bridge = require("../tools/bridge-sidecar");
// [P3-175] one canonical "no window" answer, shared with src/tool-executor.js
const { SAFARI_NO_WINDOW_GUIDE } = require("../tools/safari-window-guide");
// [LOCKIN 2026-12-13] desktop-wide browser inventory (the user's own windows/tabs)
const desktopInventory = require("../tools/desktop-browser-inventory");
// call-time access so tests can stub the seam (destructure would freeze it)
const cdpNav = require("../tools/cdp-nav");

/**
 * [P3-12 2026-10-27 fleet audit] Bare status codes are not actionable.
 *
 * Fleet (6h): 4× "safari_control | browser-not-running" — Brian got
 * `{ ok:false, code:"safari-not-running" }` with no next step, so the natural
 * response was to call safari_control again. The code stays exactly as it was
 * (callers and tests key off it); this only attaches the missing instruction.
 */
const SAFARI_GUIDE = {
  // [2026-12-24 LANE-WORKFLOW] Never tell the agent to launch Safari from the shell
  // (that opened Safari + a website nobody asked to see; bare `open -a Safari` = blank window).
  // Web work belongs to the backend Playwright lane; Safari is a user-lane surface.
  "safari-not-running":
    "Safari is not running, so AppleScript cannot touch it — and you must not launch it from the " +
    "shell. For web reading / research use the YOY backend browser instead: automate_browser → " +
    "web_navigate / web_get_text (no window needed). If you truly need the user's own Safari, " +
    "call control_user_browser first (user lane) and retry once. Repeating this call as-is " +
    "cannot succeed.",
  "safari-zombie":
    "Safari is running but not answering AppleScript (usually a modal dialog, a permission prompt " +
    "or a hung tab). Bring it to the front, clear the dialog, then retry; if it stays unresponsive, " +
    "quit and relaunch Safari.",
  // [P3-175] Cmd+N is a menu shortcut an agent cannot press — the shell command
  // is the only actionable half, so it now leads. Shared string, cannot drift
  // from the executor's error text.
  "no-window": SAFARI_NO_WINDOW_GUIDE,
  "bad-url": "url must be an absolute http(s) URL.",
  // [P3-111] A SyntaxError in the JXA we generate ourselves is never the
  // agent's fault and re-calling cannot change it — say whose bug it is, so the
  // turn goes to another route instead of a retry loop or a permissions hunt.
  "jxa-syntax":
    "The Safari action layer itself failed to compile (osascript SyntaxError / -2700), so osascript " +
    "rejected the script before Safari was touched — this is a YOY defect in src/tools/safari-actions.js, " +
    "not your arguments, and repeating the identical call cannot change the result. Read `detail` for the " +
    "line/column, then continue on another route: the in-app browser (browser_* / web_* tools) or CDP. " +
    "Report this row once — do not retry in a loop.",
  // [P3-112 2026-10-30] Same family as jxa-syntax, different failure point: the
  // JXA bridge rejected the CALL SHAPE before your code ever reached the page
  // ("Named parameters must be passed as an object."). Calling do_js again with
  // the same js cannot help; the payload was never evaluated.
  "jxa-args":
    "Safari's do-JavaScript command rejected the CALL SHAPE (JXA: 'Named parameters must be passed as an " +
    "object.'), so your js never reached the page — this is a YOY defect in src/tools/safari-actions.js " +
    "(doJs), not a problem with your JavaScript or your arguments, and repeating the identical call cannot " +
    "change the result. Do not rewrite the payload and do not hunt Automation permissions. Switch route: " +
    "read the page with web_get_page_representation / web_extract_links, drive it with the Chrome lane " +
    "(browser_tab_arbitrate + web_*), or use get_state for url/title. Report this row once.",
};

function _safariGuide(res) {
  if (!res || typeof res !== "object" || res.ok) return res;
  // osascript reports a dead Safari as a JXA failure, not as "not running":
  // "Application isn't running. (-600)". Translate that to the same guidance.
  const _dead = /-600|isn.t running/i.test(String(res.error || ""));
  const guide = _dead ? SAFARI_GUIDE["safari-not-running"] : SAFARI_GUIDE[res.code];
  if (guide) return { ...res, message: guide };
  if (res.code === "jxa-failed" || res.code === "nav-failed") {
    return {
      ...res,
      message:
        "osascript could not drive Safari. Most likely macOS Automation permission for the app that " +
        "owns this shell (System Settings → Privacy & Security → Automation → allow YOY to control Safari), " +
        "or a modal dialog is blocking Safari. Grant it once, then retry — or use the YOY Browser / web_* tools." +
        // [P3-111] when osascript told us WHY, quote it instead of guessing.
        (res.detail ? ` osascript said: ${res.detail}` : ""),
    };
  }
  return res;
}

/**
 * [P3-116 2026-10-30 fleet audit] The Firefox lane shipped WITHOUT the guide
 * layer the Safari lane got in P3-12, so every firefox_control failure reached
 * the agent as a bare token:
 *   firefox_control | list_tabs → "firefox-remote-not-running"   (no next step)
 * Live fleet rows: Fay / macs-mac-mini 2026-10-30T05:56:30Z and 06:33:54Z —
 * the SAME `list_tabs` call 37 minutes apart, i.e. the first answer taught her
 * nothing so she asked again. `src/tools/firefox-remote.js` deliberately never
 * launches Firefox (fail-open), which makes a retry structurally unable to
 * succeed: exactly the white-turn shape P3-12 fixed for Safari.
 *
 * Contract: `error` and `code` stay byte-identical (telemetry + tests key off
 * them, and row signatures must not drift); the missing instruction rides in
 * `message`, which the SDK serialises to the model (src/runtime/sdk/tools.js).
 */
const FIREFOX_GUIDE = {
  "firefox-remote-not-running":
    "Firefox is not running with a Remote Agent, so there is no tab list to read — repeating this call " +
    "cannot succeed (YOY never launches Firefox for you). Either start it with the agent port: " +
    'shell_exec { command: "open -a Firefox --args --start-debugging-server 9223", reason: "enable Firefox remote agent" } ' +
    "and retry once, or drive the page with the Chrome lane (browser_tab_arbitrate / web_* tools) instead.",
  "no-firefox-tab":
    "Firefox is running but has no page tab open. Open one (Cmd+T, or open -a Firefox <url>) and retry — " +
    "this action needs an existing tab.",
  "bad-url": "url must be an absolute http(s) URL (e.g. https://example.com).",
  "firefox-list-failed":
    "The Remote Agent port answered as Firefox but the tab listing request failed, so the browser is up and " +
    "only sensing is broken. Use get_state, or switch to the Chrome lane (browser_tab_arbitrate / web_*).",
  "firefox-navigate-failed":
    "Firefox's partial CDP rejected the navigation (Firefox supports only part of the Chrome DevTools " +
    "protocol). The tab is still usable: read it with web_get_page_representation, or open the URL in the " +
    "Chrome lane instead of retrying the same navigate.",
  "no-same-origin-tab": "No Firefox tab shares this origin — list_tabs first, then navigate a specific tab.",
  "firefox-no-ws-url":
    "Firefox's Remote Agent is answering but exposed no WebSocket URL, so tab actions are unavailable while " +
    "list_tabs still works. Restart Firefox with --start-debugging-server 9223, or use the Chrome lane.",
  timeout:
    "The Firefox Remote Agent did not answer within the timeout — it may be wedged; retry once, then restart Firefox.",
  "ws-timeout":
    "Firefox accepted the WebSocket but never replied — partial CDP stall. Sensing (list_tabs/get_state) still " +
    "works; do the action in the Chrome lane rather than retrying.",
  "ws-closed": "Firefox closed the WebSocket mid-command (tab closed or browser quit). Re-list tabs before acting.",
  "ws-error": "Firefox's WebSocket errored — treat Firefox control as unavailable this turn and use the Chrome lane.",
  "ws-construct": "Node could not open a WebSocket to Firefox's Remote Agent; use the Chrome lane this turn.",
  "ws-send": "The WebSocket to Firefox dropped while sending — re-list tabs, then retry once.",
  "activate requires tabId": "Pass tabId: call list_tabs first and copy the id of the tab to activate.",
};

function _firefoxGuide(res) {
  if (!res || typeof res !== "object" || res.ok) return res;
  const err = String(res.error || "");
  // Codes are the leading token; the rest (after `: ` or a space) is detail we
  // must not swallow (firefox-list-failed: HTTP 500, firefox-no-ws-url (…)).
  // A few errors are whole phrases with spaces (`activate requires tabId`), so
  // try the exact text first and only then the leading token.
  const full = err.trim();
  const code = err.split(/[:\s(]/)[0].trim();
  const exact = FIREFOX_GUIDE[full];
  const guide = exact || FIREFOX_GUIDE[code];
  if (!guide) return res;
  const detail =
    exact || err.length <= code.length
      ? ""
      : err
          .slice(code.length)
          .replace(/^[:\s]+/, "")
          .trim();
  return { ...res, message: detail ? `${guide} Firefox reported: ${detail}` : guide };
}

async function _liveTabs() {
  const tabs = [];
  try {
    const l = await cdpNav.listTabs();
    if (l && l.ok && Array.isArray(l.tabs)) tabs.push(...l.tabs);
  } catch (e) {
    console.debug("[governance] listTabs unavailable:", e.message);
  }
  // [LOCKIN 2026-12-13] The user's already-open windows belong in the reusable
  // pool too. cdpNav.listTabs() only sees YOY's own CDP session (one browser,
  // one profile), so a tab the user locked in under another profile was
  // invisible and the agent opened a duplicate (Boss law: reuse that tab).
  try {
    const inv = await desktopInventory.inventory();
    if (inv && inv.ok && Array.isArray(inv.tabs)) tabs.push(...inv.tabs);
  } catch (e) {
    console.debug("[governance] desktop inventory unavailable:", e.message);
  }
  return tabs;
}

// [P3-116] the firefox_control body, extracted verbatim so the guide wrapper can
// see every exit (including the `return lt` passthroughs) without repeating it.
async function _firefoxControl(args) {
  const a = args || {};
  switch (a.action) {
    case "navigate": {
      if (!a.url || !/^https?:\/\//i.test(a.url)) return { ok: false, error: "bad-url" };
      // tab discipline: same-origin tab first (W1 policy), else the
      // first tab via RemoteAgent navigate
      const same = await firefox.findSameOriginTab(a.url);
      if (same.ok && same.tab) {
        const nav = await firefox.navigateTab(same.tab.id, a.url);
        return { ok: !!nav.ok, reused: true, tabId: same.tab.id, ...(nav.ok ? {} : { error: nav.error }) };
      }
      const lt = await firefox.listTabs();
      if (!lt.ok) return lt; // firefox-remote-not-running etc.
      const target = lt.tabs[0];
      if (!target) return { ok: false, error: "no-firefox-tab" };
      const nav = await firefox.navigateTab(target.id, a.url);
      return { ok: !!nav.ok, reused: false, tabId: target.id, ...(nav.ok ? {} : { error: nav.error }) };
    }
    case "get_state":
    case "list_tabs": {
      const lt = await firefox.listTabs();
      if (!lt.ok) return lt;
      return { ok: true, tabs: lt.tabs, count: lt.tabs.length };
    }
    case "activate": {
      if (!a.tabId) return { ok: false, error: "activate requires tabId" };
      return await firefox.activateTab(a.tabId);
    }
    default:
      return {
        ok: false,
        error: `unknown firefox action: ${a.action}`,
        message: "Valid actions: navigate (url), list_tabs, get_state, activate (tabId).",
      };
  }
}

// ── single-owner governance handlers ────────────────────────────────────────
// [debt beat 13:55] each verb lifted out of the _browserGovernance switch (CC56); the router below owns routing + fail-open catch.
// One owner per mechanism (G6); zero behaviour change: same returns, same errors, same throw→{ok:false}.

async function _tabArbitrate(args, self) {
  const tabs = await _liveTabs();
  governor.syncFromListing(tabs);
  const decision = governor.arbitrate({
    wantUrl: args.url,
    tabs,
    wantAccount: args.account,
    session: self._sessionId || "agent",
  });
  const picked = decision.tabId ? tabs.find((t) => t && t.id === decision.tabId) : null;
  const userLockedIn = Boolean(picked && picked.source === "user-applescript");
  return {
    ok: true,
    tool: "browser_tab_arbitrate",
    decision,
    liveTabs: tabs.length,
    desktop: desktopInventory.summarise({ tabs }),
    ...(userLockedIn
      ? {
          lockedIn: {
            browser: picked.browser,
            windowIndex: picked.windowIndex,
            tabIndex: picked.tabIndex,
            url: picked.url,
          },
        }
      : {}),
    guidance: userLockedIn
      ? `The user ALREADY has this page open in ${picked.browser} window ${picked.windowIndex} tab ${picked.tabIndex}. Drive THAT tab (focus_locked_tab). Do NOT open a new tab, window or browser.`
      : decision.action === "new"
        ? "No reusable tab — the user's open browser windows were checked too. You may open ONE new tab (this decision is audited)."
        : `Reuse tab ${decision.tabId} (${decision.reason}). Do NOT open a new tab.`,
  };
}

async function _identityLookup(args) {
  if (args.action === "assert") {
    if (!args.account) return { ok: false, error: "assert requires account" };
    const card = identity.assertAccount(args.url, args.account);
    return { ok: true, asserted: card };
  }
  if (args.action === "list") {
    return { ok: true, cards: identity.cardsFor(args.url) };
  }
  const card = identity.cardFor(args.url);
  return {
    ok: true,
    card,
    hint: card
      ? card.loginOk
        ? `Logged in as ${card.account || "(unknown account)"} (confidence: ${card.confidence})`
        : "Known NOT logged in on this origin"
      : "No identity memory for this origin yet",
  };
}

async function _safariControl(args) {
  switch (args.action) {
    case "navigate":
      return _safariGuide(await safari.navigate(args.url));
    case "get_state":
      return _safariGuide(await safari.getState());
    case "do_js":
      return _safariGuide(await safari.doJs(args.js));
    case "activate":
      return _safariGuide(await safari.activate());
    default:
      return {
        ok: false,
        error: `unknown safari action: ${args.action}`,
        message: "Valid actions: navigate (url), get_state, do_js (js), activate.",
      };
  }
}

async function _firefoxControlGuided(args) {
  // [P3-116] every return path goes through the guide so a bare code never reaches the agent with no next step (parity with safari_control).
  return _firefoxGuide(await _firefoxControl(args));
}

async function _trustedInput(args) {
  // [WEAPONS-ARSENAL-v2 P0-W1] trusted isTrusted=true CDP input — hard targets that reject synthetic clicks.
  const { action, selector, x, y, text, keys, double, button, append, settleMs, verify, verifySettleMs } = args || {};
  const o = { double, button, append, settleMs: settleMs || 250 };
  if (verify) (o.verify = true), (o.verifySettleMs = verifySettleMs || 500);
  let r;
  if (action === "click") r = await cdpInput.trustedClick(selector, o);
  else if (action === "click_coords") r = await cdpInput.trustedClickCoords(x, y, o);
  else if (action === "type") r = await cdpInput.trustedType(selector, text, o);
  else if (action === "key_seq") r = await cdpInput.trustedKeySeq(keys, { gapMs: 60 });
  else return { ok: false, error: "action must be click|click_coords|type|key_seq" };
  if (r && r.fallback === "dom")
    return {
      ok: false,
      fallback: "dom",
      reason: r.reason || "input-session-unavailable",
      message: "Trusted input unavailable here — retry with web_click (DOM click).",
    };
  return r;
}

async function _renderControl(args) {
  // [WEAPONS-ARSENAL-v2 P1-W4] SPA render discipline verbs.
  const { action, url, passes, budgetMs, steps, gapMs } = args || {};
  let r;
  if (action === "wait_settled") r = await cdpRender.waitSettled({ budgetMs });
  else if (action === "fresh_nav") r = await cdpRender.freshNav(url, { passes, budgetMs });
  else if (action === "chain") r = await cdpRender.chain(steps, { gapMs });
  else if (action === "recover") {
    // [P2-4] bounded recovery ladder: settle → fresh_nav, verify-gated — never claims recovery without a verify probe.
    r = await cdpRenderRecovery.recover({
      verify: typeof args.verify === "string" ? null : args.verify,
      why: args.why,
      url,
      budgetMs,
      pauseMs: args.pauseMs,
      verifyRetries: args.verifyRetries,
    });
  } else return { ok: false, error: "action must be wait_settled|fresh_nav|chain|recover" };
  return r;
}

async function _bridgeCall(args) {
  // [W-BRIDGE] cross-origin iframe lane via the MV3 extension sidecar.
  const { action, command, selector, text, submit, frameUrlContains, allFrames, timeoutMs } = args || {};
  if (action === "status") return bridge.status();
  if (action === "call") {
    if (!command) return { ok: false, error: "browser_bridge call requires command: ping|query|click|type" };
    if ((command === "query" || command === "click" || command === "type") && !selector) {
      return { ok: false, error: `browser_bridge ${command} requires a CSS selector` };
    }
    if (command === "type" && text == null) return { ok: false, error: "browser_bridge type requires text" };
    const started = await bridge.ensureSidecar();
    if (!started.ok) return started;
    return bridge.bridgeCall({ action: command, selector, text, submit, frameUrlContains, allFrames }, { timeoutMs });
  }
  return { ok: false, error: "action must be status|call" };
}

const _GOVERNANCE_HANDLERS = {
  browser_tab_arbitrate: _tabArbitrate,
  browser_identity: _identityLookup,
  safari_control: _safariControl,
  firefox_control: _firefoxControlGuided,
  browser_trusted_input: _trustedInput,
  browser_render_control: _renderControl,
  browser_bridge: _bridgeCall,
};

// [2026-12-24 LANE-WORKFLOW] Tools that drive the USER's real browser. They follow the
// declared lane: while the turn is pinned to the YOY backend (automate_browser), these
// refuse instead of silently reaching the user's Chrome / Safari.
const USER_LANE_GOV_TOOLS = new Set([
  "safari_control",
  "firefox_control",
  "browser_trusted_input",
  "browser_render_control",
  "browser_bridge",
]);

function applyBrowserGovernanceMixin(Klass) {
  Klass.prototype._browserGovernance = async function (toolName, args) {
    // [debt beat 13:55] thin router — the switch became the handler table above; fail-open doctrine unchanged.
    try {
      // [2026-12-24 LANE-WORKFLOW] user-lane family is blocked while pinned to the backend lane.
      if (USER_LANE_GOV_TOOLS.has(toolName) && this._browserLanePin === "yoy") {
        return {
          ok: false,
          success: false,
          code: "lane-mismatch",
          error:
            `${toolName} drives the user's own browser, but this turn is pinned to the YOY backend lane ` +
            `(Playwright). Use the web_* tools (web_navigate / web_get_text / web_click ...) instead, or ` +
            `call control_user_browser first if the user's real browser is genuinely needed.`,
        };
      }
      const handler = _GOVERNANCE_HANDLERS[toolName];
      if (!handler) return { ok: false, error: `unknown governance tool: ${toolName}` };
      return await handler(args, this);
    } catch (e) {
      return { ok: false, error: `governance failed: ${e.message}` };
    }
  };

  // [2026-12-13, Grace — PR #5123] browser_site_consent body lives here, not inline
  // in the executor's main switch: r126 G8 caps every case body at 6 lines and the
  // store routing needs ~25. Kept in the governance module that already owns
  // per-site browser policy so the main switch stays a pure dispatch table.
  Klass.prototype._browserSiteConsent = function (args) {
    const siteConsent = require("../tools/site-consent-store");
    const a = args || {};
    if (a.action === "list") {
      return { success: true, decisions: siteConsent.listDecisions(), storePath: siteConsent.storePath() };
    }
    if (a.action === "clear") {
      if (!a.site) return { success: false, error: "clear requires `site`" };
      const key = siteConsent.originKey(a.site) || a.site;
      const existed = siteConsent.clearDecision(a.site);
      return { success: true, cleared: key, existed: !!existed };
    }
    if (a.action !== "set") return { success: false, error: "unknown action — use list|set|clear" };
    if (!a.site) return { success: false, error: "set requires `site`" };
    const key = siteConsent.originKey(a.site) || a.site;
    if (a.decision === "always") {
      siteConsent.allowAlways(a.site);
      return { success: true, site: key, decision: "always" };
    }
    if (a.decision === "once") {
      siteConsent.allowOnce(a.site);
      return { success: true, site: key, decision: "once" };
    }
    if (a.decision === "deny") {
      siteConsent.deny(a.site);
      return { success: true, site: key, decision: "deny" };
    }
    return { success: false, error: "decision must be always|once|deny" };
  };
}

module.exports = { applyBrowserGovernanceMixin };
