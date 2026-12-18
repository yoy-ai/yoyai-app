/**
 * auth-guard.js — B1 authentication wall detector (R15 Pass 2)
 *
 * WHY: Across 6 agents' failure history (338 automation lessons analyzed),
 * the #1 silent killer is the AUTHENTICATION WALL (~45 failures):
 *   - Agent lands on a login page, types into it, "succeeds", reads nothing
 *   - 2FA / session expiry silently redirects mid-task
 *   - Expired tokens surface as 401 only AFTER wasted work
 *
 * Strategy: detect login walls IMMEDIATELY after navigation via
 *   1. URL heuristics (known auth hosts + path patterns)
 *   2. DOM signals (password field prominence)
 * so the agent STOPS before typing into the wrong page
 * (R15 acceptance: "無錯窗輸入 / 目標不確定即停").
 */

"use strict";

// ── URL-based signals ────────────────────────────────────────────────────────
// Hosts that are ALWAYS auth pages (SSO / identity providers)
const AUTH_HOSTS = [
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "appleid.apple.com",
  "auth0.com",
  "okta.com",
  "id.atlassian.com",
  "github.com/login", // path-qualified below, but keep host root for safety
];

// Path fragments that usually indicate an auth page (checked only on the path)
const AUTH_PATH_PATTERNS = [
  /\/login/i,
  /\/log-?in/i,
  /\/sign[-_]?in/i,
  /\/signin/i,
  /\/auth(\/|$|\?)/i,
  /\/sessions\/new/i,
  /\/account\/login/i,
  /\/user\/login/i,
  /\/wp-login\.php/i,
  /\/idp\//i,
  /\/oauth2?\/authorize/i,
  /\/sso\//i,
  /\/2fa/i,
  /\/mfa(\/|$|\?)/i,
  /\/challenge/i,
  /\/verify(-identity|-code)?(\/|$|\?)/i,
];

// ── DOM-based signals (evaluated in page context) ────────────────────────────
// A page is LIKELY a login wall when a password field is PROMINENT:
// visible password inputs + low body text content (i.e. the form IS the page).
const DOM_PROBE = `(() => {
  try {
    const pwFields = [...document.querySelectorAll('input[type="password"]')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      });
    if (pwFields.length === 0) return { pwCount: 0 };
    const bodyText = (document.body ? document.body.innerText : '') || '';
    const textLen = bodyText.replace(/\\s+/g, ' ').trim().length;
    const otpField = !!document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i][maxlength]');
    const remember = !!document.querySelector('input[name*="remember" i]');
    const headings = [...document.querySelectorAll('h1,h2,[role="heading"]')]
      .map(h => (h.textContent || '').trim().toLowerCase()).filter(Boolean);
    const signInHeading = headings.some(h =>
      /log\\s*in|sign\\s*in|verify|two-?factor|authentication|確認|登入|登录|サインイン|로그인|เข้าสู่ระบบ|đăng nhập/i.test(h));
    return { pwCount: pwFields.length, textLen, otpField, signInHeading };
  } catch (e) { return { probeError: String(e) }; }
})()`;

// A login wall is CONFIRMED when DOM probe shows a prominent password field
// AND supporting signals (short page / otp / sign-in heading).
function scoreDomProbe(probe) {
  if (!probe || probe.probeError || !probe.pwCount) return { hit: false, score: 0, signals: [] };
  const signals = [];
  let score = 0;
  if (probe.pwCount > 0) {
    score += 0.5;
    signals.push(`password-field(${probe.pwCount})`);
  }
  if (probe.textLen !== undefined && probe.textLen < 800) {
    score += 0.2;
    signals.push(`thin-content(${probe.textLen}ch)`);
  }
  if (probe.otpField) {
    score += 0.15;
    signals.push("otp-field");
  }
  if (probe.signInHeading) {
    score += 0.15;
    signals.push("sign-in-heading");
  }
  return { hit: score >= 0.5, score: Math.min(1, score), signals };
}

// [W3-LOGINTAB] URL-only auth check for cross-tab scanning — no DOM needed.
// Used by navigate() login-wall handler to find OTHER tabs on the same site
// that are ALREADY past auth (Boss pain: agent hits login wall and asks the
// user to log in, while a logged-in tab sits in another window).
function isAuthUrl(url) {
  if (!url || typeof url !== "string") return false;
  try {
    const u = new URL(url);
    if (AUTH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return true;
    return AUTH_PATH_PATTERNS.some((re) => re.test(u.pathname));
  } catch (_) {
    return false;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Detect whether the current page is an authentication wall.
 * @param {{ url: string, evaluate: (expr: string) => Promise<any> }} ctx
 *   url       — current page URL (after navigation)
 *   evaluate  — function that runs a JS expression in the page and returns its value
 * @returns {Promise<{loginWall: boolean, confidence: number, url: string, signals: string[], recommendation: string}>}
 */
async function detectLoginWall(ctx) {
  const out = {
    loginWall: false,
    confidence: 0,
    url: (ctx && ctx.url) || "",
    signals: [],
    recommendation: "",
  };
  if (!ctx || !ctx.url) return out;

  // 1) URL signals
  let urlHit = null;
  try {
    const u = new URL(ctx.url);
    if (AUTH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
      urlHit = `auth-host(${u.hostname})`;
    } else {
      const match = AUTH_PATH_PATTERNS.find((re) => re.test(u.pathname));
      if (match) urlHit = `auth-path(${u.pathname.slice(0, 60)})`;
    }
  } catch (_) {
    /* expected: invalid/non-HTTP URL (about:, chrome:) — non-fatal, rely on DOM probe below */
  }

  // 2) DOM probe (best effort — pages may block evaluation)
  let probe = null;
  if (typeof ctx.evaluate === "function") {
    try {
      probe = await ctx.evaluate(DOM_PROBE);
    } catch (_) {
      /* expected: page blocks evaluation (CSP/cross-origin/mid-nav) — non-fatal,
         probe stays null so scoring below falls back to URL-only signals. */
      probe = null;
    }
    if (typeof probe === "string") {
      try {
        probe = JSON.parse(probe);
      } catch (_) {
        /* expected: evaluate returned a non-JSON string — non-fatal, keep raw;
           scoreDomProbe treats it as no-signal (pwCount undefined). */
      }
    }
  }
  const dom = scoreDomProbe(probe);

  // 3) Combine: either signal alone is advisory; both together confirm.
  if (urlHit) {
    out.signals.push(urlHit);
    out.confidence += 0.5;
  }
  if (dom.hit) {
    out.signals.push(...dom.signals);
    out.confidence += dom.score;
  }
  out.confidence = Math.min(1, Number(out.confidence.toFixed(2)));

  // URL hit alone (e.g. SSO host) is decisive enough — those hosts are never content pages.
  out.loginWall = Boolean(urlHit) || dom.hit;

  if (out.loginWall) {
    const isOtp = probe && probe.otpField;
    out.recommendation = isOtp
      ? "STOP: page is asking for a 2FA/OTP code — the USER must provide it. Do not type anything or guess codes."
      : "STOP: authentication wall detected. Do NOT fill credentials or interact. Report to user: which site, which account, then wait for instructions or ask user to log in manually.";
  }
  return out;
}

module.exports = {
  detectLoginWall,
  isAuthUrl,
  _internals: { AUTH_HOSTS, AUTH_PATH_PATTERNS, scoreDomProbe, DOM_PROBE },
};
