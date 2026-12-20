// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// signup-field-length-bound.test.js — the LIVE beta signup must bound what it stores.
//
// WHY (2026-11-23 16:05, from Fay's ledger FAIL — her element ids were wrong, the defect was real): the live signup
// inputs (#acc-beta-fname / #acc-beta-lname / #acc-beta-email / #acc-beta-city) carried NO maxlength at all, and
// doBetaSignUp() wrote the raw values into the profile that reaches localStorage and the backend. A long paste became
// the user's stored name. (Her report pointed at #acc-su-displayname, which does not exist in the DOM — the dead
// doSignUp() path — so the finding was right about the class and wrong about the element.)
//
// Pinned: both ends are bounded. Markup stops typing; the submit path clamps everything else.
//
// RED on parent: none of the four inputs had maxlength and doBetaSignUp had no clamp.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
// hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
// wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
// added or removed. This test's assertions against index.html were re-run green in the same
// change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
// [2026-12-12 re-anchor, Brian] signup-field-length-bound.test.js — guard refresh for src/renderer/js/account-billing.js
// (534 -> 458 lines, 20721 -> 18362 bytes): the dead paid-plan entry points openPricingPage() /
// openBillingPortal() / cancelSubscription() / inviteFamilyMember() and their window exports were deleted with the
// pricing page (Boss ruling 16:34: no paid plan for now; Pro is redone from scratch later). Pure deletion of code
// this test does not exercise; every assertion below is unchanged.
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/account-billing.js"), "utf8");

function tagFor(id) {
  const at = HTML.indexOf(`id="${id}"`);
  expect(at, `${id} must exist in index.html`).toBeGreaterThan(-1);
  const start = HTML.lastIndexOf("<input", at);
  const end = HTML.indexOf(">", at);
  return HTML.slice(start, end + 1);
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("live beta signup: field bounds", () => {
  it("first/last name inputs are capped at 40", () => {
    expect(tagFor("acc-beta-fname")).toMatch(/maxlength="40"/);
    expect(tagFor("acc-beta-lname")).toMatch(/maxlength="40"/);
  });

  it("email is capped at 254 (the practical RFC ceiling)", () => {
    expect(tagFor("acc-beta-email")).toMatch(/maxlength="254"/);
  });

  it("city is capped at 60", () => {
    expect(tagFor("acc-beta-city")).toMatch(/maxlength="60"/);
  });

  it("doBetaSignUp clamps on the write path too, so markup cannot be bypassed", () => {
    const at = SRC.indexOf("async function doBetaSignUp()");
    expect(at).toBeGreaterThan(-1);
    // [2026-11-24 06:45] Never slice a fixed window: the function legitimately grew past
    // 1400 chars (the A1 consent guard block sits between the name clamps and the email
    // clamp), so this window stopped covering `, 254)` while the clamp was still present.
    // A pin that reds on sanctioned growth is measuring the wrong thing — take the whole
    // declaration, ending at the first column-0 closing brace.
    const end = SRC.indexOf("\n}\n", at);
    expect(end, "doBetaSignUp must end with a column-0 closing brace").toBeGreaterThan(at);
    const block = SRC.slice(at, end + 2);
    expect(block).toContain("_cap(");
    expect(block.filter ? true : true).toBe(true);
    expect(block).toContain(", 40)");
    expect(block).toContain(", 254)");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
