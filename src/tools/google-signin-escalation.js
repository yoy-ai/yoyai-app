/**
 * google-signin-escalation.js — P0-B "Sign in with Google" escalation (2026-12-12)
 *
 * Boss pain (2026-12-10): after granting Google OAuth to YOY, the automated
 * browser lands on a site's "Sign in with Google" button and STOPS. The login
 * chain in cdp-nav.js escalates once to the real profile and then reports a
 * wall — it never recognised the Google button and never picked the account.
 *
 * What this does, once per origin, before the real-profile escalation:
 *   1. find the Google sign-in control on the site page,
 *   2. click it with a trusted mouse event,
 *   3. follow the Google tab that opens (this tab, or a popup),
 *   4. on the account chooser click the account ONLY when exactly one is offered,
 *   5. wait until Google hands the tab back to the site,
 *   6. return to the site tab. The caller re-navigates once and re-checks.
 *
 * What this never does (locked by tests):
 *   - Never types anything: no password, no code, no address.
 *   - Never picks between two or more accounts — that choice is the user's.
 *   - Never clicks a consent button (Allow / Continue / Authorize): the ONLY
 *     element it clicks on a Google page is a single account row.
 *   - Never touches a page that asks for a password or a security check.
 *   - Never reads out, returns or stores an account address. Counts only.
 *   - Never runs unless the user opted in and the browser is provably YOY's own
 *     isolated one — P0-A's gates (oauth-consent-browser.js), reused as they are.
 *   - Never runs for a site outside the allowlist
 *     (security.carryGoogleIdentitySites, default: Google's own sites).
 *
 * Why this is an explicit exception and not a silent override: popup-dispatcher
 * classifies an OAuth window as "hitl — never auto-fill". That rule is about
 * typing credentials. This module types nothing and stops wherever a human
 * decision exists (several accounts, a password, a security check).
 *
 * Every dependency that touches the browser is required at call time, so this
 * file forms no load-time cycle with the cdp family and a missing dependency
 * degrades to "not attempted".
 */

const cdpState = require("./cdp-state");
const logger = require("../runtime/logger.js");

const GOOGLE_ACCOUNTS_HOST = "accounts.google.com";
const DEFAULT_ALLOWED_HOSTS = ["google.com", "youtube.com"];
// Path fragments Google uses when it needs the human: a password, a code, a
// security check. The account chooser (/o/oauth2/v2/auth, /ServiceLogin) is NOT
// in this list — that page is exactly where this module is allowed to act.
const HUMAN_PATH_PARTS = [
  "/challenge",
  "/secondstep",
  "/totp",
  "/otp",
  "/pwd",
  "/pwdless",
  "/rejected",
  "/speedbump",
  "/verify",
  "/signin/v2/sl/",
];
// Reasons that mean "a person has to decide or act". Everything else is a
// technical failure, and the caller falls through to the existing chain.
const HUMAN_REASONS = [
  "multiple-accounts",
  "password-required",
  "no-google-session",
  "consent-required",
  "needs-human",
];

const POPUP_WAIT_MS = 15000;
const LEAVE_WAIT_MS = 20000;
const SETTLE_MS = 2000;
const POLL_MS = 400;
const MAX_REMEMBERED_ORIGINS = 200;

// origin -> time of the last attempt (success or failure). One attempt per
// origin per process: a re-navigate that meets the wall again must not loop.
const _attemptedAt = new Map();
// [P1 2026-12-12] origin -> the verdict that needs the user, when the last attempt
// ended on one. Only that verdict is replayed (see attemptGoogleSignin): a success
// or a technical failure keeps P0-B's plain already-attempted.
const _verdicts = new Map();
let _running = false;

// ── pure helpers ─────────────────────────────────────────────────────────────

function hostnameOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function isGoogleAccounts(url) {
  return hostnameOf(url) === GOOGLE_ACCOUNTS_HOST;
}

/** A Google page that must be left to the user. */
function needsHuman(url) {
  if (!isGoogleAccounts(url)) return false;
  const p = new URL(String(url)).pathname.toLowerCase();
  return HUMAN_PATH_PARTS.some((part) => p.includes(part));
}

/** The host matches an allowlist entry exactly or as a subdomain. */
function hostAllowed(host, allowed) {
  const h = String(host || "").toLowerCase();
  if (!h) return false;
  for (const entry of allowed || []) {
    const e = String(entry || "")
      .toLowerCase()
      .replace(/^\./, "");
    if (e && (h === e || h.endsWith("." + e))) return true;
  }
  return false;
}

/**
 * The user's site list when they set one (an explicit empty list allows
 * nothing), otherwise the built-in default.
 */
function resolveAllowedHosts(config) {
  const sites = config && config.carryGoogleIdentitySites;
  if (!Array.isArray(sites)) return DEFAULT_ALLOWED_HOSTS.slice();
  return sites.filter((s) => typeof s === "string" && s.trim());
}

/**
 * May the escalation run for this wall? Pure — every input is passed in.
 * `carry` is P0-A's decideCarry() verdict (opt-in + isolated mode) and `owned`
 * is P0-A's isOwnedDebugInstance(); this module adds no rule of its own there.
 * @returns {{ok: true, onChooser: boolean} | {ok: false, reason: string}}
 */
function decide({ carry, owned, config, targetUrl, wallUrl } = {}) {
  const site = hostnameOf(targetUrl);
  if (!site) return { ok: false, reason: "no-target-site" };
  const onChooser = isGoogleAccounts(wallUrl);
  const onSite = hostnameOf(wallUrl) === site;
  if (!onChooser && !onSite) return { ok: false, reason: "not-a-google-wall" };
  if (!carry || carry.carry !== true) return { ok: false, reason: (carry && carry.reason) || "disabled" };
  if (owned !== true) return { ok: false, reason: "unowned-debug-instance" };
  if (!hostAllowed(site, resolveAllowedHosts(config))) return { ok: false, reason: "site-not-allowed" };
  if (needsHuman(wallUrl)) return { ok: false, reason: "needs-human" };
  return { ok: true, onChooser };
}

/** One sentence the agent can act on, or "" for technical failures. */
function adviceFor(reason) {
  switch (reason) {
    case "multiple-accounts":
      return "Google offers more than one account here. Ask the user ONCE which account to use for this site.";
    case "password-required":
      return "Google is asking for a password. Ask the user to sign in to Google once in the automated browser.";
    case "no-google-session":
      return "No Google account is signed in inside the automated browser. Ask the user to sign in to Google once there; it is remembered.";
    case "consent-required":
      return "Google is asking whether this site may use the account. That is the user's decision: ask the user to answer it once in the tab that is open.";
    case "needs-human":
      return "Google needs the user (a code or a security check). Ask the user to complete it once.";
    case "google-page-timeout": // P0B_LINT_DONE
      return "Google kept the tab longer than expected; it may be showing a consent or a check in wording this build does not recognise. Ask the user to look at the open tab once.";
    default:
      return "";
  }
}

// ── page probes ──────────────────────────────────────────────────────────────
// These three functions run INSIDE the page (sent as their own source). They
// must be self-contained: no variable from this module is visible there.

/** Current URL of the page. */
function locationInPage() {
  return { u: location.href };
}

/**
 * Finds the Google sign-in control. Reads only — never writes to the page.
 * Reports a click point, or { ambiguous: true } when two controls rank equally.
 */
function findGoogleButtonInPage() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const squash = (s) =>
    String(s || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const WORDING = /sign[ -]?in with google|continue with google|log[ -]?in with google|sign in using google/;
  const OPPOSITE = /sign out|log ?out|logout|disconnect|remove|revoke/;
  const point = (el, score, kind) => {
    const r = el.getBoundingClientRect();
    return {
      score,
      top: r.top,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      kind,
    };
  };
  const found = [];
  for (const el of document.querySelectorAll(
    'button, [role="button"], a[href], input[type="button"], input[type="submit"]',
  )) {
    if (!visible(el)) continue;
    const label = squash(
      [el.getAttribute("aria-label"), el.getAttribute("value"), el.getAttribute("title"), el.textContent].join(" "),
    );
    if (!label || !/google/.test(label) || OPPOSITE.test(label)) continue;
    let score = 0;
    if (WORDING.test(label)) score += 4;
    if (/accounts\.google\.com/.test(el.getAttribute("href") || "")) score += 2;
    if (score) found.push(point(el, score, el.tagName.toLowerCase()));
  }
  // Google Identity Services renders its button in a cross-origin iframe. The
  // document inside cannot be read; the src attribute of the frame can.
  for (const frame of document.querySelectorAll("iframe")) {
    const src = frame.getAttribute("src") || "";
    if (!/accounts\.google\.com\/gsi\//.test(src) || !visible(frame)) continue;
    found.push(point(frame, 2, "iframe"));
  }
  if (!found.length) return { found: false };
  found.sort((a, b) => b.score - a.score || a.top - b.top);
  const best = found[0];
  if (found.filter((c) => c.score === best.score).length > 1) {
    return { found: true, ambiguous: true, candidates: found.length };
  }
  return { found: true, x: best.x, y: best.y, kind: best.kind };
}

/**
 * Reads the Google account chooser. Reports counts and a click point only: the
 * address held in data-identifier is never read out of the page.
 */
function readChooserInPage() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  // The consent page ("X wants access to your Google Account") has no account
  // rows. Known by its fixed wording; any miss falls back to the timeout.
  const text = (document.body && document.body.textContent) || "";
  if (/wants (?:access|to access) (?:to )?your google account|will share your name, email address/i.test(text)) {
    return { state: "consent", count: 0 };
  }
  const rows = Array.from(document.querySelectorAll("[data-identifier]")).filter(visible);
  if (rows.length === 1) {
    const r = rows[0].getBoundingClientRect();
    return { state: "one-account", count: 1, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }
  if (rows.length > 1) return { state: "multiple-accounts", count: rows.length };
  if (document.querySelector('input[type="password"]')) return { state: "password", count: 0 };
  const email = document.querySelector('input[type="email"]');
  if (email && visible(email)) return { state: "email-entry", count: 0 };
  return { state: "no-account", count: 0 };
}

// ── real I/O (each browser dependency is required at call time) ──────────────

/** Run one probe in the bound tab. Returns the probe's object, or null. */
async function evaluateInPage(probe) {
  const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
  const runtime = cdpState.get("_cdpRuntime");
  if (!runtime || typeof runtime.evaluate !== "function") return null;
  const r = await withEvaluateTimeout(
    async () => runtime.evaluate({ expression: "(" + probe.toString() + ")()", returnByValue: true }),
    { label: "google-signin:probe" },
  );
  const v = r && r.result ? r.result.value : null;
  return v && typeof v === "object" ? v : null;
}

/** Trusted mouse click at viewport coordinates (the Input domain). */
async function trustedClick(x, y) {
  const input = cdpState.get("_cdpInput");
  if (!input || typeof input.dispatchMouseEvent !== "function") return false;
  const at = { x: Math.round(Number(x)), y: Math.round(Number(y)) };
  await input.dispatchMouseEvent({ type: "mouseMoved", x: at.x, y: at.y });
  await input.dispatchMouseEvent({ type: "mousePressed", x: at.x, y: at.y, button: "left", buttons: 1, clickCount: 1 });
  await input.dispatchMouseEvent({
    type: "mouseReleased",
    x: at.x,
    y: at.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  return true;
}

async function currentUrlReal() {
  const out = await evaluateInPage(locationInPage);
  const u = out && out.u;
  return typeof u === "string" ? u : null;
}

async function listPagesReal() {
  const { listTabs } = require("./cdp-registry");
  const listing = await listTabs();
  if (!listing || !listing.ok || !Array.isArray(listing.tabs)) return [];
  return listing.tabs.map((t) => ({ id: t.id, url: String(t.url || "") }));
}

async function switchToReal(id) {
  const { setActiveTab } = require("./cdp-registry");
  const r = await setActiveTab(id);
  return !!(r && r.ok);
}

/** The full gate against the real config, the real launcher seam and P0-A's owner. */
function gateReal(targetUrl, wallUrl) {
  const security = require("../runtime/runtime-config-reader").readConfig()?.security || {};
  const p0a = require("./oauth-consent-browser");
  return decide({
    carry: p0a.decideCarry(),
    owned: p0a.isOwnedDebugInstance(),
    config: security,
    targetUrl,
    wallUrl,
  });
}

const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function remember(origin) {
  _attemptedAt.set(origin, Date.now());
  if (_attemptedAt.size > MAX_REMEMBERED_ORIGINS) {
    const oldest = _attemptedAt.keys().next().value;
    _attemptedAt.delete(oldest);
    _verdicts.delete(oldest);
  }
}

// ── flow ─────────────────────────────────────────────────────────────────────

/** Get to a Google page: the one already open, or the one the button opens. */
async function reachGooglePage(c) {
  const here = await c.currentUrl();
  if (isGoogleAccounts(here)) return { route: "chooser-only" };
  const known = new Set((await c.listPages()).map((t) => t.id));
  const button = await c.page(findGoogleButtonInPage);
  if (!button || !button.found) return { fail: "no-google-button" };
  if (button.ambiguous) return { fail: "ambiguous-google-button" };
  if (!(await c.click(button.x, button.y))) return { fail: "input-domain-unavailable" };
  const deadline = Date.now() + c.waits.popup;
  for (;;) {
    const now = await c.currentUrl();
    if (isGoogleAccounts(now)) return { route: "same-tab" };
    const tabs = await c.listPages();
    const popup = tabs.find((t) => isGoogleAccounts(t.url) && !known.has(t.id));
    if (popup) {
      // Leaving this tab is only allowed once coming back to it is guaranteed.
      if (!c.state.originTabId) c.state.originTabId = (tabs.find((t) => t.url === now) || {}).id || null;
      if (!c.state.originTabId) return { fail: "origin-tab-unknown" };
      if (!(await c.switchTo(popup.id))) return { fail: "could-not-switch-tab" };
      c.state.leftOriginTab = true;
      c.state.popupTabId = popup.id;
      return { route: "popup-tab" };
    }
    if (Date.now() >= deadline) return { fail: "google-tab-not-found" };
    await c.sleep(c.waits.poll);
  }
}

/** Wait until Google hands the tab back to the site, clicking one account at most. */
async function passGooglePage(c) {
  const deadline = Date.now() + c.waits.leave;
  let stillSince = 0;
  let lastUrl = null;
  for (;;) {
    const url = await c.currentUrl();
    if (typeof url === "string" && url && !isGoogleAccounts(url)) return {};
    // A popup that closed itself has handed control back. Whether the sign-in
    // succeeded is proven by the caller's re-navigation, not assumed here.
    if (!url && c.state.popupTabId) {
      const open = (await c.listPages()).some((t) => t.id === c.state.popupTabId);
      if (!open) return {};
    }
    if (needsHuman(url)) return { fail: "needs-human" };
    const chooser = await c.page(readChooserInPage);
    const settled = url === lastUrl && url !== null;
    lastUrl = url;
    if (!chooser || !settled) {
      stillSince = 0; // the page is still moving: an empty reading means nothing yet
    } else if (chooser.state === "multiple-accounts") {
      return { fail: "multiple-accounts" };
    } else if (chooser.state === "password") {
      return { fail: "password-required" };
    } else if (chooser.state === "consent") {
      return { fail: "consent-required" };
    } else if (chooser.state === "one-account") {
      if (!c.state.choseAccount && (await c.click(chooser.x, chooser.y))) c.state.choseAccount = true;
      stillSince = 0;
    } else if (!c.state.choseAccount && (chooser.state === "email-entry" || chooser.state === "no-account")) {
      // Only a reading that holds on a still page counts: while the chooser
      // renders, the rows are not in the document yet.
      if (!stillSince) stillSince = Date.now();
      if (Date.now() - stillSince >= c.waits.settle) return { fail: "no-google-session" };
    } else {
      stillSince = 0;
    }
    if (Date.now() >= deadline) return { fail: "google-page-timeout" };
    await c.sleep(c.waits.poll);
  }
}

// ── public API ───────────────────────────────────────────────────────────────

/** Forget every attempt and the re-entry flag (tests / new session). */
function resetForTest() {
  _attemptedAt.clear();
  _verdicts.clear();
  _running = false;
}

/**
 * Attempt the Google sign-in for one origin. Never throws.
 * `io` exists so tests can drive the whole flow without a browser.
 * @returns {Promise<{attempted: boolean, ok?: boolean, reason?: string, route?: string, choseAccount?: boolean}>}
 */
async function attemptGoogleSignin(args) {
  const { targetUrl, wallUrl } = args || {};
  const io = (args && args.io) || {};
  const site = hostnameOf(targetUrl);
  if (_running) return { attempted: false, reason: "re-entrant" };
  if (_attemptedAt.has(site)) {
    // [P1 2026-12-12] A verdict that needs the user is final. Report it again so the
    // owner ends there, instead of falling through to the escalation that closes the
    // very tab the user has to act in. Nothing is clicked a second time.
    const pending = _verdicts.get(site);
    if (pending) return { attempted: true, ok: false, reason: pending };
    return { attempted: false, reason: "already-attempted" };
  }

  let verdict;
  try {
    // awaited: the real gate is sync, an injected one may not be — never judge a Promise.
    verdict = await (io.gate || gateReal)(targetUrl, wallUrl);
  } catch (e) {
    logger.warn(`[google-signin] gate unreadable (${e?.message || String(e)})`);
    return { attempted: false, reason: "gate-error" };
  }
  if (!verdict || verdict.ok !== true) return { attempted: false, reason: (verdict && verdict.reason) || "gate-error" };

  const c = {
    page: io.page || evaluateInPage,
    click: io.click || trustedClick,
    currentUrl: io.currentUrl || currentUrlReal,
    listPages: io.listPages || listPagesReal,
    switchTo: io.switchTo || switchToReal,
    activeTabId: io.activeTabId || (() => cdpState.get("_activeTargetId")),
    sleep: io.sleep || sleepReal,
    waits: Object.assign({ popup: POPUP_WAIT_MS, leave: LEAVE_WAIT_MS, settle: SETTLE_MS, poll: POLL_MS }, io.waits),
    state: { originTabId: null, popupTabId: null, leftOriginTab: false, choseAccount: false },
  };
  // getCDPClient() binds to the first page target WITHOUT pinning it when no
  // tab was pinned explicitly, so "no id" does not mean "no tab". The popup
  // route resolves the tab from its page URL before it ever leaves it.
  c.state.originTabId = c.activeTabId() || null;

  remember(site);
  _running = true;
  let outcome;
  try {
    const reached = await reachGooglePage(c);
    outcome = reached.fail ? { fail: reached.fail } : Object.assign({ route: reached.route }, await passGooglePage(c));
  } catch (e) {
    logger.warn(`[google-signin] attempt threw (${e?.message || String(e)})`);
    outcome = { fail: "error" };
  } finally {
    if (c.state.leftOriginTab && c.state.originTabId) {
      try {
        await c.switchTo(c.state.originTabId);
      } catch (e) {
        logger.warn(`[google-signin] could not return to the site tab (${e?.message || String(e)})`);
      }
    }
    _running = false;
  }

  const common = { attempted: true, choseAccount: c.state.choseAccount };
  if (outcome.fail) {
    if (adviceFor(outcome.fail)) _verdicts.set(site, outcome.fail);
    return Object.assign(common, { ok: false, reason: outcome.fail });
  }
  return Object.assign(common, { ok: true, route: outcome.route });
}

module.exports = {
  attemptGoogleSignin,
  adviceFor,
  decide,
  hostAllowed,
  isGoogleAccounts,
  needsHuman,
  resolveAllowedHosts,
  resetForTest,
  _internals: { DEFAULT_ALLOWED_HOSTS, HUMAN_PATH_PARTS, HUMAN_REASONS, findGoogleButtonInPage, readChooserInPage },
};
