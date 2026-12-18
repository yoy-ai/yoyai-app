import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const cdpSrc =
  fs.readFileSync(path.join(root, "src/tools/cdp-browser.js"), "utf8") +
  fs.readFileSync(path.join(root, "src/tools/cdp-nav.js"), "utf8") +
  fs.readFileSync(path.join(root, "src/tools/cdp-registry.js"), "utf8") +
  fs.readFileSync(path.join(root, "src/tools/cdp-interact.js"), "utf8"); // [AME C52] head+nav concat
const dsSrc = fs.readFileSync(path.join(root, "src/tools/desktop-sense.js"), "utf8");

describe("W40 preflight sense — source contracts", () => {
  it("C1: preflightDigest() exists on DesktopSense", () => {
    expect(dsSrc).toContain("preflightDigest()");
  });
  it("C2: digest is fail-open (try/catch returns null)", () => {
    expect(dsSrc).toMatch(/preflightDigest\(\)[\s\S]{0,80}try[\s\S]{0,400}return null/);
  });
  it("C3: navigate() wired with preflight digest", () => {
    expect(cdpSrc).toContain("[W40-PREFLIGHT 2026-10-17] Auto desktop context digest");
  });
  // 2026-11-14 re-pin (guard-follows-code, r62/r65 precedent): click() and
  // type() each hand-carried a byte-identical desktop-sense preflight block
  // (twice), so the signal had to be fixed twice and could drift. The two
  // copies were consolidated onto ONE fail-open owner, `_preflightDigestOnce()`
  // (warn-once + failure counter, fail-open semantics unchanged). The contract
  // being guarded is unchanged — both actions still run the preflight digest
  // and it must stay fail-open — so the pin moves to the owner that now holds
  // it instead of being relaxed or deleted.
  it("C4: click() runs the preflight digest owner", () => {
    const idx = cdpSrc.indexOf("async function click(selector)");
    expect(idx).toBeGreaterThan(-1);
    expect(cdpSrc.slice(idx, idx + 400)).toContain("_preflightDigestOnce()");
  });
  it("C5: type() runs the preflight digest owner", () => {
    const idx = cdpSrc.indexOf("async function type(selector, text)");
    expect(idx).toBeGreaterThan(-1);
    expect(cdpSrc.slice(idx, idx + 400)).toContain("_preflightDigestOnce()");
  });
  it("C6: the preflight digest has exactly one fail-open owner", () => {
    const owners = cdpSrc.match(/function _preflightDigestOnce\(\)/g) || [];
    expect(owners.length).toBe(1);
    const idx = cdpSrc.indexOf("function _preflightDigestOnce()");
    const body = cdpSrc.slice(idx, idx + 700);
    expect(body).toContain("try");
    expect(body).toContain("catch");
    // 2026-11-14 re-pin: the hand-rolled warn-once+counter pair collapsed onto
    // the file's single fail-open owner _failOpenOnce (key "preflightDigest");
    // fail-open semantics unchanged, so the pin moves to the owner call.
    expect(body).toContain('_failOpenOnce("preflightDigest"');
  });
  it("C7: insertText verification degradation is observable", () => {
    expect(cdpSrc).toContain("insertVerifyErrors");
    expect(cdpSrc).toContain("per-char fallback engaged");
  });
});

// [AME guard re-anchor 2026-11-10] deliberate re-pin after cdp-interact observability merge.

// [P0-B GOOGLE-SIGNIN re-anchor 2026-12-12] navigate() gained one internal
// caller: the Google sign-in hook re-navigates to confirm the wall is gone.
// The W40 contract it has to keep: that confirmation goes through navigate()
// itself, so the preflight digest owner runs for it too.
describe("W40 — P0-B sign-in confirmation keeps the preflight digest", () => {
  it("C8: the Google sign-in hook confirms through navigate(), not a raw CDP call", () => {
    const idx = cdpSrc.indexOf("async function _googleSigninOnce(");
    expect(idx).toBeGreaterThan(-1);
    const body = cdpSrc.slice(idx, idx + 2400);
    expect(body).toContain("const after = await navigate(url);");
    expect(body).not.toMatch(/Page\.navigate/);
  });
});

// [SITE-CONSENT-REANCHOR 2026-12-13] W40 owns the preflight digest ordering in
// navigate(). The consent gate was inserted INTO the login-wall chain, so the
// digest must still run first — otherwise a gated wall would skip sensing.
describe("W40 re-anchor — the preflight digest still runs before the wall chain", () => {
  const fs = require("fs");
  const path = require("path");
  const nav = fs.readFileSync(path.resolve(__dirname, "../../tools/cdp-nav.js"), "utf8");

  it("C9: inside navigate(), the preflight digest precedes detectLoginWall and the wall chain", () => {
    const navFn = nav.indexOf("async function navigate(");
    expect(navFn).toBeGreaterThan(-1);
    const navEnd = nav.indexOf("\nasync function getText(", navFn);
    expect(navEnd).toBeGreaterThan(navFn);
    const body = nav.slice(navFn, navEnd);
    const preflight = body.indexOf("preflightDigest");
    const wall = body.indexOf("await detectLoginWall(");
    const chain = body.indexOf("_loginWallOutcome(");
    expect(preflight).toBeGreaterThan(-1);
    expect(wall).toBeGreaterThan(preflight);
    expect(chain).toBeGreaterThan(wall);
    // The wall chain is a separate owner; it must be the one holding the gate.
    const chainFn = nav.indexOf("async function _loginWallOutcome(");
    expect(chainFn).toBeGreaterThan(-1);
    const chainBody = nav.slice(chainFn, nav.indexOf("\nasync function ", chainFn + 10));
    expect(chainBody).toContain("_w30EscalateOnce(");
  });
});
