/**
 * R15 Pass 2 — B1 auth-guard + B4 click-verification contract tests
 * Locks:
 *   - login-wall detection fires on auth URLs (host + path patterns)
 *   - DOM probe scoring (password prominence = wall)
 *   - STOP guidance emitted (never auto-type credentials)
 *   - source guards: cdp navigate wires detectLoginWall, click wires verification
 */

// ── B1: auth-guard unit behavior ─────────────────────────────────────────────
const { detectLoginWall, _internals } = require("../../tools/auth-guard");
const { scoreDomProbe, AUTH_HOSTS, AUTH_PATH_PATTERNS } = _internals;

describe("R15 B1 auth-guard — login wall detection", () => {
  test("AUTH-1: SSO host URL is a decisive login wall", async () => {
    const r = await detectLoginWall({ url: "https://accounts.google.com/o/oauth2/v2/auth" });
    expect(r.loginWall).toBe(true);
    expect(r.confidence).toBeGreaterThanOrEqual(0.5);
    expect(r.recommendation).toMatch(/STOP/i);
  });

  test("AUTH-2: login path pattern is a wall", async () => {
    const r = await detectLoginWall({ url: "https://example.com/wp-login.php?redirect_to=home" });
    expect(r.loginWall).toBe(true);
    expect(r.signals.some((s) => s.includes("auth-path"))).toBe(true);
  });

  test("AUTH-3: normal content page is NOT a wall", async () => {
    const r = await detectLoginWall({
      url: "https://example.com/products/list",
      evaluate: async () => ({ pwCount: 0, textLen: 5000 }),
    });
    expect(r.loginWall).toBe(false);
    expect(r.recommendation).toBe("");
  });

  test("AUTH-4: DOM probe — prominent password field + thin content = wall", async () => {
    const r = await detectLoginWall({
      url: "https://shop.example.com/checkout", // no URL signal
      evaluate: async () => ({ pwCount: 1, textLen: 120, signInHeading: true }),
    });
    expect(r.loginWall).toBe(true);
    expect(r.signals.some((s) => s.includes("password-field"))).toBe(true);
  });

  test("AUTH-5: OTP field yields user-must-provide guidance (no guessing)", async () => {
    const r = await detectLoginWall({
      url: "https://idp.example.com/mfa/verify",
      evaluate: async () => ({ pwCount: 0, otpField: true, textLen: 200 }),
    });
    expect(r.loginWall).toBe(true);
    expect(r.recommendation).toMatch(/2FA|OTP/i);
    expect(r.recommendation).toMatch(/user/i);
  });

  test("AUTH-6: password field on a CONTENT page (e.g. change-password section) needs corroboration", () => {
    // password field alone (0.5) on a long content page: no thin-content bonus → still a wall by design,
    // but scoring must reflect lower confidence and include only the pw signal
    const s = scoreDomProbe({ pwCount: 1, textLen: 5000 });
    expect(s.hit).toBe(true); // >= 0.5 by design (conservative: never type into unknown pw page)
    expect(s.score).toBe(0.5);
    expect(s.signals).toEqual(["password-field(1)"]);
  });

  test("AUTH-7: empty/invalid URL returns clean non-wall", async () => {
    const r = await detectLoginWall({ url: "" });
    expect(r.loginWall).toBe(false);
  });

  test("AUTH-8: evaluate failure degrades gracefully (URL-only mode)", async () => {
    const r = await detectLoginWall({
      url: "https://portal.example.com/dashboard",
      evaluate: async () => {
        throw new Error("blocked");
      },
    });
    expect(r.loginWall).toBe(false); // no URL signal + no probe = not a wall
  });

  test("AUTH-9: known auth hosts list includes the big SSOs", () => {
    ["accounts.google.com", "login.microsoftonline.com", "okta.com"].forEach((h) => {
      expect(AUTH_HOSTS.some((x) => h === x || h.endsWith("." + x))).toBe(true);
    });
    expect(AUTH_PATH_PATTERNS.some((re) => re.test("/users/sign_in"))).toBe(true);
  });
});

// ── Source guards: wiring must survive future edits ──────────────────────────
const fs = require("fs");
const path = require("path");
const CDP_SRC = fs.readFileSync(path.join(__dirname, "../../tools/cdp-browser.js"), "utf8"); // [AME C52] nav split: source contracts follow the moved bytes
const CDP_NAV =
  fs.readFileSync(path.join(__dirname, "../../tools/cdp-nav.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/cdp-registry.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/cdp-interact.js"), "utf8"); // [AME C79] + registry/interact
const CDP_SRCAll = CDP_SRC + "\n" + CDP_NAV;

describe("R15 source guards — cdp-browser wiring", () => {
  test("WIRE-1: cdp navigate() calls detectLoginWall after load", () => {
    expect(CDP_SRCAll).toContain("detectLoginWall");
    expect(CDP_SRCAll).toContain("loginWall: true");
    expect(CDP_SRCAll).toMatch(/readyState/); // real load-wait, not blind sleep
  });

  test("WIRE-2: cdp click() performs post-action verification", () => {
    expect(CDP_SRCAll).toContain("[R15-B4]");
    expect(CDP_SRCAll).toContain("verified");
    expect(CDP_SRCAll).toContain("urlChanged");
  });

  test("WIRE-2b: insertText verification degradation is observable", () => {
    expect(CDP_SRCAll).toContain("insertVerifyErrors");
    expect(CDP_SRCAll).toContain("per-char fallback engaged");
  });

  test("WIRE-3: auth-guard module present", () => {
    const p = path.join(__dirname, "../../tools/auth-guard.js");
    expect(fs.existsSync(p)).toBe(true);
  });
});

// ── B2/B3 wiring guards (appended pass 2) ────────────────────────────────────
describe("R15 B2+B3 — executeJS iframe piercing + SPA fallback", () => {
  test("WIRE-4: executeJS wires iframe auto-piercing", () => {
    expect(CDP_SRCAll).toContain("[R15-B3]");
    expect(CDP_SRCAll).toContain("iframe[");
    expect(CDP_SRCAll).toMatch(/contentDocument/);
  });

  test("WIRE-5: executeJS wires SPA fallback guidance", () => {
    expect(CDP_SRCAll).toContain("[R15-B2]");
    expect(CDP_SRCAll).toContain("spaFallbackHint");
  });

  test("WIRE-6: executeJS reports which frame answered", () => {
    expect(CDP_SRCAll).toMatch(/frame: pierced\.frame/);
  });
});

// [AME guard re-anchor 2026-11-10] deliberate re-pin after cdp-interact observability merge.

// [P0-B GOOGLE-SIGNIN re-anchor 2026-12-12] cdp-nav.js gained the opt-in Google
// sign-in hook (L0 of the login chain). The auth-guard contract it has to keep:
// it runs BEFORE the real-profile escalation, and it never types a credential.
describe("R15 source guards — opt-in Google sign-in (P0-B)", () => {
  const NAV = fs.readFileSync(path.join(__dirname, "../../tools/cdp-nav.js"), "utf8");
  const GS = fs.readFileSync(path.join(__dirname, "../../tools/google-signin-escalation.js"), "utf8");

  test("WIRE-7: the Google sign-in hook is wired before the W30 real-profile escalation", () => {
    const body = NAV.slice(NAV.indexOf("async function _loginWallOutcome("));
    const google = body.indexOf("await _googleSigninOnce(url, finalUrl, auth)");
    const escalate = body.indexOf("await _w30EscalateOnce(url, finalUrl, _profileModeOverride)");
    expect(google).toBeGreaterThan(-1);
    expect(escalate).toBeGreaterThan(google);
  });

  test("WIRE-8: the Google sign-in owner never types or inserts text", () => {
    expect(GS).not.toMatch(/insertText|dispatchKeyEvent|\.type\(/);
  });

  // [P1 GOOGLE-SIGNIN re-anchor 2026-12-12] The owner now also keeps the verdict
  // of an attempt per origin, so a re-navigate that meets the wall again does
  // not fall through to W30. The contract is the same one — it is still a
  // source guard on the owner and it still never types a credential.
  test("WIRE-9: a verdict that needs the user is reported again, never re-attempted", () => {
    const body = GS.slice(GS.indexOf("async function attemptGoogleSignin("));
    const early = body.indexOf("_verdicts.get(site)");
    const replay = body.indexOf("if (pending) return { attempted: true, ok: false, reason: pending };");
    const already = body.indexOf('return { attempted: false, reason: "already-attempted" }');
    expect(early).toBeGreaterThan(-1);
    expect(replay).toBeGreaterThan(early);
    expect(already).toBeGreaterThan(replay);
  });
});

// [SITE-CONSENT-REANCHOR 2026-12-13] Boss rule: the user's real profile carries
// their logged-in identity. R15 owns the login-wall chain, so it owns the new
// precondition: the W30 escalation may only run with PER-SITE consent.
describe("R15 re-anchor — real-profile escalation needs per-site consent", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.resolve(__dirname, "../../tools/cdp-nav.js"), "utf8");

  test("AUTH-10: the W30 escalation asks the consent store before touching the profile", () => {
    const gate = src.indexOf("siteConsent.checkConsent(url)");
    expect(gate).toBeGreaterThan(-1);
    const escalate = src.indexOf('cdpState.set("_loginEscalated", true)');
    expect(escalate).toBeGreaterThan(gate);
  });

  test("AUTH-11: a withheld consent stops the chain before closeCDP (no profile teardown)", () => {
    const gate = src.indexOf("const consent = siteConsent.checkConsent(url);");
    const escalate = src.indexOf('cdpState.set("_loginEscalated", true)', gate);
    const block = src.slice(gate, escalate);
    expect(block).toContain("if (!consent.allowed)");
    expect(block).toContain("return null;");
    expect(block).not.toContain("closeCDP");
  });

  test("AUTH-12: the wall report offers the three-way ask instead of a dead end", () => {
    expect(src).toContain("consentRequired:");
    expect(src).toContain('"always", "once", "deny"');
  });
});
