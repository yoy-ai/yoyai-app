"use strict";
/**
 * IdentityCard — per-origin ACCOUNT-level login memory (Wave 2, 2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY: cdp-session-store (R2) already remembers "origin X is logged in"
 * (boolean), but Boss pain #2 is identity-level: agents land on the WRONG
 * account's tab, or can't tell WHICH identity a session belongs to — so
 * automation acts as the wrong user or re-logins needlessly.
 *
 * STRATEGY (research/pc-automation-2026-10): "Login identity card" — the SOTA
 * gap nobody ships: local + private + identity persistence per origin.
 *
 * MODEL (a "card"):
 *   { origin, account, method, loginOk, confidence, markers[], detectedAt }
 *   - account: email/handle detected from DOM (per-site markers) or cookie
 *   - method:  'dom-marker' | 'cookie' | 'user-asserted' | 'profile'
 *   - confidence: 'high' (explicit DOM marker) | 'medium' (cookie) | 'low' (boolean only)
 *
 * ARCHITECTURE: presentation-layer ONLY (same doctrine as session-store):
 *   - persistence reuses cdp-session-store.recordOrigin(url, loginOk, extra)
 *     — cards ride the existing atomic-write LRU store; no new file, no new engine coupling
 *   - detection = in-page evaluation function (serialized, run by caller via
 *     existing CDP Runtime.evaluate paths) — this module NEVER talks CDP itself
 *
 * Integration points:
 *   - TabGovernor.arbitrate({ wantAccount }) — L1 match upgraded from
 *     "same origin" to "same origin + matching card" when cards are known
 *   - any navigate/login flow may call buildCardFromPage() with the evaluate
 *     result and cardFor()/cardsFor() to consult memory
 */
const store = require("./cdp-session-store");

// ── Marker registry: per-site DOM → account extraction ──────────────────────
// Each site: array of selectors; first match's textContent (trimmed, ≤80 chars)
// is the account. Keep regex-safe (innerHTML NEVER — text only).
const X_ACCOUNT_SWITCHER = ['[data-testid="SideNav_AccountSwitcher_Button"]'];
const SITE_MARKERS = {
  "mail.google.com": [
    'a[aria-label*="Google Account"]', // "Google Account: <name> (<address>)"
    'div[aria-label*="Google Account"]',
  ],
  "github.com": ['meta[name="user-login"]'], // content attr handled below
  "x.com": X_ACCOUNT_SWITCHER,
  "twitter.com": X_ACCOUNT_SWITCHER,
  "linkedin.com": ['.global-nav__me-photo, [data-control-name="nav.me"]'],
  "discord.com": ['[aria-label*="User Settings"], section[aria-label="User area"]'],
};

// Generic cookie hints when the origin has no specific markers:
// cookie-name → whoami-style value (never password cookies!)
const GENERIC_COOKIE_HINTS = ["user_email", "email", "account", "username", "login_email"];

function _originOf(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return null;
  }
}

/**
 * Build the in-page evaluation function (source string) — the caller runs it
 * via its own CDP evaluate path. Returns { loginOk, account, markers[], errors[] }.
 * Pure DOM reads: selectors text + a denylisted cookie name probe.
 *
 * DOM failures (detached document, CSP-restricted cookie jar, DOM-less test
 * context) are REPORTED in the bounded `errors` array instead of vanishing:
 * max 3 entries × 40 chars, so the payload stays small on a hot evaluate path.
 */
function buildPageProbe(origin) {
  const host = origin ? origin.replace(/^https?:\/\//, "").toLowerCase() : "";
  const siteSelectors = SITE_MARKERS[host] || [];
  return `(function () {
    const seen = [];
    const errs = [];
    const note = function (tag) {
      if (errs.length < 3) errs.push(String(tag).slice(0, 40));
    };
    let account = null;
    let cookieHint = null;
    ${JSON.stringify(siteSelectors)}.forEach(function (sel) {
      try {
        const el = document.querySelector(sel);
        if (!el) return;
        const txt = (el.getAttribute("content") || el.getAttribute("aria-label") ||
          el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80);
        if (txt) { seen.push(sel); if (!account) account = txt; }
      } catch (e) { note("sel:" + sel); }
    });
    // github meta content
    try {
      const m = document.querySelector('meta[name="user-login"]');
      if (m && m.getAttribute("content")) { account = m.getAttribute("content"); seen.push("meta[user-login]"); }
    } catch (e) { note("meta:user-login"); }
    // [HEADER-ACCOUNT 2026-12-19] Per-site SITE_MARKERS only cover a few hosts.
    // Google Search Console, Bing Webmaster and WordPress wp-admin expose the
    // signed-in account in a header chip instead. Scan a bounded node set for an
    // aria-label / title / text carrying an e-mail, so the card can still answer
    // "which account is this tab" on origins with no marker registered.
    try {
      const HDR = 'a[aria-label],button[aria-label],div[aria-label],[data-ogsr-up],header a,header span,#mectrl_currentAccount_secondary,#other_accounts a';
      const nodes = document.querySelectorAll(HDR);
      const limit = Math.min(nodes.length, 60);
      for (let i = 0; i < limit && !account; i++) {
        const n = nodes[i];
        const raw = String(n.getAttribute('aria-label') || n.getAttribute('title') || n.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
        if (!raw) continue;
        const em = raw.match(/[^@\\s]+@[^@\\s]+\\.[^@\\s]+/);
        if (em) { account = em[0]; seen.push('header-email'); }
      }
    } catch (e) { note('header-scan'); }
    // login-wall heuristic: password field visible & no account marker
    let loginOk = !!account;
    try {
      const pw = document.querySelector('input[type="password"]:not([hidden])');
      loginOk = account ? true : !pw;
    } catch (e) { note("login-wall"); }
    // generic cookie hints (names only, value snippet for email-ish ones)
    try {
      const cookies = document.cookie.split(";");
      for (const c of cookies) {
        const name = c.split("=")[0].trim().toLowerCase();
        if (${JSON.stringify(GENERIC_COOKIE_HINTS)}.indexOf(name) !== -1) {
          const val = decodeURIComponent(c.slice(c.indexOf("=") + 1)).trim();
          if (val && val.length <= 80 && /^[^\\s@]+@[^\\s@]+$/.test(val)) { cookieHint = val; break; }
        }
      }
    } catch (e) { note("cookie"); }
    if (!account && cookieHint) { account = cookieHint; seen.push("cookie:" + "email"); }
    return { loginOk: loginOk, account: account, markers: seen, errors: errs };
  })()`;
}

// in-process card cache (store keeps the boolean memory; we keep identity detail)
const _cards = new Map();

/**
 * SINGLE OWNER of the `_cards` key format `${origin}::${account}`.
 * Every reader goes through here so the prefix contract lives in one place.
 */
function _originCards(org) {
  const out = [];
  if (!org) return out;
  const prefix = `${org}::`;
  for (const [k, c] of _cards) if (k.startsWith(prefix)) out.push(c);
  return out;
}

/** SINGLE OWNER of the session-store read (boolean-level memory). */
function _storeHistory(url) {
  try {
    return store.getOriginHistory(url) || null;
  } catch (_) {
    return null;
  }
}

/**
 * Build a card from the probe result and PERSIST it via session-store.
 * @param {string} url       page url (origin extracted here)
 * @param {object} probeRes  { loginOk, account, markers[] } from in-page eval
 * @param {object} [opts]    { method, userAsserted }
 */
function recordCard(url, probeRes, opts = {}) {
  if (!probeRes || typeof probeRes !== "object") return null;
  const org = _originOf(url);
  if (!org) return null;
  const account = (probeRes.account || "").toString().trim().slice(0, 80) || null;
  const markers = Array.isArray(probeRes.markers) ? probeRes.markers.slice(0, 10) : [];
  const card = {
    origin: org,
    account: opts.userAsserted || account,
    method: opts.userAsserted
      ? "user-asserted"
      : markers.some((m) => m.startsWith("cookie:"))
        ? "cookie"
        : account
          ? "dom-marker"
          : "none",
    loginOk: !!probeRes.loginOk,
    confidence: opts.userAsserted ? "high" : account ? (markers.length ? "high" : "medium") : "low",
    markers,
    detectedAt: new Date().toISOString(),
  };
  // ride the existing atomic LRU store (no new persistence file)
  try {
    store.recordOrigin(url, card.loginOk, { via: card.method, account: card.account });
  } catch (e) {
    console.debug("[IdentityCard] store persist failed (card still returned):", e.message);
  }
  _cards.set(`${org}::${card.account || ""}`, card);
  return card;
}

/** Best card known for a url's origin (optionally filtered by account). */
function cardFor(url, opts = {}) {
  const org = _originOf(url);
  if (!org) return null;
  if (opts.account) return _cards.get(`${org}::${opts.account}`) || null;
  const known = _originCards(org);
  if (known.length) return known[0];
  // degrade gracefully to boolean memory from session-store
  const hist = _storeHistory(url);
  if (hist && hist.loginOk) {
    return {
      origin: org,
      account: hist.account || null,
      loginOk: true,
      confidence: "low",
      markers: [],
      detectedAt: hist.lastSeen,
      method: hist.via || "store",
    };
  }
  return null;
}

/** All known cards for an origin. */
function cardsFor(url) {
  return _originCards(_originOf(url));
}

/**
 * Identity-aware tab pick for TabGovernor L1: given live tabs and an optional
 * wanted account, score each tab. Tabs whose url origin has a matching card
 * win over plain same-origin tabs. Returns {tabId, card, why} or null.
 *
 * Every tab in `pool` shares one origin, so the card lookup is per-ORIGIN and
 * happens once — not once per tab.
 */
function pickTabWithIdentity(tabs, wantUrl, wantAccount) {
  const want = _originOf(wantUrl || "");
  if (!want || !Array.isArray(tabs)) return null;
  const pool = tabs.filter((t) => t && t.id && (!t.type || t.type === "page") && _originOf(t.url || "") === want);
  if (!pool.length) return null;
  if (wantAccount) {
    const acct = String(wantAccount).toLowerCase();
    const exact = _cards.get(`${want}::${acct}`);
    if (exact && exact.loginOk) return { tabId: pool[0].id, card: exact, why: `identity:${acct}` };
  }
  const known = _originCards(want);
  if (known.length && known[0].loginOk && known[0].confidence !== "low") {
    return { tabId: pool[0].id, card: known[0], why: "identity:any" };
  }
  return { tabId: pool[0].id, card: null, why: "origin-only" };
}

/** Boss/user explicitly tells us who is logged in (highest confidence). */
function assertAccount(url, account) {
  return recordCard(
    url,
    { loginOk: true, account, markers: ["user-asserted"] },
    { userAsserted: String(account).slice(0, 80) },
  );
}

function clearMemory() {
  _cards.clear();
}

module.exports = {
  buildPageProbe,
  recordCard,
  cardFor,
  cardsFor,
  pickTabWithIdentity,
  assertAccount,
  clearMemory,
};
