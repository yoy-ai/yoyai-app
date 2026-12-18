// @vitest-environment jsdom
// [R84b] Account settings panes leak hardcoded English — same class as #4534
// (the ef-api-strip fix). A 繁體中文/日本語 user who opens Account → Timezone or
// the billing/edit pane sees English buttons and English hints sitting inside a
// fully translated UI. Every one of those strings must resolve through
// window.t(key, englishFallback) — which degrades to the English sentence when a
// key is missing, so routing through it can never regress the English UI.
//
// Harness intent: prove the ROUTING, not the wording. window.t is replaced by a
// sentinel stub, so a hardcoded English literal can never pass. Real modules are
// evaluated (no reimplementation), only the app-services namespace is stubbed.
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const S = (k) => "⟦" + k + "⟧"; // sentinel: fails on any hardcoded English
const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/;

const open = [];

function makeDom(body) {
  const dom = new JSDOM(`<!doctype html><html lang="en"><body>${body}</body></html>`, {
    runScripts: "outside-only",
    url: "https://yoy.test/",
  });
  open.push(dom.window);
  return dom.window;
}

const TZ_BODY = `
  <div class="app"></div>
  <select id="acc-timezone-select"></select>
  <div id="acc-timezone-clock"></div>
  <div id="acc-timezone-hint" data-i18n="acc_detected_sys"></div>
  <div id="activation-gate-screen" style="display:none">
    <div id="ag-icon"></div><div id="ag-title"></div><div id="ag-message"></div>
    <div id="ag-actions"></div>
  </div>`;

// ── account-tz-activation.js: boot with the sentinel stub ────────────────
function bootTzSentinel() {
  const w = makeDom(TZ_BODY);
  w.YOY = { openExternal: () => {} };
  w.eval(readFileSync("src/renderer/js/account-tz-activation.js", "utf8"));
  w.t = (k) => S(k); // sentinel — ANY hardcoded literal fails the assert
  return w;
}

// ── account-tz-activation.js: boot with the REAL i18n engine + REAL pack ──
function bootTzRealPack(lang) {
  const w = makeDom(`<select id="ui-language"></select>${TZ_BODY}`);
  w.YOY = { openExternal: () => {} };
  w.eval(readFileSync(`src/renderer/i18n/packs/${lang}.js`, "utf8"));
  w.eval(readFileSync("src/renderer/js/i18n-apply.js", "utf8"));
  w.setUiLanguage(lang, { toast: false });
  w.eval(readFileSync("src/renderer/js/account-tz-activation.js", "utf8"));
  return w;
}

// ── account-billing.js: boot with the sentinel stub ─────────────────────
function bootBillingSentinel() {
  const w = makeDom(`
    <div class="app"></div>
    <div id="acc-edit-panel" style="display:none"></div>
    <button id="acc-edit-btn">Edit Profile</button>`);
  w.YOY = {};
  // [2026-12-12 re-anchor, Brian] r84b-account-pane-i18n.test.js — guard refresh for src/renderer/js/account-billing.js
  // (534 -> 458 lines, 20721 -> 18362 bytes): the dead paid-plan entry points openPricingPage() /
  // openBillingPortal() / cancelSubscription() / inviteFamilyMember() and their window exports were deleted with the
  // pricing page (Boss ruling 16:34: no paid plan for now; Pro is redone from scratch later). Pure deletion of code
  // this test does not exercise; every assertion below is unchanged.
  w.eval(readFileSync("src/renderer/js/account-billing.js", "utf8")); // [2026-12-12 re-anchor] first of two eval sites; the other is a re-boot for one case
  w.t = (k) => S(k);
  return w;
}

afterEach(() => {
  while (open.length) open.pop().close();
});

describe("R84b account-tz-activation.js routes user-facing copy through window.t", () => {
  it("timezone hint: 'Detected from your system.' is key-routed (not a literal)", () => {
    const w = bootTzSentinel();
    w.accPopulateTimezones();
    const hint = w.document.getElementById("acc-timezone-hint").textContent;
    expect(hint, `hint rendered as a hardcoded literal: "${hint}"`).toBe(S("acc_detected_sys"));
  });

  it("activation gate buttons: Try Again / Contact Support / Sign Out are key-routed", () => {
    const w = bootTzSentinel();
    w.showActivationScreen({
      title: "Activation required",
      icon: "⏳",
      message: "...",
      showRetry: true,
      showContact: true,
      showLogout: true,
    });
    const labels = [...w.document.querySelectorAll("#ag-actions button")].map((b) => b.textContent);
    expect(labels, `buttons rendered as literals: ${JSON.stringify(labels)}`).toEqual([
      S("acc_try_again"),
      S("acc_contact_support"),
      S("acc_sign_out"),
    ]);
  });

  it("real zh-TW pack: the hint is CJK on screen, never the English sentence", () => {
    const w = bootTzRealPack("zh-TW");
    w.accPopulateTimezones();
    const hint = w.document.getElementById("acc-timezone-hint").textContent;
    expect(hint).toMatch(CJK);
    expect(hint).not.toContain("Detected from your system");
  });
});

describe("R84b account-billing.js routes user-facing copy through window.t", () => {
  it("edit-profile toggle: Cancel / Edit are key-routed", () => {
    const w = bootBillingSentinel();
    const btn = w.document.getElementById("acc-edit-btn");

    w.toggleEditProfile(); // panel hidden -> opens, button becomes Cancel
    expect(btn.textContent, `open-state label was a literal: "${btn.textContent}"`).toBe(S("acc_cancel"));

    w.toggleEditProfile(); // panel open -> closes, button becomes Edit
    expect(btn.textContent, `closed-state label was a literal: "${btn.textContent}"`).toBe(S("any_edit"));
  });

  it("fallback contract: an absent window.t still renders the English sentence", () => {
    const w = makeDom(`
      <div class="app"></div>
      <div id="acc-edit-panel" style="display:none"></div>
      <button id="acc-edit-btn">Edit Profile</button>`);
    w.YOY = {};
    w.eval(readFileSync("src/renderer/js/account-billing.js", "utf8"));
    const btn = w.document.getElementById("acc-edit-btn");
    w.toggleEditProfile();
    expect(btn.textContent).toBe("Cancel");
  });
});
