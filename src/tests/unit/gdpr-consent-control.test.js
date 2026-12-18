// gdpr-consent-control.test.js — consent must be a real, separate, affirmative act.
//
// WHY (2026-11-23, Boss-approved): #4500 stopped the fabrication — the app no longer writes gdpr_consent=true for a
// control nobody could see. But it left the product collecting NO consent at all. This pins the other half: a visible,
// UNTICKED-by-default control that is separate from the Terms, mirrored into the hidden carrier the submit path reads,
// plus the guard that makes an unchecked box actually block signup.
//
// RED on parent: no #acc-su-gdpr control existed, the carrier had no writer, and the !gdprConsent guard was dead code.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/account-billing.js"), "utf8");

describe("GDPR consent", () => {
  it("there is a visible consent control, separate from the Terms", () => {
    const at = HTML.indexOf('id="acc-su-gdpr"');
    expect(at).toBeGreaterThan(-1);
    const rawTag = HTML.slice(HTML.lastIndexOf("<input", at), HTML.indexOf(">", at) + 1);
    const tag = rawTag.replace(/onchange="[^"]*"/gi, ""); // the handler mentions .checked; the ATTRIBUTE is what matters
    expect(tag).not.toMatch(/display:\s*none/i); // visible to the user
    expect(tag).not.toMatch(/\bchecked\b/); // never pre-ticked
    // it must not be inside the same label as the Terms checkbox (separate affirmative act)
    const termsAt = HTML.indexOf('id="acc-su-terms"');
    expect(Math.abs(at - termsAt)).toBeGreaterThan(400);
  });

  it("the visible control mirrors into the hidden carrier the submit path reads", () => {
    const at = HTML.indexOf('id="acc-su-gdpr"');
    const tag = HTML.slice(HTML.lastIndexOf("<input", at), HTML.indexOf(">", at) + 1);
    expect(tag).toContain("acc-beta-gdpr");
    expect(tag).toMatch(/onchange/);
  });

  it("the carrier itself is never hard-coded checked", () => {
    const at = HTML.indexOf('id="acc-beta-gdpr"');
    expect(at).toBeGreaterThan(-1);
    const tag = HTML.slice(HTML.lastIndexOf("<input", at), HTML.indexOf(">", at) + 1);
    expect(tag).toMatch(/display:\s*none/i); // carrier stays hidden
    expect(tag).not.toMatch(/\bchecked\b/); // and must never claim consent on its own
  });

  it("an unchecked box blocks signup with its own message", () => {
    const at = SRC.indexOf("async function doBetaSignUp()");
    const block = SRC.slice(at, at + 6000);
    expect(block).toMatch(/if\s*\(\s*!gdprConsent\s*\)/);
    expect(block).toMatch(/consent to data processing/i);
  });

  it("the submission still sends the user's real value", () => {
    const at = SRC.indexOf("async function doBetaSignUp()");
    const block = SRC.slice(at, at + 6000);
    expect(block).toContain("gdprConsent");
    expect(block).not.toMatch(/gdprConsent:\s*true\b/);
  });
});
