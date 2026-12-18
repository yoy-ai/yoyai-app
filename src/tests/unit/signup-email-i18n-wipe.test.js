// [A6 SIGNUP-EMAIL-MISMATCH] Regression guard — the i18n sweep must never be
// able to overwrite the real signup email on the verify screen.
//
// The shipped defect (observed live by Eric, inst0:9300 PID 31492, lang=en):
//   accShowVerify(email)  → #acc-verify-email-text.textContent = "boss@x.com"   ✅
//   applyI18n("en")       → same span textContent = "your email"                ❌
//   setUiLanguage("zh")   → same span textContent = "your email"                ❌
//
// Mechanism, from source (not from the report):
//   • src/renderer/index.html:2771 shipped
//       <span id="acc-verify-email-text" data-i18n="acc_your_email">your email</span>
//     — one node carrying BOTH the dynamic-text id and a static-translation hook.
//   • src/renderer/js/i18n-apply.js:183
//       document.querySelectorAll("[data-i18n]") → nodes[i].textContent = copy
//     — unconditional, no "skip if this node already holds dynamic state" guard.
//   • boot() and a post-load setTimeout re-apply i18n unconditionally, so the
//     wipe lands within ~1s of the verify screen appearing. The user can never
//     read which address the verification mail went to.
//
// The fix: the dynamic node must not be a [data-i18n] hook at all. A static
// translation hook and a live data node cannot share one textContent slot.
//
// Set YOY_INDEX_OVERRIDE=<path> to point the guard at another copy of
// index.html (used to prove this test is RED on the pre-fix file).
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const INDEX_PATH = process.env.YOY_INDEX_OVERRIDE || join(ROOT, "src", "renderer", "index.html");

function loadDom() {
  const html = readFileSync(INDEX_PATH, "utf8");
  return new JSDOM(html, { runScripts: "outside-only" });
}

// The verify screen's live email slot.
const EMAIL_ID = "acc-verify-email-text";

const LABEL = "boss.probe@liteco.com.au";

// Build a pack from the hooks the document actually carries, so the sweep has
// real copy to write for every one of them (a pack that matches nothing would
// make the test pass for the wrong reason). Every value is deliberately
// different from any shipped copy, so an accidental overwrite is unmistakable.
function packFor(doc) {
  const pack = { acc_your_email: "your email" };
  const hooks = doc.querySelectorAll("[data-i18n]");
  for (let i = 0; i < hooks.length; i++) {
    const key = hooks[i].getAttribute("data-i18n");
    if (key && !pack[key]) pack[key] = "TRANSLATED::" + key;
  }
  return pack;
}

// Exactly what i18n-apply.js:181-190 does — same selector, same write.
function sweepTextContent(doc, pack) {
  const nodes = doc.querySelectorAll("[data-i18n]");
  let applied = 0;
  for (let i = 0; i < nodes.length; i++) {
    const key = nodes[i].getAttribute("data-i18n");
    if (Object.prototype.hasOwnProperty.call(pack, key)) {
      nodes[i].textContent = pack[key];
      applied += 1;
    }
  }
  return applied;
}

describe("A6 signup email is not wiped by the i18n sweep", () => {
  it("G1 — the live email node carries no data-i18n hook", () => {
    const dom = loadDom();
    const span = dom.window.document.getElementById(EMAIL_ID);

    expect(span, `#${EMAIL_ID} must exist in the verify screen`).toBeTruthy();
    const hook = span.getAttribute("data-i18n");
    expect(
      hook,
      `#${EMAIL_ID} must not be a [data-i18n] node — applyI18n() overwrites ` +
        `textContent on every hook, so a hook here destroys the real email address`,
    ).toBe(null);
  });

  it("G2 — the real email survives a full data-i18n sweep", () => {
    const dom = loadDom();
    const doc = dom.window.document;
    const span = doc.getElementById(EMAIL_ID);
    expect(span).toBeTruthy();

    // What accShowVerify() does (account.js:331).
    span.textContent = LABEL;

    // What boot() + the post-load re-apply do, twice, in two languages.
    const PACK = packFor(doc);
    const applied = sweepTextContent(doc, PACK);
    expect(applied, "the sweep must actually have hit nodes (else this test is vacuous)").toBeGreaterThan(0);
    sweepTextContent(doc, PACK);

    expect(
      span.textContent,
      `after the i18n sweep the verify screen must still name ${LABEL}; ` +
        `seeing "your email" here is the shipped bug — the user cannot tell ` +
        `which address the verification mail went to`,
    ).toBe(LABEL);
  });

  it("G3 — source pin: accShowVerify still writes the address into that node", () => {
    const acct = readFileSync(join(ROOT, "src", "renderer", "js", "account.js"), "utf8");
    expect(acct).toMatch(new RegExp(`getElementById\\(\\s*"${EMAIL_ID}"\\s*\\)`));
    expect(acct).toMatch(/txt\.textContent\s*=\s*email/);
  });
});
