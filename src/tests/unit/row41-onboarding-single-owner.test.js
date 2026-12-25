// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23 index.html / PR #5453] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/js/onboarding-wizard.js touched by the P2 Phase 3 single state owner (isConfigured predicate + declared step machine + legacy window._obw* flag removal, PR #5441) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/js/onboarding-wizard.js touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * ROW 41 (P0, launch) — ONE FIRST-RUN SURFACE, ONE OWNER
 * =========================================================================
 * Measured 4/4 on a virgin root (2026-11): BOTH .yoy-first-run (legacy 4-page carousel,
 * first-run-welcome.js) AND #onboarding-modal (5-step wizard, onboarding-wizard.js) were
 * visible at the same time — each gated by its OWN flag ("yoy.firstrun.welcome.v1" vs
 * "YOY-onboarding-dismissed") that never referenced the other. Dismissing one left the
 * other alive.
 *
 * [2026-12-12 re-scope, Brian — Boss directive 14:26] The legacy carousel is now DELETED,
 * not retired: it taught a 14-day trial, 5 deep tasks a day and "try Pro", none of which is
 * true while the app is free in early access. Its 4 scripts, stylesheet, index.html tags,
 * governor surface and knip entry are gone, and with them the wizard's
 * obwRetireLegacyFirstRun() — there is no second surface left to retire. The four
 * behavioural gates that pinned "the wizard retires the legacy layer" are replaced by the
 * structural facts that make the double-paint impossible. This is a deliberate re-scope of
 * the pin (the behaviour it pinned no longer exists), NOT a byte-move re-anchor. The
 * "no collateral damage" gate is unchanged.
 *
 * WHAT IS REAL: index.html parsed byte-for-byte by jsdom; onboarding-wizard.js executed
 * verbatim, no stubs. Nothing else is loaded — which is the point: the wizard must boot on
 * a document that no longer carries the legacy card's scripts.
 *
 * Run: npx vitest run src/tests/unit/row41-onboarding-single-owner.test.js
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM } from "jsdom";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-11 re-anchor, Eric — A1 first-run:lang-modal-reopens-ROOTCAUSE]
// onboarding-wizard.js change in this PR: Step 1 language selection is re-derived from the running
// app language (obwSyncLangSelection) in obwOpenWizard + obwBoot, with a yoy-language-changed
// follow; obwApplyLangAndNext only records a pick for a selected chip and its dead applyI18n()
// fallback now paints through window.__i18nApply. This test reads the wizard source but asserts
// none of those regions; it was re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");

const LEGACY_KEY = "yoy.firstrun.welcome.v1";
const WIZARD_KEY = "YOY-onboarding-dismissed";
const LEGACY_FILES = [
  "src/renderer/js/first-run-welcome.js",
  "src/renderer/js/first-run-welcome-boot.js",
  "src/renderer/js/first-run-welcome-dom.js",
  "src/renderer/js/first-run-welcome-state.js",
  "src/renderer/css/first-run-welcome.css",
];

function boot() {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "https://localhost/", pretendToBeVisual: true });
  const w = dom.window;
  w.eval(WIZ); // real module: obwBoot + window exports, no stubs
  return w;
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.
// [2026-12-12 merge, David — memory paste lane x main f596ae90a] main re-scoped this guard on the same lines
// (legacy carousel deleted, its two test helpers removed). The marker above is kept on top of the re-scoped guard.

describe("row41 — onboarding single owner (P0)", () => {
  it("the legacy first-run card is gone from the tree", () => {
    for (const rel of LEGACY_FILES) {
      expect(fs.existsSync(path.join(ROOT, rel)), rel + " must not exist").toBe(false);
    }
  });

  it("index.html loads no legacy card script or stylesheet", () => {
    expect(HTML).not.toMatch(/first-run-welcome/);
  });

  it("the wizard carries no retire code and never touches the legacy flag", () => {
    expect(WIZ).not.toContain("obwRetireLegacyFirstRun");
    expect(WIZ).not.toContain(LEGACY_KEY);
    const w = boot();
    w.obwOpenWizard();
    expect(w.localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it("after wizard boot exactly one first-run surface exists — the wizard", () => {
    const w = boot();
    w.obwOpenWizard();
    expect(w.document.querySelectorAll(".yoy-first-run").length).toBe(0);
    expect(w.document.getElementById("yoy-first-run-welcome")).toBeNull();
    expect(w.document.getElementById("onboarding-modal").classList.contains("obw-show")).toBe(true);
  });

  it("wizard is still fully functional on a root where the legacy layer never painted (no collateral damage)", () => {
    const w = boot();
    w.obwOpenWizard();
    expect(w.document.getElementById("onboarding-modal").classList.contains("obw-show")).toBe(true);
    w.obwGo(2);
    expect(w.document.getElementById("obw-s2")).not.toBeNull(); // step nav alive
    w.obwDismiss();
    expect(w.document.getElementById("onboarding-modal").classList.contains("obw-show")).toBe(false);
  });

  // [2026-12-11 re-anchor, Eric — A6 reliability/restart-during-onboarding]
  // onboarding-wizard.js changed in this PR: the wizard now persists its step + picked provider
  // (localStorage "YOY-onboarding-progress.v1") on steps 2..4, restores them in obwOpenWizard, and
  // clears them on obwDismiss / obwFinish. obwOpenWizard, obwGo, obwPickProv, obwDismiss and
  // obwFinish all moved — every gate above was re-run green in the same change, no assertion flips.
  // This test already executes the REAL wizard on a real jsdom localStorage, so the new behaviour is
  // pinned HERE with a real two-boot assertion rather than only a comment.
  it("re-anchor pin: a restart mid-onboarding re-opens on the step the user reached (real wizard, two boots)", () => {
    const PROGRESS_KEY = "YOY-onboarding-progress.v1";
    // Boot 1 (virgin root): walk to step 4, then "the app restarts" — nothing survives but storage.
    const w1 = boot();
    w1.obwOpenWizard();
    expect(w1.localStorage.getItem(PROGRESS_KEY)).toBeNull(); // step 1 is not progress
    w1.obwGo(4);
    expect(JSON.parse(w1.localStorage.getItem(PROGRESS_KEY)).step).toBe(4);
    // Boot 2: a NEW JSDOM window sharing what the user has on disk = the restart.
    const carried = w1.localStorage.getItem(PROGRESS_KEY);
    const dom2 = new JSDOM(HTML, { runScripts: "outside-only", url: "https://localhost/", pretendToBeVisual: true });
    const w2 = dom2.window;
    w2.localStorage.setItem(PROGRESS_KEY, carried);
    w2.eval(WIZ);
    w2.obwOpenWizard();
    expect(w2.document.getElementById("obw-s4").classList.contains("active")).toBe(true);
    expect(w2.document.getElementById("obw-s1").classList.contains("active")).toBe(false);
    // Dismissing is still the escape hatch and leaves no resumable state behind.
    w2.obwDismiss();
    expect(w2.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    expect(w2.localStorage.getItem(WIZARD_KEY)).toBe("1");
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
