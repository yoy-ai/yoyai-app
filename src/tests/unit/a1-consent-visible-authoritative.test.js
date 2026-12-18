// a1-consent-visible-authoritative.test.js — the consent the app persists must come from the control the user can see.
//
// WHY (2026-11-23 23:48, row A1-class-repeat:acc-false-consent): the false-consent class kept coming back because
// doBetaSignUp() read the HIDDEN #acc-beta-* carriers, not the visible #acc-su-* controls. A carrier has no user
// agency: a stale build (wt-age-gate shipped an <input> whose tag was mangled so #acc-su-age never parsed), a
// Chromium form-state restore after reload, or a hardcoded attribute can leave a carrier ticked while nothing on
// screen is ticked — and the app then persists age_confirmed / gdpr_consent / terms_accepted that nobody gave.
// Reading the visible control first makes the carrier unable to fabricate consent, without breaking markup that
// has not shipped the visible control yet (carrier is the fallback only when the visible node is absent).
//
// RED on parent (10321ed8b): doBetaSignUp() reads document.getElementById("acc-beta-age")?.checked directly and
// there is no _consent() indirection, so a ticked carrier wins over an unticked visible control.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-12 re-anchor, Brian] a1-consent-visible-authoritative.test.js — guard refresh for src/renderer/js/account-billing.js
// (534 -> 458 lines, 20721 -> 18362 bytes): the dead paid-plan entry points openPricingPage() /
// openBillingPortal() / cancelSubscription() / inviteFamilyMember() and their window exports were deleted with the
// pricing page (Boss ruling 16:34: no paid plan for now; Pro is redone from scratch later). Pure deletion of code
// this test does not exercise; every assertion below is unchanged.
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/account-billing.js"), "utf8");
const BLOCK = SRC.slice(
  SRC.indexOf("async function doBetaSignUp()"),
  SRC.indexOf("async function doBetaSignUp()") + 6000,
);

/** Pull the real _consent helper out of the shipped file and execute it against a stub DOM. */
function loadConsentHelper(doc) {
  const start = SRC.indexOf("const _consent = (");
  expect(start).toBeGreaterThan(-1);
  const end = SRC.indexOf("};", start) + 2;
  const body = SRC.slice(start, end).replace(/^const _consent =/, "return");
  // eslint-disable-next-line no-new-func
  return new Function("document", body)(doc);
}

function stubDoc(map) {
  return {
    getElementById: (id) => (id in map ? map[id] : null),
  };
}

describe("consent reads the visible control, never a carrier alone", () => {
  it("each consent value is read through _consent(visible, carrier)", () => {
    expect(BLOCK).toContain('_consent("acc-su-age", "acc-beta-age")');
    expect(BLOCK).toContain('_consent("acc-su-terms", "acc-beta-terms")');
    expect(BLOCK).toContain('_consent("acc-su-gdpr", "acc-beta-gdpr")');
    expect(BLOCK).toContain('_consent("acc-su-email-consent", "acc-beta-emailconsent")');
  });

  it("no consent value is read straight off a hidden carrier any more", () => {
    expect(BLOCK).not.toMatch(/getElementById\("acc-beta-age"\)\?\.checked/);
    expect(BLOCK).not.toMatch(/getElementById\("acc-beta-gdpr"\)\?\.checked/);
    expect(BLOCK).not.toMatch(/getElementById\("acc-beta-terms"\)\?\.checked/);
  });

  it("EXECUTED: a ticked carrier cannot beat an unticked visible control", () => {
    const consent = (doc, v, c) => loadConsentHelper(doc)(v, c);
    // the defect: carrier true, visible false -> must read FALSE
    expect(
      consent(
        stubDoc({ "acc-su-age": { checked: false }, "acc-beta-age": { checked: true } }),
        "acc-su-age",
        "acc-beta-age",
      ),
    ).toBe(false);
    expect(
      consent(
        stubDoc({ "acc-su-gdpr": { checked: false }, "acc-beta-gdpr": { checked: true } }),
        "acc-su-gdpr",
        "acc-beta-gdpr",
      ),
    ).toBe(false);
  });

  it("EXECUTED: a real tick on the visible control is honoured", () => {
    const consent = (doc, v, c) => loadConsentHelper(doc)(v, c);
    expect(
      consent(
        stubDoc({ "acc-su-terms": { checked: true }, "acc-beta-terms": { checked: false } }),
        "acc-su-terms",
        "acc-beta-terms",
      ),
    ).toBe(true);
  });

  it("EXECUTED: markup without the visible control still falls back, never to true by default", () => {
    const consent = (doc, v, c) => loadConsentHelper(doc)(v, c);
    expect(consent(stubDoc({ "acc-beta-gdpr": { checked: true } }), "acc-su-gdpr", "acc-beta-gdpr")).toBe(true);
    expect(consent(stubDoc({}), "acc-su-gdpr", "acc-beta-gdpr")).toBe(false);
  });
});
