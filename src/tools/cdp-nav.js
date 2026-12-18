// [AME C52] cdp-nav.js — navigate/click/type/modal/login-escalation/tab-read
// family; head (cdp-browser.js) re-exports it (31-key facade unchanged).
const path = require("path");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const fs = require("fs");
const os = require("os");
const logger = require("../runtime/logger.js");
const { detectLoginWall, isAuthUrl } = require("./auth-guard");
const cdpState = require("./cdp-state"); // AME C45 accessor seam
const sessionStore = require("./cdp-session-store"); // [R2 2026-10-17] per-origin session memory (ported from PR #868)
const siteConsent = require("./site-consent-store"); // [SITE-CONSENT 2026-12-13] per-site permission before touching the user's real profile
const { getCDP, getCDPClient, closeCDP } = require("./cdp-session"); // AME C51 session zone (closeCDP: navigate escalation reset)
const { CDP_PORT, isCDPPortOpen, ensureChromeWithDebug } = require("./cdp-launch"); // AME C50 launch zone (listTabs auto-launch)

const {
  screenshot, quickCapture, cdpPipe, captureFailureEvidence,
  getPageRepresentation, clickByRef, typeByRef, clickLoginButtonViaAX,
  getActiveUrl, getTitle, _suggestLoggedInTabs, listTabs, setActiveTab,
  _isConnError, _resetClient,
} = require("./cdp-registry"); // AME C79 registry zone
const { waitForLoad, networkQuiet, currentUrl } = require("./cdp-nav-settle"); // [DEBT 2026-11-17 COMPLEXITY BATCH 3] settle predicates single owner
const { click, _typeRealAndSelect, type, handleModal } = require("./cdp-interact"); // AME C79 interact zone

// [Lane B 2026-11-09 batch 10] W30 escalation launch is fail-open by design
// (fall through to the isolated-profile wall report), but a silent launch
// failure made the one-shot escalation vanish without a trace. Counter +
// warn-once make the degradation observable; semantics unchanged.
const laneBEscalationIssues = { escalationLaunchFailed: 0 };
let _laneBEscalationWarned = false;
function _warnLaneBEscalationOnce(e) {
  if (_laneBEscalationWarned) return;
  _laneBEscalationWarned = true;
  try {
    console.warn("[cdp-nav] login escalation launch failed — falling back to isolated-profile wall report (" + (e && e.message ? e.message : String(e)) + ")");
  } catch (_) {
    return; // logging must never throw
  }
}

// [DEBT 2026-11-13] single owner for best-effort swallows: first hit per site
// logs at debug, later hits only count — no trace before meant features died silently.
// [2026-11-15 LaneB] renamed _swallowed -> _navTrail to join the audit's *Trail
// convention (scripts/audit-silent-catch.cjs): all 9 call sites were measured
// false positives — each records into swallowCounts and warns once, but the
// classifier could not see through the helper-name indirection. Same body,
// same semantics, zero behaviour change.
const swallowCounts = Object.create(null);
function _navTrail(site, e) {
  swallowCounts[site] = (swallowCounts[site] || 0) + 1;
  if (swallowCounts[site] !== 1) return;
  try {
    logger.debug(`[cdp-nav] ${site} failed - best-effort, continuing (${(e && e.message) || String(e)})`);
  } catch (err) {
    /* nothing left to try — a logging failure must never break navigation */
    swallowCounts.loggerFailed = (swallowCounts.loggerFailed || 0) + 1;
  }
}

// [W1-NAV-TABREUSE 2026-10-16] Boss-flagged pain: the agent opened duplicate tabs
// and hit login walls even when a logged-in tab was already open. Matching by
// origin (protocol+host) so a logged-in session is never orphaned. Returns the
// reuse result object, or null when nothing reusable / switch failed.
async function _tryTabReuse(url, _activeTargetId, _cdpPage) {
  let wantOrigin = null,
    wantPath = null;
  try {
    const u = new URL(url);
    wantOrigin = u.origin;
    wantPath = u.pathname;
  } catch (_) {
    logger.warn(`[cdp-nav] tab-reuse skipped — unparseable url: ${url}`);
  }
  if (wantOrigin) {
    const listing = await listTabs();
    if (listing.ok && Array.isArray(listing.tabs) && listing.tabs.length) {
      const norm = (raw) => {
        try {
          return new URL(raw);
        } catch (_) {
          logger.debug(`[cdp-nav] tab-reuse skip bad url: ${raw}`);
          return null;
        }
      };
      // [win-sync w1138a] opaque-origin-safe matching (see _tabReuseMatch)
      const _m = _tabReuseMatch(url, listing.tabs) || { exact: null, sameSite: null };
      const exact = _m.exact;
      const reuse = _m.pick;
      if (reuse && reuse.id !== _activeTargetId) {
        const sw = await setActiveTab(reuse.id);
        if (sw.ok) {
          if (!exact) {
            await _cdpPage.navigate({ url });
            await new Promise((r) => setTimeout(r, 600));
          }
          let nowUrl = url;
          try {
            const u3 = await getActiveUrl();
            if (u3 && u3.ok && u3.url) nowUrl = u3.url;
          } catch (_) {
            logger.debug("[cdp-nav] tab-reuse: could not read post-switch url — reporting requested url");
          }
          return { ok: true, url: nowUrl, method: "cdp", tabReused: true, tabTitle: reuse.title || "" };
        }
      }
    }
  }
  return null;
}

// [W3-LOGINTAB]/[W30-LOGIN-ESCALATE]/[W31-AX-LOGIN-CLICK] login-wall response
// chain — single owner for "wall seen -> suggest / escalate / AX-click / report".
  // [W30-LOGIN-ESCALATE 2026-10-17] Boss pain: user is REMOTE (telegram),
  // isolated-profile browser hits a login wall, no logged-in tab to suggest
  // → agent used to ask the user to log in → user not at the computer →
  // task dead-locked. Now: auto-escalate to the user's REAL Chrome profile
  // (all their logins live there) and retry ONCE. One-shot per session.
// Single owner for the one-shot real-profile escalation chain (W30+W31 AX-click).
// Returns a final navigate() result when escalation solved (or definitively
// failed) the wall, or null to fall through to the normal wall report.
// [W31-AX-LOGIN-CLICK 2026-10-17] L3 of the login chain: the real profile
// usually HAS the authorization — what's blocking is a button CDP cannot click
// (OAuth interstitial, "Continue as X", system dialog). Try AX-clicking it
// like a human before asking the (remote) user anything. Single owner; returns
// the final retry result when the wall was handled, else null.
async function _w31AxLoginRetry(retry, url, finalUrl) {
      // [W31-AX-LOGIN-CLICK 2026-10-17] L3 of the login chain: the real
      // profile usually HAS the authorization — what's blocking is a
      // button CDP cannot click (OAuth interstitial, "Continue as X",
      // system dialog). Try AX-clicking it like a human before asking
      // the (remote) user anything.
      try {
        const axClick = await clickLoginButtonViaAX(finalUrl);
        if (axClick.ok && axClick.changed) {
          const after = await navigate(url);
          if (after && !after.loginWall) {
            after.escalatedToRealProfile = true;
            after.axLoginClicked = axClick.clicked;
            after.tabHint = "Auto-solved: escalated to real profile AND AX-clicked the '" + axClick.clicked + "' button. No user action needed.";
            return after;
          }
        }
        retry.axLoginAttempt = { ok: axClick.ok, clicked: axClick.clicked || null, changed: !!axClick.changed };
      } catch (e) { _navTrail("axLoginClick", e); }
      retry.escalatedToRealProfile = true;
      retry.tabHint =
        "Even the user's real profile is not logged in here. Ask the user to log in ONCE (site: " +
        finalUrl + ") — after that the session persists in their profile.";
      return retry;
  return null;
}

async function _w30EscalateOnce(url, finalUrl, _profileModeOverride) {
  const envModeNow = process.env.YOY_BROWSER_MODE;
  const cfgMode = (() => {
    try {
      return require("../runtime/runtime-config-reader").readConfig()?.security?.browserMode;
    } catch (_) {
      return undefined;
    }
  })();
  const effectiveMode = envModeNow || _profileModeOverride || cfgMode;
  const isolated = effectiveMode !== "user" && effectiveMode !== "auto";
  if (isolated && !envModeNow) {
    // [SITE-CONSENT 2026-12-13] Boss rule: the user's real profile carries
    // their logged-in identity — NEVER touch it without PER-SITE permission.
    // Absence of a record is not permission; checkConsent() fails closed.
    const consent = siteConsent.checkConsent(url);
    if (!consent.allowed) {
      logger.debug(
        `[cdp-nav] real-profile escalation blocked (${consent.reason}) for ${consent.key || "unparseable-url"}`,
      );
      return null; // fall through to the wall report — no profile touch, no teardown
    }
    cdpState.set("_loginEscalated", true);
    cdpState.set("_profileModeOverride", "user");
    try {
      await closeCDP();
    } catch (e) { _navTrail("profileTeardown", e); }
    try {
      const retry = await navigate(url);
      if (retry && !retry.loginWall) {
        retry.escalatedToRealProfile = true;
        // [R2] remember that this origin was won via real-profile escalation
        try {
          sessionStore.recordOrigin(url, true, { via: "w30-escalation" });
        } catch (e) { _navTrail("sessionRecordW30", e); }
        retry.tabHint =
          "Escalated to the user's real Chrome profile (their logins). " +
          "If this STILL hits a wall, tell the user which site needs a login — but only after this auto-attempt.";
        return retry;
      }
      const w31 = await _w31AxLoginRetry(retry, url, finalUrl);
      if (w31) return w31;
    } catch (e) {
      // Escalation launch failed — fall through to the normal wall response
      // [Lane B 2026-11-09 batch 10] visible degradation, same fail-open semantics
      laneBEscalationIssues.escalationLaunchFailed += 1;
      _warnLaneBEscalationOnce(e);
      logger.warn(`[cdp-nav] login escalation launch failed — profile override reset, falling back to wall report (${e && e.message ? e.message : e})`);
      cdpState.set("_profileModeOverride", null);
    }
  }
  return null;
}

// [P0-B GOOGLE-SIGNIN 2026-12-12] L0 of the login chain, opt-in only. When the
// user carried their Google identity into the automated browser
// (security.carryGoogleIdentity === true), a "Sign in with Google" wall is solved
// by clicking the one account already signed in — BEFORE the real-profile
// escalation tears that browser down. Single owner: google-signin-escalation.js
// (required here, lazily, so the cdp family keeps no load-time cycle).
// Returns a final navigate() result when the wall is solved or needs the user,
// or null to fall through to the unchanged chain below.
async function _googleSigninOnce(url, finalUrl, auth) {
  try {
    const { attemptGoogleSignin, adviceFor } = require("./google-signin-escalation");
    const result = await attemptGoogleSignin({ targetUrl: url, wallUrl: finalUrl });
    if (!result || !result.attempted) return null;
    if (result.ok) {
      const after = await navigate(url);
      if (after && !after.loginWall) {
        after.googleSignIn = true;
        try {
          sessionStore.recordOrigin(url, true, { via: "p0b-google-signin" });
        } catch (e) { _navTrail("sessionRecordGoogleSignIn", e); }
        after.tabHint =
          "Auto-solved: signed in with the Google account already approved for this browser. No user action needed.";
        return after;
      }
      return null;
    }
    // A technical failure falls through to the chain below. A reason that needs
    // the user is final: the real-profile escalation would close the very
    // browser the user has to act in.
    const advice = adviceFor(result.reason);
    if (!advice) return null;
    return {
      ok: true,
      url: finalUrl,
      method: "cdp",
      loginWall: true,
      googleSignIn: result.reason,
      authSignals: auth.signals,
      confidence: auth.confidence,
      warning: auth.recommendation,
      suggestedTabs: [],
      tabHint: advice,
    };
  } catch (e) {
    logger.warn(
      `[cdp-nav] google sign-in escalation failed — continuing with the login chain (${(e && e.message) || String(e)})`,
    );
    return null;
  }
}

async function _loginWallOutcome(url, finalUrl, auth, _activeTargetId, _loginEscalated, _profileModeOverride) {
  // [W3-LOGINTAB 2026-10-16] Suggest same-site tabs that are ALREADY past
  // auth. Boss pain: agent hits a login wall and asks the user to log in,
  // while a logged-in tab on the same site sits in another window.
  // Match against the ORIGINALLY requested host (SSO redirects move the
  // wall to accounts.google.com while the logged-in app tab keeps the
  // app host), falling back to the wall's own host.
  let suggestedTabs = [];
  try {
    const listing = await listTabs();
    if (listing.ok) suggestedTabs = _suggestLoggedInTabs(listing.tabs, url, finalUrl, _activeTargetId);
  } catch (e) { _navTrail("loginTabSuggest", e); }
  // [P0-B GOOGLE-SIGNIN 2026-12-12] opt-in Google sign-in, before any escalation
  if (suggestedTabs.length === 0) {
    const google = await _googleSigninOnce(url, finalUrl, auth);
    if (google) return google;
  }
  let consentStatus = null;
  if (suggestedTabs.length === 0 && !_loginEscalated) {
    const escalated = await _w30EscalateOnce(url, finalUrl, _profileModeOverride);
    if (escalated) return escalated;
    // [SITE-CONSENT 2026-12-13] Escalation did not run. If the reason is a
    // missing/denied permission, surface the ASK instead of a dead end, so the
    // agent can offer "Always allow / Allow once / Not now" for THIS site only.
    const view = siteConsent.getDecision(url);
    if (view.decision === null || view.decision === "deny") consentStatus = view;
  }
  return {
    ok: true,
    url: finalUrl,
    method: "cdp",
    loginWall: true,
    authSignals: auth.signals,
    confidence: auth.confidence,
    warning: auth.recommendation,
    suggestedTabs,
    ...(consentStatus
      ? {
          consentRequired: {
            site: consentStatus.key,
            decision: consentStatus.decision,
            options: ["always", "once", "deny"],
            hint:
              consentStatus.decision === "deny"
                ? `The user previously refused real-profile use for ${consentStatus.key}. Do NOT escalate. Ask them to log in manually, or to grant permission in Security → Browser.`
                : `${consentStatus.key} has NOT been granted permission to use the user's browser profile. Ask the user ONCE: "Always allow" / "Allow once" / "Not now" for this site, then record it with site-consent-store.`,
          },
        }
      : {}),
    ...(suggestedTabs.length
      ? {
          tabHint: `STOP: login wall here — BUT ${suggestedTabs.length} same-site tab(s) look ALREADY logged in (suggestedTabs). Switch via setActiveTab(id), then retry. Do NOT ask the user to log in again.`,
        }
      : {}),
  };
}

// [W1-NAV-404HINT 2026-10-16] Boss-flagged pain: agent guessed URLs, landed on
// 404, stalled in retry loops. Detect the title signal, return an actionable
// hint object, or null when the title looks fine.
async function _soft404Outcome(finalUrl) {
  try {
  const t = await getTitle();
  const titleStr = (t && t.ok && t.title) || "";
  if (/404|not found|page not found|doesn't exist|does not exist/i.test(titleStr)) {
    return {
      ok: true,
      url: finalUrl,
      method: "cdp",
      notFoundSuspected: true,
      title: titleStr.slice(0, 120),
      hint: "Title suggests 404. Do NOT guess another URL. Call getPageRepresentation() and pick a REAL link from the listed elements, or use the page search.",
    };
  }
  } catch (e) { _navTrail("notFoundTitle", e); }
  return null;
}

async function navigate(url) {
  const _activeTargetId = cdpState.get("_activeTargetId");
  const _cdpPage = cdpState.get("_cdpPage");
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const _loginEscalated = cdpState.get("_loginEscalated");
  const _profileModeOverride = cdpState.get("_profileModeOverride");
  // [W40-PREFLIGHT 2026-10-17] Auto desktop context digest — before acting, the agent
  // gets a one-line rolling state summary (focus app, top apps, browser tabs) WITHOUT
  // calling desktop_sense explicitly. Fail-open: sense issues never block actions.
  try {
    const { sense } = require('./desktop-sense');
    const ctx = sense.preflightDigest();
    if (ctx) global.__yoyLastPreflight = ctx; // stash for tool-result annotation
    else global.__yoyLastPreflight = null;
  } catch (_) {
    // fail-open: never block an action on sense problems
    logger.debug(`[cdp-nav] preflight sense digest unavailable — proceeding (${_})`);
  }

  // [W1-NAV-TABREUSE 2026-10-16] reuse policy lives in _tryTabReuse (single owner).
  try {
    const reused = await _tryTabReuse(url, _activeTargetId, _cdpPage);
    if (reused) return reused;
  } catch (e) { _navTrail("tabReuse", e); }

  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  try {
    const { navigated, loaderId } = await _cdpPage.navigate({ url });
    // [R15-B1] readyState-complete wait + [W21] network-quiet — predicate
    // owners live in ./cdp-nav-settle.js (single owner per shape).
    await waitForLoad(_cdpRuntime);
    await networkQuiet(_cdpRuntime);
    const finalUrl = await currentUrl(_cdpRuntime, url);

    const auth = await detectLoginWall({
      url: finalUrl,
      evaluate: async (expr) => {
        const r = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ expression: expr, returnByValue: true }), { label: "cdp-nav:292" });
        return r && r.result ? r.result.value : null;
      },
    });
    // [R2 2026-10-17] persist the login-state marker for this origin (BOTH
    // outcomes): a remembered loginOk=true lets a future wall skip straight to
    // W30 escalation instead of re-discovering the same wall.
    try {
      sessionStore.recordOrigin(finalUrl, !auth.loginWall);
    } catch (_) { _navTrail("sessionRecord", _); }
    if (auth.loginWall) {
      return _loginWallOutcome(url, finalUrl, auth, _activeTargetId, _loginEscalated, _profileModeOverride);
    }
    // [W1-NAV-404HINT 2026-10-16] policy owner: _soft404Outcome
    const notFound = await _soft404Outcome(finalUrl);
    if (notFound) return notFound;
    return { ok: true, url: finalUrl, method: "cdp" };
  } catch (e) {
    return { ok: false, error: `CDP navigate failed: ${e.message}` };
  }
}

async function getText() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  try {
    const result = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      expression: 'document.body ? document.body.innerText : ""',
    }), { label: "cdp-nav:320" });
    return { ok: true, text: (result.result.value || "").slice(0, 20000), method: "cdp" };
  } catch (e) {
    return { ok: false, error: `CDP getText failed: ${e.message}` };
  }
}

async function getHTML() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  try {
    const result = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      expression: 'document.documentElement ? document.documentElement.outerHTML : ""',
    }), { label: "cdp-nav:335" });
    return { ok: true, html: (result.result.value || "").slice(0, 50000), method: "cdp" };
  } catch (e) {
    return { ok: false, error: `CDP getHTML failed: ${e.message}` };
  }
}

async function executeJS(code) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  // [R15-B3] iframe auto-piercing: if the expression yields null/undefined
  // for a selector-style query, retry inside same-origin iframes.
  const run = async (expression) => {
    const r = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ expression, returnByValue: true, awaitPromise: true }), { label: "cdp-nav:352" });
    return r && r.result ? r.result.value : null;
  };
  // [R15-B3] one owner per eval-string piece: the safe contentDocument read
  // was hand-copied 4x as silent catches, the probe map 2x. DOC folds a throw
  // or null doc into the same miss sentinel the null-path always returned.
  const EVAL_IN = (expr) => `const _r = (() => { try { return (${expr}); } catch (e) { return { __err: String(e) }; } })(); return JSON.stringify(_r === undefined ? { __undef: true } : _r);`;
  const WRAP = (expr) => `(() => { ${EVAL_IN(expr)} })()`;
  const ACCESS = (root) => `Array.from(${root}.querySelectorAll("iframe")).map(g => { try { return !!g.contentDocument; } catch (_) { return false; } })`;
  const DOC = (base, miss, body) => `(() => { let d = null; try { d = ${base}.contentDocument; } catch (e) { return ${miss}; } if (!d) return ${miss}; ${body} })()`;
  const looksEmpty = (v) =>
    v === null || v === undefined || v === "null" || v === "undefined" || /"__undef":true/.test(String(v));
  const pierce = async (expr) => {
    let top = await run(WRAP(expr));
    if (!looksEmpty(top)) return { value: top, frame: "top" };
    try {
      const framesRaw = await run(WRAP(ACCESS("document")));
      const list = framesRaw ? JSON.parse(framesRaw) : [];
      for (let i = 0; i < list.length; i++) {
        if (!list[i]) continue;
        const v = await run(DOC(`document.querySelectorAll("iframe")[${i}]`, "JSON.stringify({ __undef: true })", EVAL_IN(expr)));
        if (!looksEmpty(v)) return { value: v, frame: `iframe[${i}]` };
      }
      // [W22 2026-10-17 DEPTH-2] nested iframes (iframe inside iframe — ads,
      // embedded apps): same-origin only, eval budget 12, first hit wins.
      let budget = 12;
      for (let i = 0; i < list.length && budget > 0; i++) {
        if (!list[i]) continue;
        const innerRaw = await run(DOC(`document.querySelectorAll("iframe")[${i}]`, "JSON.stringify([])", `return JSON.stringify(${ACCESS("d")});`));
        const inner = innerRaw ? JSON.parse(innerRaw) : [];
        for (let j = 0; j < inner.length && budget > 0; j++) {
          if (!inner[j]) continue;
          budget--;
          const base = `document.querySelectorAll("iframe")[${i}].contentDocument.querySelectorAll("iframe")[${j}]`;
          const v2 = await run(DOC(base, "JSON.stringify({ __undef: true })", EVAL_IN(expr)));
          if (!looksEmpty(v2)) return { value: v2, frame: `iframe[${i}]/iframe[${j}]` };
        }
      }
    } catch (e) { _navTrail("iframePierce", e); }
    return { value: top, frame: "top" };
  };

  try {
    const pierced = await pierce(code);
    let parsed = pierced.value;
    try {
      parsed = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
    } catch (_) {
      /* keep raw */
      logger.debug("[cdp-nav] executeJS: result is not JSON — returning raw value");
    }
    return { ok: true, result: parsed, frame: pierced.frame, method: "cdp" };
  } catch (e) {
    // [R15-B2] SPA fallback — evaluation failed/timed out (Angular/React heavy pages).
    return {
      ok: false,
      error: `CDP executeJS failed: ${e.message}`,
      spaFallbackHint:
        "Page JS may be busy (SPA hydration / long task). Retry with a narrower expression, or use getText/screenshot which bypass page JS, or wait and retry once.",
    };
  }
}

/**
 * [win-sync w1138a] Tab-reuse matcher, opaque origins included.
 *
 * Node serialises the origin of file://, chrome://, about:, data: as the STRING "null". Comparing
 * `u2.origin === wantOrigin` therefore reports a match between two unrelated pages ("null" === "null"),
 * the reuse path switches to that tab, skips the navigation (the exact-match branch) and returns ok:true
 * while the browser still sits on chrome://newtab. The caller then reports success to the model and every
 * following selector fails — a lying tool, which is worse than a failing one.
 *
 * Rules: an exact match needs the same scheme+host+path AND a non-opaque origin. Same-site reuse is only
 * allowed between two non-opaque origins; anything opaque must match on its full URL.
 */
function _tabReuseMatch(wantUrl, tabs) {
  let want;
  try {
    want = new URL(wantUrl);
  } catch (_) {
    return null;
  }
  const norm = (raw) => {
    try {
      return new URL(raw);
    } catch (_) {
      return null;
    }
  };
  let exact = null;
  let sameSite = null;
  for (const t of Array.isArray(tabs) ? tabs : []) {
    const u2 = norm(t && t.url);
    if (!u2) continue;
    if (!exact && u2.href === want.href) exact = t;
    if (exact || sameSite) continue;
    const opaque = (u) => !u.protocol || u.origin === "null";
    if (!opaque(want) && !opaque(u2) && u2.origin === want.origin && u2.pathname === want.pathname) {
      exact = t;
      continue;
    }
    if (!opaque(want) && !opaque(u2) && u2.origin === want.origin) sameSite = t;
  }
  return { exact, sameSite, pick: exact || sameSite || null };
}

module.exports = {
  __tabReuseMatchForTests: _tabReuseMatch, // [win-sync w1138a] opaque-origin-safe tab reuse
  __laneBCounters: () => laneBEscalationIssues,
  __laneBResetForTests: () => {
    laneBEscalationIssues.escalationLaunchFailed = 0;
    _laneBEscalationWarned = false;
  },
  __laneBEscalationWarnOnceForTest: _warnLaneBEscalationOnce,
  navigate,
  getText,
  getHTML,
  executeJS,
  screenshot,
  quickCapture,
  cdpPipe,
  captureFailureEvidence,
  click,
  _typeRealAndSelect,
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
};
