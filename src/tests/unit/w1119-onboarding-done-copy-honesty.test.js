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
 * Onboarding step 5 — the completion screen must claim only what was measured.
 *
 * WHY (2026-11-19): step 5 unconditionally said "Your AI is ready — start using it right now" and
 * "<provider> is now powering YOY!" — for every user, including one whose key test FAILED and one who skipped with
 * no key at all. A user told "you're all set" sends a message, it fails, and the app has already spent its one
 * chance to be believed.
 *
 * Second defect in the same flow: `obw-finish-btn` was only enabled inside `if (ok)`, so a failed test left the
 * primary action permanently disabled. Bad key, exhausted free tier, region block, corporate proxy — all produced
 * the same trap, and the only exit was a ghost link reading "Set it up later".
 *
 * obwDoneCopy() is pure, so this suite evaluates it directly rather than standing up jsdom.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "../../..");
// [2026-12-11 re-anchor, Eric — A6 reliability/restart-during-onboarding]
// onboarding-wizard.js changed in this PR: the wizard now persists its step + picked provider
// (localStorage "YOY-onboarding-progress.v1") on steps 2..4, restores them in obwOpenWizard, and
// clears them on obwDismiss / obwFinish. obwFinish gained exactly one line (the progress clear);
// obwDoneCopy, obwTestKey and obwKeyChanged — the three functions this test slices — are untouched.
// Its assertions were re-run green in the same change, no assertion flips.
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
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

/** Pull obwDoneCopy out of the browser-global file and evaluate it as a real function. */
function loadDoneCopy() {
  const start = WIZ.indexOf("function obwDoneCopy(");
  expect(start).toBeGreaterThan(-1);
  // function ends at the first line that is exactly "}" at column 0 after the start
  const rest = WIZ.slice(start);
  const endMatch = rest.match(/\n\}\n/);
  expect(endMatch).not.toBeNull();
  const src = rest.slice(0, endMatch.index + 3);
  // eslint-disable-next-line no-new-func
  return new Function(src + "\nreturn obwDoneCopy;")();
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("onboarding step 5 — honest completion copy", () => {
  const copy = loadDoneCopy();

  it("only the verified state may claim the AI is ready", () => {
    const verified = copy(true, true, "Google Gemini");
    expect(verified.title).toMatch(/all set/i);
    expect(verified.provider).toMatch(/is now powering YOY/);

    const unverified = copy(false, true, "Google Gemini");
    const none = copy(false, false, null);

    for (const state of [unverified, none]) {
      const blob = `${state.title} ${state.sub} ${state.provider}`;
      expect(blob).not.toMatch(/is now powering/i);
      expect(blob).not.toMatch(/your ai is ready/i);
      expect(blob).not.toMatch(/you're all set/i);
    }
  });

  it("the three end-states are distinguishable, not the same screen with different luck", () => {
    const a = copy(true, true, "OpenAI");
    const b = copy(false, true, "OpenAI");
    const c = copy(false, false, null);
    expect(a.title).not.toBe(b.title);
    expect(b.title).not.toBe(c.title);
    expect(a.icon).not.toBe(b.icon);
    expect(b.icon).not.toBe(c.icon);
  });

  it("an unverified save says so in plain words and names the provider", () => {
    const b = copy(false, true, "DeepSeek");
    expect(b.title).toMatch(/not verified/i);
    expect(b.provider).toMatch(/DeepSeek/);
    expect(b.provider).toMatch(/unverified/i);
    // and it must not promise success on the next message
    expect(b.sub).not.toMatch(/ready/i);
  });

  it("skipping with no key does not pretend a provider exists", () => {
    const c = copy(false, false, "OpenAI");
    expect(c.provider).toMatch(/no provider/i);
    expect(c.sub).toMatch(/can't answer/i);
  });

  it("a failed test keeps a usable way forward — the finish button is enabled outside `if (ok)`", () => {
    const finishIdx = WIZ.indexOf("function obwTestKey()");
    expect(finishIdx).toBeGreaterThan(-1);
    const tail = WIZ.slice(finishIdx, WIZ.indexOf("async function obwFinish", finishIdx));
    // the enable must not be nested inside the ok-branch
    expect(tail).not.toMatch(/if\s*\(ok\)\s*\{[^}]*doneBtn\.disabled\s*=\s*false/);
    expect(tail).toMatch(/doneBtn\.disabled\s*=\s*false/);
    // and the failure label must state the uncertainty
    expect(tail).toMatch(/not verified yet/);
  });

  it("editing the key resets the verified flag", () => {
    // Behaviour, not source text (P2): run the real obwKeyChanged against the real _obwState.
    const kc = WIZ.slice(WIZ.indexOf("function obwKeyChanged()"));
    const fnSrc = kc.slice(0, kc.indexOf("\n}\n") + 3);
    const st = WIZ.slice(WIZ.indexOf("var _obwState = {"));
    // [P2 Phase 3, 2026-12-23] the legacy window._obw* accessor IIFE — the "})();" terminator this
    // slice used to cut at — is gone. The state block now ends where the provider tutorial data starts.
    const stateSrc = st.slice(0, st.indexOf("var OBW_PROV = {"));
    const els = {
      "obw-keyin": { value: "sk-proj-abcdefghijkl" },
      "obw-testbtn": { disabled: false },
      "obw-prov-sel": { value: "" },
      "obw-testbox": { className: "", textContent: "" },
    };
    const ctx = {
      document: { getElementById: (id) => els[id] || null },
      obwDetectProv: () => null,
      obwProvSelected: () => {},
      OBW_PROV: {},
    };
    vm.createContext(ctx);
    vm.runInContext(stateSrc, ctx);
    vm.runInContext(fnSrc, ctx);
    ctx._obwState.prov = "openai";
    ctx._obwState.verified = true; // this key just passed its test
    ctx.obwKeyChanged(); // the user edits the field
    expect(ctx._obwState.verified).toBe(false);
  });

  it("step 5 markup exposes the ids the copy writer targets", () => {
    const s5 = HTML.slice(HTML.indexOf('id="obw-s5"'), HTML.indexOf("browser-agent-captcha-modal"));
    expect(s5).toContain('id="obw-done-icon"');
    expect(s5).toContain('id="obw-done-title"');
    expect(s5).toContain('id="obw-done-sub"');
    expect(s5).toContain('id="obw-done-provider"');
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
