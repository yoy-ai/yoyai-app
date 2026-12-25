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
 * a1-lang-modal-reopens-rootcause.test.js — A1 :: first-run:lang-modal-reopens-ROOTCAUSE
 *
 * SCENARIO: a user opens the first-run wizard, picks a language other than English and
 * applies it, then quits before entering an API key (reboot, crash relaunch, update, or
 * simply closing the app). The gate is right to re-open the wizard — the app is not
 * configured yet. What must NOT happen is Step 1 presenting English as the selected
 * language: one press of Next then writes English back as a deliberate pick, silently
 * undoing the language the user chose and is already running.
 *
 * CONTRACT (measured by running the REAL onboarding-wizard.js in jsdom, twice, with a fresh
 * module instance for the second boot so nothing can survive in a closure variable):
 *   L1  after a restart the language chip marked as selected is the language the app is
 *       running in — not the English chip the markup ships with
 *   L2  pressing Next on the re-opened Step 1 does not record English as a user pick
 *   L3  a running language with no wizard chip (defensive: not reachable in today's build,
 *       where every shipped pack has a chip — see L0b) selects none of the chips and Next
 *       never records English as a pick
 *   L4  a fresh install (no language chosen yet) still opens with English selected and
 *       still lets the user pick any chip
 *   L5  opening the wizard a second time in the same session (dismiss, re-open) keeps the
 *       language picked earlier in that session
 *   L6  when window.setUiLanguage is unavailable nothing throws and the wizard still
 *       advances to Step 2
 *   L7  without the setter, a selected chip still paints through window.__i18nApply (the
 *       old fallback called a private applyI18n and never ran), and nothing paints when
 *       no chip is selected
 *   L8  a language change after boot (async config backstop, Settings) moves the
 *       selection, unless the user already clicked a chip in this session
 *   L9  on a non-English system language, Next without touching a chip keeps that
 *       language (it used to flip to English and record English as the pick)
 *
 * Run: npx vitest run src/tests/unit/a1-lang-modal-reopens-rootcause.test.js
 */
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "../../../");
const WIZARD_SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const GATE_SRC = fs.readFileSync(path.join(ROOT, "src/shared/onboarding-gate.js"), "utf8");
// [RE-ANCHOR 2026-12-12 David — memory paste lane #5093 x #5080] #5093 adds the "paste a memory
// snapshot" card to src/renderer/index.html (the AI-import section). It changes 0 lines that this
// contract reads: the obw-lang-chip / obwPickLang markup is untouched (23 chips on main, 23 here)
// and this contract stays 12/12 green on the merged tree. This file reads index.html to RUN the
// wizard against the shipped chips (a behaviour contract), not to pin its bytes or geometry.
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");

/* The step containers the shipped wizard paints. */
const STEP_IDS = ["obw-s1", "obw-s2", "obw-s3", "obw-s4", "obw-comp-step", "obw-s5"];

/* The wizard's language chips, taken from the shipped src/renderer/index.html — NOT re-typed
 * here, so the test always follows the shipped DOM. The shipped chip is an opening tag on
 * one line:
 *   <div class="obw-lang-chip sel" onclick="obwPickLang(this,'en')">
 * The product reads the language off the onclick, so the test DOM carries that too. */
const CHIP_OPEN_TAG = /<(\w+)\s+class="(obw-lang-chip[^"]*)"\s+onclick="obwPickLang\(this,'([^']+)'\)"/;

function shippedChips() {
  const chips = [];
  INDEX_HTML.split(/\r?\n/).forEach((line) => {
    const m = line.match(CHIP_OPEN_TAG);
    if (m) chips.push({ tag: m[1], cls: m[2], lang: m[3] });
  });
  return chips;
}

const CHIPS = shippedChips();

function buildDom() {
  document.body.innerHTML =
    '<div id="onboarding-modal">' +
    STEP_IDS.map((id) => `<div id="${id}" class="obw-step"></div>`).join("") +
    '<div id="obw-lang-chips">' +
    CHIPS.map((c) => `<${c.tag} class="${c.cls}" onclick="obwPickLang(this,'${c.lang}')"></${c.tag}>`).join("") +
    "</div>" +
    '<span id="obw-stepnum"></span>' +
    '<div id="obw-prov-grid"></div><select id="new-key-provider"></select>' +
    '<input id="obw-keyin" value="" /><div id="obw-testbox" class="obw-test-result"></div>' +
    '<button id="obw-prov-next" disabled></button><button id="obw-finish-btn"></button>' +
    '<button id="obw-resume-cta" style="display:none"></button>' +
    '<textarea id="message-input"></textarea>' +
    "</div>";
}

/* Read a chip's language the same way the product does: off its onclick. */
function chipLang(el) {
  const m = /obwPickLang\(this,\s*['"]([^'"]+)['"]\s*\)/.exec(el.getAttribute("onclick") || "");
  return m ? m[1] : null;
}

/** The language(s) of the chip(s) carrying the wizard's own selected class right now. */
function selectedChips() {
  return Array.from(document.querySelectorAll("#onboarding-modal .obw-lang-chip.sel")).map(chipLang);
}

function visibleStep() {
  const shown = STEP_IDS.filter((id) => {
    const el = document.getElementById(id);
    return !!el && el.classList.contains("active");
  });
  return shown.length === 1 ? shown[0] : `AMBIGUOUS(${shown.join(",") || "none"})`;
}

function chipFor(lang) {
  return Array.from(document.querySelectorAll("#onboarding-modal .obw-lang-chip")).find((el) => chipLang(el) === lang);
}

/**
 * Boot the REAL wizard source in a fresh vm context = one app launch.
 * `appLang` is the language the app is already running in (what window.getUiLanguage()
 * returns); `withSetter` false removes the persistence API to reach the fallback path.
 */
function bootWizard(opts) {
  const o = opts || {};
  const calls = [];
  const sandbox = {
    window: {},
    document,
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Date,
    JSON,
    Math,
    Array,
    Object,
    String,
    Number,
    Error,
  };
  sandbox.window = sandbox;
  /* A minimal EventTarget so the product can subscribe to yoy-language-changed. */
  const listeners = Object.create(null);
  sandbox.addEventListener = function (type, fn) {
    (listeners[type] = listeners[type] || []).push(fn);
  };
  sandbox.removeEventListener = function (type, fn) {
    const list = listeners[type] || [];
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
  };
  sandbox.dispatchEvent = function (ev) {
    (listeners[ev.type] || []).slice().forEach((fn) => fn.call(sandbox, ev));
    return true;
  };
  sandbox.CustomEvent = CustomEvent;
  sandbox.getUiLanguage = function () {
    return o.appLang || "en";
  };
  if (o.withSetter !== false) {
    sandbox.setUiLanguage = function (lang, options) {
      calls.push({ lang, userPicked: !!(options && options.userPicked) });
    };
  }
  vm.createContext(sandbox);
  vm.runInContext(GATE_SRC, sandbox, { filename: "onboarding-gate.js" });
  vm.runInContext(WIZARD_SRC, sandbox, { filename: "onboarding-wizard.js" });
  sandbox.__calls = calls;
  return sandbox;
}

const ORIGINAL_SET_ITEM = localStorage.setItem.bind(localStorage);

/** One boot = fresh DOM + fresh module instance; only localStorage persists. */
function launch(opts) {
  buildDom();
  const sb = bootWizard(opts);
  sb.obwOpenWizard();
  return sb;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.setItem = ORIGINAL_SET_ITEM;
});

describe("A1 first-run: lang step after the wizard re-opens", () => {
  it("L0a: follows the shipped chip markup (guard for this test's own assumptions)", () => {
    expect(CHIPS.length).toBeGreaterThanOrEqual(2);
    const en = CHIPS.find((c) => c.lang === "en");
    expect(en && en.cls.split(/\s+/)).toContain("sel");
    expect(CHIPS.filter((c) => c.cls.split(/\s+/).includes("sel")).length).toBe(1);
  });

  it("L0b: states the reachability of L3 honestly (every shipped pack has a chip today)", () => {
    const packs = fs
      .readdirSync(path.join(ROOT, "src/renderer/i18n/packs"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => f.replace(/\.js$/, ""));
    const packOnly = packs.filter((code) => !CHIPS.some((c) => c.lang === code));
    // Recorded as a fact, not an assertion on the future: L3 is a defensive case while
    // this list is empty. If a pack ships without a chip, L3 becomes a reachable scenario.
    console.log(`[L0b] packs=${packs.length} chips=${CHIPS.length} packsWithoutChip=${JSON.stringify(packOnly)}`);
    expect(packs.length).toBeGreaterThan(0);
  });

  it("L1: after a restart the selected chip is the language the app runs in, not English", () => {
    // First session: user picks zh-HK and applies it.
    const first = launch({ appLang: "en" });
    first.obwPickLang(chipFor("zh-HK"), "zh-HK");
    first.obwApplyLangAndNext();
    expect(first.__calls.map((c) => c.lang)).toEqual(["zh-HK"]);
    expect(first.__calls[0].userPicked).toBe(true);

    // Restart: the app now boots in zh-HK and the wizard opens again.
    // Applying on Step 1 advances to Step 2, and restart-during-onboarding (#5077) resumes on
    // the step reached, so the wizard re-opens on Step 2. The language chips live on the Step 1
    // markup and are synced on every open, whatever step is shown. What this pins is the
    // selected chip, not the visible step.
    const second = launch({ appLang: "zh-HK" });
    expect(visibleStep()).toBe("obw-s2");
    expect(selectedChips()).toEqual(["zh-HK"]);
  });

  it("L2: Next on the re-opened Step 1 does not record English as a user pick", () => {
    const first = launch({ appLang: "en" });
    first.obwPickLang(chipFor("zh-HK"), "zh-HK");
    first.obwApplyLangAndNext();

    const second = launch({ appLang: "zh-HK" });
    second.obwApplyLangAndNext();

    const englishPick = second.__calls.find((c) => c.lang === "en" && c.userPicked);
    expect(englishPick).toBeUndefined();
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L3 (defensive): a running language with no chip selects none and never records English", () => {
    const first = launch({ appLang: "en" });
    first.obwPickLang(chipFor("zh-HK"), "zh-HK");
    first.obwApplyLangAndNext();

    // Not a shipped pack today — the product must still cope if one ever is.
    const second = launch({ appLang: "xx-UNLISTED" });
    expect(selectedChips()).toEqual([]);
    second.obwApplyLangAndNext();

    const overwrite = second.__calls.find((c) => c.lang === "en" && c.userPicked);
    expect(overwrite).toBeUndefined();
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L4: a fresh install still opens on English and still accepts any chip", () => {
    const fresh = launch({ appLang: "en" });
    expect(visibleStep()).toBe("obw-s1");
    expect(selectedChips()).toEqual(["en"]);

    fresh.obwPickLang(chipFor("ja"), "ja");
    fresh.obwApplyLangAndNext();
    expect(fresh.__calls).toEqual([{ lang: "ja", userPicked: true }]);
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L5: re-opening in the same session keeps the language picked earlier in that session", () => {
    const sb = launch({ appLang: "en" });
    sb.obwPickLang(chipFor("zh-HK"), "zh-HK");
    sb.obwDismiss();
    sb.obwOpenWizard();
    expect(visibleStep()).toBe("obw-s1");
    expect(selectedChips()).toEqual(["zh-HK"]);
  });

  it("L10: a language changed in Settings after an earlier chip click is what Step 1 shows and keeps", () => {
    // The hole L5 does not cover: an in-session pick used to be remembered for the whole
    // session, even after the user left the wizard and chose another language elsewhere.
    // Same session, one module instance:
    //   1. the user clicks a chip in the wizard and leaves without finishing;
    //   2. the user switches language in Settings (setUiLanguage without userPicked,
    //      which fires yoy-language-changed);
    //   3. the user opens the wizard again and presses Next.
    // Before the fix: Step 1 still showed the old chip (zh-HK) and one press of Next wrote
    // zh-HK back as a deliberate pick, replacing the language the user had just chosen.
    const sb = launch({ appLang: "en" });
    sb.obwPickLang(chipFor("zh-HK"), "zh-HK");
    sb.obwDismiss();

    let now = "ja";
    sb.getUiLanguage = function () {
      return now;
    };
    sb.window.dispatchEvent(new sb.window.CustomEvent("yoy-language-changed", { detail: { lang: now } }));

    sb.__calls.length = 0;
    sb.obwOpenWizard();
    expect(visibleStep()).toBe("obw-s1");
    expect(selectedChips()).toEqual(["ja"]);

    sb.obwApplyLangAndNext();
    const reverted = sb.__calls.find((c) => c.lang === "zh-HK" && c.userPicked);
    expect(reverted).toBeUndefined();
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L7: without the setter, a selected chip still paints through the real i18n export", () => {
    // The old fallback called applyI18n(), private to the i18n-apply.js module — that branch
    // could never run. The real export is window.__i18nApply.
    const sb = launch({ appLang: "en", withSetter: false });
    const painted = [];
    sb.__i18nApply = function (lang) {
      painted.push(lang);
    };
    sb.obwPickLang(chipFor("zh-HK"), "zh-HK");
    expect(() => sb.obwApplyLangAndNext()).not.toThrow();
    expect(painted).toEqual(["zh-HK"]);
    expect(visibleStep()).toBe("obw-s2");

    // Nothing selected (running language has no chip) = nothing to paint, nothing recorded.
    const none = launch({ appLang: "xx-UNLISTED", withSetter: false });
    const painted2 = [];
    none.__i18nApply = function (lang) {
      painted2.push(lang);
    };
    none.obwApplyLangAndNext();
    expect(painted2).toEqual([]);
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L8: a language change after boot moves the selection unless the user already picked", () => {
    // Boot in English; the async config backstop then settles the app on zh-HK.
    const sb = launch({ appLang: "en" });
    expect(selectedChips()).toEqual(["en"]);
    let now = "zh-HK";
    sb.getUiLanguage = function () {
      return now;
    };
    sb.window.dispatchEvent(new sb.window.CustomEvent("yoy-language-changed", { detail: { lang: now } }));
    expect(selectedChips()).toEqual(["zh-HK"]);

    // The user then clicks a chip: later language changes must not move the selection.
    sb.obwPickLang(chipFor("ja"), "ja");
    now = "ko";
    sb.window.dispatchEvent(new sb.window.CustomEvent("yoy-language-changed", { detail: { lang: now } }));
    expect(selectedChips()).toEqual(["ja"]);

    // The same in the other order: a pick made first survives the backstop settling.
    const sb2 = launch({ appLang: "en" });
    sb2.obwPickLang(chipFor("zh-TW"), "zh-TW");
    sb2.getUiLanguage = function () {
      return "fr";
    };
    sb2.window.dispatchEvent(new sb2.window.CustomEvent("yoy-language-changed", { detail: { lang: "fr" } }));
    expect(selectedChips()).toEqual(["zh-TW"]);
  });

  it("L9: on a non-English system language, Next without touching a chip keeps that language", () => {
    // Ledger row 155 defect 2: a ja system booted ja, and one press of Next flipped the app
    // to English and recorded English as the user's pick.
    const sb = launch({ appLang: "ja" });
    expect(selectedChips()).toEqual(["ja"]);
    sb.obwApplyLangAndNext();
    expect(sb.__calls).toEqual([{ lang: "ja", userPicked: true }]);
    expect(visibleStep()).toBe("obw-s2");
  });

  it("L6: without window.setUiLanguage the wizard still advances and does not throw", () => {
    localStorage.setItem = function () {
      throw new Error("storage unavailable (private mode)");
    };
    const first = launch({ appLang: "en", withSetter: false });
    first.obwPickLang(chipFor("zh-HK"), "zh-HK");
    expect(() => first.obwApplyLangAndNext()).not.toThrow();
    expect(visibleStep()).toBe("obw-s2");

    const second = launch({ appLang: "zh-HK", withSetter: false });
    expect(() => second.obwApplyLangAndNext()).not.toThrow();
    expect(visibleStep()).toBe("obw-s2");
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
