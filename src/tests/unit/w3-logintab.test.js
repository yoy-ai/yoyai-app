/**
 * [W3-LOGINTAB] Regression tests — login-wall tab suggestion
 *
 * Boss pain (2026-10-16): agent hits a login wall and asks the user to log
 * in, while a logged-in tab on the SAME site sits in another window/tab.
 * W3 wires navigate() to suggest those already-authed tabs automatically.
 *
 * Covers:
 *  W3a  same-site non-auth tab suggested (SSO redirect scenario)
 *  W3b  active wall tab itself never suggested
 *  W3c  cross-site tabs ignored
 *  W3d  same-site AUTH tabs (another login page) NOT suggested
 *  W3e  suggestion list capped + fields truncated
 *  W3f  no hosts → empty list
 *  W3g  isAuthUrl URL-only checks (auth host / auth path / clean app URL)
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const cdp = require("../../tools/cdp-browser.js");
const { isAuthUrl } = require("../../tools/auth-guard.js");
const suggest = cdp._suggestLoggedInTabs;

const TABS = [
  { id: "wall-1", title: "Sign in", url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x" },
  { id: "app-1", title: "My Dashboard", url: "https://app.example.com/home" },
  { id: "login-2", title: "Login", url: "https://app.example.com/login" },
  { id: "other-1", title: "GitHub", url: "https://github.com/owner/repo" },
];

describe("[W3] _suggestLoggedInTabs — pure helper", () => {
  it("W3a: suggests same-site non-auth tab (SSO redirect scenario)", () => {
    // Agent asked for app.example.com → SSO bounced to accounts.google.com
    const out = suggest(
      TABS,
      "https://app.example.com/settings",
      "https://accounts.google.com/o/oauth2/v2/auth",
      "wall-1",
    );
    expect(out.length).toBe(1);
    expect(out[0].id).toBe("app-1");
    expect(out[0].url).toContain("app.example.com");
  });

  it("W3b: never suggests the active wall tab itself", () => {
    const out = suggest(TABS, "https://app.example.com/settings", "https://app.example.com/login", "login-2");
    expect(out.find((t) => t.id === "login-2")).toBeUndefined();
  });

  it("W3c: ignores cross-site tabs", () => {
    const out = suggest(TABS, "https://app.example.com/settings", "https://app.example.com/login", "login-2");
    expect(out.find((t) => t.id === "other-1")).toBeUndefined(); // github.com ≠ app.example.com
  });

  it("W3d: same-site AUTH tabs are not suggested", () => {
    // app-1 is fine, but login-2 (same site, auth page) must be excluded
    const out = suggest(TABS, "https://app.example.com/settings", "https://app.example.com/login", "wall-1");
    expect(out.find((t) => t.id === "login-2")).toBeUndefined();
    expect(out.find((t) => t.id === "app-1")).toBeTruthy();
  });

  it("W3e: caps suggestions at 5 and truncates fields", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      id: `t-${i}`,
      title: "x".repeat(200),
      url: `https://app.example.com/page-${i}?${"q".repeat(300)}`,
    }));
    const out = suggest(many, "https://app.example.com/a", "https://app.example.com/login", "none");
    expect(out.length).toBeLessThanOrEqual(5);
    expect(out[0].title.length).toBeLessThanOrEqual(80);
    expect(out[0].url.length).toBeLessThanOrEqual(200);
  });

  it("W3f: no parseable hosts → empty list", () => {
    expect(suggest(TABS, "not-a-url", "also-bad", "x")).toEqual([]);
    expect(suggest(null, "https://app.example.com/", "https://app.example.com/login", "x")).toEqual([]);
  });
});

describe("[W3] isAuthUrl — URL-only auth check", () => {
  it("W3g: classifies auth hosts, auth paths and clean app URLs", () => {
    expect(isAuthUrl("https://accounts.google.com/signin/v2")).toBe(true); // auth host
    expect(isAuthUrl("https://login.microsoftonline.com/tenant/oauth2")).toBe(true); // auth host
    expect(isAuthUrl("https://app.example.com/login")).toBe(true); // auth path
    expect(isAuthUrl("https://app.example.com/sign-in?next=/")).toBe(true); // auth path (hyphen)
    expect(isAuthUrl("https://app.example.com/user/login")).toBe(true); // auth path
    expect(isAuthUrl("https://app.example.com/home")).toBe(false); // clean app URL
    // NOTE: '/loginless' WOULD match /\/login/i as a substring — this is the
    // ORIGINAL auth-guard conservative design (better a false auth-positive
    // than a missed login wall). isAuthUrl must stay CONSISTENT with
    // detectLoginWall, so we assert the same conservative behavior here.
    expect(isAuthUrl("https://app.example.com/loginless")).toBe(true); // conservative substring match (by design)
    expect(isAuthUrl("https://app.example.com/blog")).toBe(false); // clean non-auth path
    expect(isAuthUrl("")).toBe(false); // empty
    expect(isAuthUrl(null)).toBe(false); // null-safe
  });
});
