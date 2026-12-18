import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// [W24] passive auto-heal contract — click()/type() safe-modal auto-dismiss
// Locks: (1) both passive paths carry the W24 auto-heal branch (2) strict safe
// list mirrors W18 SAFE_DISMISS (3) unsafe guard present in BOTH paths (4) the
// passive report path (agent decides) still exists for unsafe/ambiguous modals.
const src =
  readFileSync(new URL("../../tools/cdp-browser.js", import.meta.url), "utf8") +
  readFileSync(new URL("../../tools/cdp-nav.js", import.meta.url), "utf8") +
  readFileSync(new URL("../../tools/cdp-registry.js", import.meta.url), "utf8") +
  readFileSync(new URL("../../tools/cdp-interact.js", import.meta.url), "utf8"); // [AME C52] head+nav concat

describe("W24 passive modal auto-heal (click/type)", () => {
  it("W24a: both click() and type() paths carry the W24 auto-heal branch", () => {
    const markers = src.match(/\[W24 2026-10-16\]/g) || [];
    expect(markers.length).toBeGreaterThanOrEqual(2);
  });

  it("W24b: safe list present in both paths (got it / no thanks / dismiss...) — full coverage", () => {
    const safeLists = src.match(/_SAFET?\s*=\s*\[/g) || [];
    expect(safeLists.length).toBeGreaterThanOrEqual(2);
    expect(src).toContain("got it");
    expect(src).toContain("no thanks");
    expect(src).toContain("maybe later");
  });

  it("W24c: unsafe guard present — never auto-click accept/allow/buy/confirm", () => {
    expect(src).toContain("_UNSAFE");
    expect(src).toContain("_UNSAFET");
    const w24 = src.split("[W24 2026-10-16]");
    expect(w24.length).toBeGreaterThanOrEqual(3);
    expect(w24[1]).toContain("accept");
    expect(w24[1]).toContain("buy");
    expect(w24[2] || w24[1]).toContain("confirm");
  });

  it("W24d: auto-dismiss only via SAFE token exact-match (includes, not substring regex)", () => {
    expect(src).toContain("_SAFE.includes(t)");
    expect(src).toContain("_SAFET.includes(t)");
  });

  it("W24e: healed path re-checks visibility (another-modal guard) on click path", () => {
    expect(src).toContain("another modal appeared");
  });

  it("W24f: passive report path preserved for unsafe modals (agent decides)", () => {
    expect(src).toContain("modalDetected: true");
    expect(src).toContain("Handle it FIRST");
  });

  it("W24g: insertText verification degradation is observable", () => {
    expect(src).toContain("insertVerifyErrors");
    expect(src).toContain("per-char fallback engaged");
  });
});

// [AME guard re-anchor 2026-11-10] deliberate re-pin after cdp-interact observability merge.

// [P0-B GOOGLE-SIGNIN re-anchor 2026-12-12] the login chain gained one more
// automatic click: the single account row on Google's chooser. The W24
// contract it has to keep is the same one — consent is never a click target.
describe("W24 — P0-B Google sign-in never auto-clicks consent", () => {
  const gs = readFileSync(new URL("../../tools/google-signin-escalation.js", import.meta.url), "utf8");

  it("W24h: a Google consent screen stops the flow (fail reason), it is never clicked", () => {
    expect(gs).toContain("Never clicks a consent button");
    expect(gs).toContain('fail: "consent-required"');
  });

  it("W24i: the only chooser click is the one signed-in account row", () => {
    expect(gs).toContain("c.click(chooser.x, chooser.y)");
    expect(gs).toMatch(/chooser\.state === "consent"[\s\S]{0,80}return \{ fail: "consent-required" \}/);
  });

  // [P1 GOOGLE-SIGNIN re-anchor 2026-12-12] A consent verdict that needs the
  // user now sticks: the next call reports consent-required again. Replaying a
  // reason is not a click, so the W24 contract is unchanged.
  it("W24j: a replayed verdict is a reason, never a click target", () => {
    expect(gs).toMatch(/const pending = _verdicts\.get\(site\);/);
    expect(gs).toMatch(/if \(pending\) return \{ attempted: true, ok: false, reason: pending \};/);
    const replayLine = gs.split("\n").find((l) => l.includes("if (pending) return"));
    expect(replayLine).toBeDefined();
    expect(replayLine).not.toMatch(/click|press|type|insert/i);
  });
});

// [SITE-CONSENT-REANCHOR 2026-12-13] W24 forbids auto-clicking anything the user
// has not approved. The new consent gate must therefore never "auto-accept" a
// browser profile permission on the user's behalf — a consent answer is a user
// decision, not a dismissible modal.
describe("W24 re-anchor — a profile-consent prompt is never auto-clicked", () => {
  const fs = require("fs");
  const path = require("path");
  const nav = fs.readFileSync(path.resolve(__dirname, "../../tools/cdp-nav.js"), "utf8");

  it("W24k: the consent gate performs no click/type/press of its own", () => {
    const gate = nav.indexOf("const consent = siteConsent.checkConsent(url);");
    const escalate = nav.indexOf('cdpState.set("_loginEscalated", true)', gate);
    const block = nav.slice(gate, escalate);
    expect(block).toBeTruthy();
    expect(block).not.toMatch(/\bclick\(|\btype\(|pressKey|insertText/i);
  });
});
