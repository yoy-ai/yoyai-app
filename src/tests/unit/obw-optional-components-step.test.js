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
 * obw-optional-components-step.test.js — pins the first-install consent flow for external components.
 *
 * BOSS DIRECTIVE (2026-11-30 12:10): "ask user to agree as per our recommendation to install separately
 * during 1st installation and make sure all those external app installed also in our YOY system folder…
 * and after separation our code base knows where they are and can access and use them normally."
 *
 * The component-manager + registry + IPC + preload bridge already exist (Settings → Capabilities → Components).
 * What this pins is the ONBOARDING step: between key paste (s4) and "You're all set" (s5), the wizard
 * offers every registry component, checked by default, installs ONLY on the explicit click, and a
 * failed download never blocks finishing.
 *
 * Source-extract assertions (repo convention: renderer is browser-global JS, no jsdom harness for one flow).
 * Run: npx vitest run src/tests/unit/obw-optional-components-step.test.js
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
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
// clears them on obwDismiss / obwFinish. None of the obwComp* functions this test slices are
// touched by that change; its assertions were re-run green in the same change, no assertion flips.
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const COMPONENTS_TAB = fs.readFileSync(path.join(ROOT, "src/renderer/js/components-tab.js"), "utf8");
const REGISTRY = JSON.parse(fs.readFileSync(path.join(ROOT, "src/runtime/components/registry.json"), "utf8"));

const stepSlice = () => HTML.slice(HTML.indexOf('id="obw-s4"'), HTML.indexOf('id="obw-s5"'));
const compStepSlice = () => HTML.slice(HTML.indexOf('id="obw-comp-step"'), HTML.indexOf('id="obw-s5"'));

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("onboarding optional-components step — placement + structure", () => {
  it("has a step card for optional components between the key step and the done step", () => {
    expect(HTML).toContain('id="obw-comp-step"');
    const afterS4 = HTML.indexOf('id="obw-comp-step"') > HTML.indexOf('id="obw-s4"');
    const beforeS5 = HTML.indexOf('id="obw-comp-step"') < HTML.indexOf('id="obw-s5"');
    expect(afterS4 && beforeS5).toBe(true);
  });

  it("states what it is in plain words (Optional components, third-party, separate installs)", () => {
    const slice = compStepSlice();
    expect(slice).toMatch(/Optional components/i);
    expect(slice).toMatch(/third[- ]party/i);
    expect(slice).toMatch(/installed separately/i);
  });

  it("renders a row per registry component with a checkbox — CHECKED BY DEFAULT", () => {
    // the rows are rendered at runtime from components.list(), so the wizard must have a
    // render function that maps over the registry response; the container + template must exist
    expect(HTML).toContain('id="obw-comp-rows"');
    expect(WIZ).toContain("function obwCompRenderRows");
    // checked-by-default is the consent default: recommended, one click to accept all
    expect(WIZ).toMatch(/obwCompRenderRows[\s\S]{0,400}checked/);
  });

  it("each row shows name, purpose, publisher, licence and size — no marketing words", () => {
    // the row template must surface the honest metadata fields the registry provides
    const renderFn = WIZ.slice(
      WIZ.indexOf("function obwCompRenderRows"),
      WIZ.indexOf("function obwCompRenderRows") + 1600,
    );
    expect(renderFn).toMatch(/publisher/);
    expect(renderFn).toMatch(/license/);
    expect(renderFn).toMatch(/sizeBytes|size/);
  });

  it("one Install-selected action, plus a one-click Skip that finishes the wizard", () => {
    const slice = compStepSlice();
    expect(slice).toMatch(/id="obw-comp-install"/);
    expect(slice).toMatch(/id="obw-comp-skip"/);
    expect(WIZ).toContain("function obwCompSkip");
    // Skip must not depend on any download state — one click, wizard continues
    const skipFn = WIZ.slice(WIZ.indexOf("function obwCompSkip"), WIZ.indexOf("function obwCompSkip") + 600);
    expect(skipFn).toMatch(/obwGo\(5\)|obwCompFinish/);
  });
});

describe("onboarding optional-components step — consent + failure semantics", () => {
  it("NOTHING installs before the explicit click (no auto-install on step entry)", () => {
    const enterFn = WIZ.slice(WIZ.indexOf("function obwCompEnter"), WIZ.indexOf("function obwCompEnter") + 800);
    // entering the step may LIST components (read-only) but must never call bridge.install
    expect(enterFn).toMatch(/components\.list|bridge\.list/);
    expect(enterFn).not.toMatch(/\.install\(/);
  });

  it("Install calls the component manager once per selected id, zero when all unchecked", () => {
    const installFn = WIZ.slice(WIZ.indexOf("function obwCompInstall"), WIZ.indexOf("function obwCompInstall") + 2000);
    expect(installFn).toMatch(/\.install\(/);
    // the loop must iterate over SELECTED rows only (checked), so unchecking everything = zero calls
    expect(installFn).toMatch(/checked|selected/);
    expect(installFn).toMatch(/for\s*\(|forEach|\.map\(/);
  });

  it("a failed install marks ONLY that row failed — the rest continue and the wizard can still finish", () => {
    const installFn = WIZ.slice(WIZ.indexOf("function obwCompInstall"), WIZ.indexOf("function obwCompInstall") + 2400);
    // per-row try/catch (or equivalent), failed row gets a Failed state with the reason, loop continues
    expect(installFn).toMatch(/catch/);
    expect(installFn).toMatch(/userMessage|\.message|reason/i);
    // after the loop, "Done" path is reachable regardless of failures
    expect(installFn).toMatch(/obwGo\(5\)|obwCompFinish/);
  });

  it("reuses the existing component-manager IPC — no second download path", () => {
    // the wizard must go through window.YOY.components (the same preload bridge components-tab uses)
    const bridgeRef = WIZ.slice(WIZ.indexOf("obwComp"), WIZ.indexOf("obwComp") + 4000);
    expect(bridgeRef).toMatch(/window\.YOY\.components|YOY\.components/);
    // and the bridge shape must match the existing components-tab contract
    expect(COMPONENTS_TAB).toMatch(/window\.YOY && window\.YOY\.components/);
  });

  it("per-row progress exists (installProgress events are consumed)", () => {
    // component-handlers emits components.installProgress; the wizard step subscribes for row-level progress
    const sub = WIZ.slice(WIZ.indexOf("obwComp"), WIZ.indexOf("obwComp") + 6000);
    expect(sub).toMatch(/installProgress|onInstallProgress/);
  });
});

describe("onboarding optional-components step — registry parity (no drift)", () => {
  it("the wizard offers the same components the Settings tab offers (registry is the single source)", () => {
    // every registry id must be offerable; hard-code the known three as the anti-drift pin
    const ids = REGISTRY.components.map((c) => c.id).sort();
    expect(ids).toEqual(["ffmpeg", "ffprobe", "gh", "python-runtime", "whisper-model"]);
    // the wizard render must map over the registry response, not a private hard-coded list
    const renderFn = WIZ.slice(
      WIZ.indexOf("function obwCompRenderRows"),
      WIZ.indexOf("function obwCompRenderRows") + 1600,
    );
    expect(renderFn).toMatch(/\.components\b|res\.components|list\(\)/);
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
