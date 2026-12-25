// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * ONBOARDING MODAL OWNS FOCUS — debt queue row CLAIMED-David-0432 (P0, launch)
 * ==========================================================================
 * Measured on a VIRGIN UAT root (inst0, port 9300, product 1.6.0), ~6.5s after boot:
 * document.activeElement === TEXTAREA#message-input (BEHIND the visible overlay),
 * so a first-run typist's "hi" + Enter produced a chat turn and an error bubble —
 * the exact J01 violation ("first interaction must not produce error text").
 *
 * Acceptance under test (from the queue row, no more no less):
 *   1. on a virgin boot the overlay OWNS focus (activeElement inside #onboarding-modal)
 *   2. Tab NEVER leaves the modal (14 presses — the walk that used to cross both
 *      competing onboarding layers and land in the topic sidebar)
 *   3. a typed Enter while the overlay is open creates ZERO chat messages
 *   4. regression guard: late boot code that re-focuses the chat textarea while
 *      the overlay is up (the measured 6.5s state) is pulled back inside.
 *
 * WHAT IS REAL: index.html parsed byte-for-byte by jsdom; onboarding-wizard.js is
 * the real module executed in the page. WHAT IS STUBBED: only the send wiring —
 * one listener mirroring index-inline-1.js L355-359 (keydown Enter on the
 * textarea → sendMessage), counted, so "zero messages" is a counted fact and the
 * harness is proven sensitive (an Enter on the textarea DOES count).
 *
 * Run: npx vitest run src/tests/unit/onboarding-modal-owns-focus.test.js
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM } from "jsdom";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
// hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
// wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
// added or removed. This test's assertions against index.html were re-run green in the same
// change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// src/renderer/js/onboarding-wizard.js touched in this change: obwRetireLegacyFirstRun() and its 2 call sites removed (nothing left to retire).
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
// [2026-12-11 re-anchor, Eric — A1 first-run:lang-modal-reopens-ROOTCAUSE]
// onboarding-wizard.js change in this PR: Step 1 language selection is re-derived from the running
// app language (obwSyncLangSelection) in obwOpenWizard + obwBoot, with a yoy-language-changed
// follow; obwApplyLangAndNext only records a pick for a selected chip and its dead applyI18n()
// fallback now paints through window.__i18nApply. This test reads the wizard source but asserts
// none of those regions; it was re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
// [2026-12-11 re-anchor, Eric — A6 reliability/restart-during-onboarding]
// onboarding-wizard.js changed in this PR: the wizard now persists its step + picked provider
// (localStorage "YOY-onboarding-progress.v1") on steps 2..4, restores them in obwOpenWizard, and
// clears them on obwDismiss / obwFinish. This test executes the REAL wizard (w.eval below), so it is
// a genuine pin: all of its assertions were re-run green in the same change, no assertion flips —
// the focus ownership, Tab trap and Escape policy it pins are untouched by this change.
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");

function boot() {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "https://localhost/", pretendToBeVisual: true });
  const w = dom.window;
  w.eval(WIZ); // real module: obwBoot + window exports, no stubs
  return w;
}

/** Mirror of index-inline-1.js L355-359 — the production Enter-to-send wiring. */
function wireSendCounter(w) {
  let sends = 0;
  w.sendMessage = () => sends++;
  w.document.getElementById("message-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      w.sendMessage();
    }
  });
  return () => sends;
}

const key = (w, k) => new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("onboarding modal owns focus (queue 0432)", () => {
  it("1) overlay takes focus on open — not the chat input behind it", () => {
    const w = boot();
    const modal = w.document.getElementById("onboarding-modal");
    const ta = w.document.getElementById("message-input");
    ta.focus(); // the measured boot state: chat input focused at ~6.5s
    expect(w.document.activeElement).toBe(ta);
    w.obwOpenWizard();
    expect(modal.classList.contains("obw-show")).toBe(true);
    expect(modal.contains(w.document.activeElement)).toBe(true);
  });

  it("2) Tab walks 14 presses and never leaves the modal", () => {
    const w = boot();
    const modal = w.document.getElementById("onboarding-modal");
    w.obwOpenWizard();
    for (let i = 0; i < 14; i++) {
      w.document.activeElement.dispatchEvent(key(w, "Tab"));
    }
    expect(w.document.activeElement).not.toBe(w.document.getElementById("message-input"));
    expect(modal.contains(w.document.activeElement)).toBe(true);
  });

  it("3) typed Enter while open creates ZERO chat messages (wiring proven live)", () => {
    const w = boot();
    const ta = w.document.getElementById("message-input");
    const sends = wireSendCounter(w);
    w.obwOpenWizard();
    w.document.activeElement.dispatchEvent(key(w, "Enter")); // focus is owned by the modal
    expect(sends()).toBe(0);
    ta.dispatchEvent(key(w, "Enter")); // harness sensitivity: textarea Enter DOES send
    expect(sends()).toBe(1);
  });

  it("4) late boot focus steal back to the chat input is corrected while overlay is up", () => {
    const w = boot();
    const modal = w.document.getElementById("onboarding-modal");
    w.obwOpenWizard();
    w.document.getElementById("message-input").focus(); // the measured 6.5s steal
    expect(modal.contains(w.document.activeElement)).toBe(true);
  });

  it("5) Escape dismisses and hands focus back to the chat input", () => {
    const w = boot();
    const modal = w.document.getElementById("onboarding-modal");
    w.obwOpenWizard();
    w.document.activeElement.dispatchEvent(key(w, "Escape"));
    expect(modal.classList.contains("obw-show")).toBe(false);
    expect(w.localStorage.getItem("YOY-onboarding-dismissed")).toBe("1");
    expect(w.document.activeElement).toBe(w.document.getElementById("message-input"));
  });
});

// [2026-12-13 re-anchor — guard-drift] src/renderer/js/onboarding-wizard.js was touched by
// this change: obwDismiss() now wraps its localStorage.setItem in try/catch so a storage
// refusal (Safari private mode, full quota) can no longer abort the dismiss — the modal
// close, focus hand-back and resume CTA run regardless.
// This guard reads the wizard only to RUN it in a vm and asserts behaviour; it pins no
// bytes, hash, geometry or source length. Its own .length/toBe terms are DOM/array sizes
// (CHIPS, packs, querySelectorAll results), not source measurements — verified 2026-12-13.
// Re-anchored at commit 7d8a8135e / source pin unchanged.
// guard-drift: behaviour-contract onboarding-wizard.js

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20b] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] pinned source touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
