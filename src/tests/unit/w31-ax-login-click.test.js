/**
 * W31 regression tests — AX login-button click (3rd layer of the login chain)
 * Source-contract + behavioural guards. Boss pain: user is REMOTE (telegram),
 * real-profile browser HAS the authorization but a button blocks (OAuth
 * interstitial) and CDP cannot click it → agent used to dead-lock.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const src =
  readFileSync(resolve(__dirname, "../../tools/cdp-browser.js"), "utf8") +
  readFileSync(resolve(__dirname, "../../tools/cdp-nav.js"), "utf8") +
  readFileSync(resolve(__dirname, "../../tools/cdp-registry.js"), "utf8") +
  readFileSync(resolve(__dirname, "../../tools/cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W31 AX login click — source contract", () => {
  it("W31a: clickLoginButtonViaAX exists with marker", () => {
    expect(src).toContain("[W31-AX-LOGIN-CLICK 2026-10-17]");
  });

  it("W31b: SAFE whitelist contains login/authorize verbs", () => {
    expect(src).toContain('"sign in", "log in", "login", "continue", "authorize"');
  });

  it("W31c: NEVER_CLICK blacklists money/destructive verbs", () => {
    expect(src).toContain('"pay", "purchase", "buy", "subscribe", "delete"');
  });

  it("W31d: whitelist is checked via safeVerb BEFORE any click", () => {
    const safeFn = src.indexOf("on safeVerb(t)");
    const pressFn = src.indexOf('perform action "AXPress"');
    expect(safeFn).toBeGreaterThan(-1);
    expect(pressFn).toBeGreaterThan(safeFn); // guard defined before first press
  });

  it("W31e: L3 is wired into the login-wall escalation chain (after real-profile retry fails)", () => {
    const l2 = src.indexOf("Even the user's real profile is not logged in here");
    const l3 = src.indexOf("clickLoginButtonViaAX(finalUrl)");
    expect(l3).toBeGreaterThan(-1);
    expect(l2).toBeGreaterThan(l3); // L3 attempt happens BEFORE giving up
  });

  it("W31f: AX success path re-navigates and reports axLoginClicked", () => {
    expect(src).toContain("after.axLoginClicked = axClick.clicked");
  });

  it("W31g: URL-change verification window is 8s", () => {
    expect(src).toContain("Date.now() + 8000");
  });

  it("W31h: exported for harness/agent use", () => {
    expect(src).toMatch(/module\.exports[\s\S]{0,400}clickLoginButtonViaAX/);
  });

  it("W31i: AX failure never blocks the wall report (best-effort try/catch)", () => {
    const wire = src.indexOf("clickLoginButtonViaAX(finalUrl)");
    expect(wire).toBeGreaterThan(-1);
    // The contract is the swallow-site, not a comment: the AX attempt must sit
    // inside a catch that degrades through _swallowed, so a failure falls
    // through to the wall report instead of throwing at the caller.
    const guard = src.indexOf('_navTrail("axLoginClick"', wire);
    expect(guard).toBeGreaterThan(wire);
  });
});
