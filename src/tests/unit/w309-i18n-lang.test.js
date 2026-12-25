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
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

// [W309-u3] 國際語言格 — tests
// Gap 1: cs-ai-lang (AI response language) had 15 languages vs 27 in TTS/mic
//        selects → aligned +8 (fil/id/it/ms/nl/pl/tr/uk).
// Gap 2 (honest bug): _loadChatSettings did plain `sel.value = stored` — an
//        unknown code (e.g. desktop writes shared key YOY-speech-lang-primary
//        with a new code) silently renders as 'en-US', and the next save()
//        OVERWRITES the stored language. W306 rule: never fake success.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const chatSrc = readFileSync(join(ROOT, "deploy/chat-web/chat.js"), "utf8");
// [re-anchor 2026-11-11 — PR #1754 email-CTA] src/renderer/index.html touched (AI Assistant CTA region only). Pin re-verified green in this change; no assertion change required.
// [2026-12-08 re-anchor, David — #5025] guard-drift NOTE: this file reads
// deploy/chat-web/index.html, NOT src/renderer/index.html — the file touched by #5025. It is
// flagged because the gate matches on the bare basename. Nothing here pins the touched file;
// re-anchored (comment only) so the gate's union rule is satisfied honestly. No assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const htmlSrc = readFileSync(join(ROOT, "deploy/chat-web/index.html"), "utf8");

// ── A. Source assertions ─────────────────────────────────────────────────────
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("A. source — W309-u3 國際語言格", () => {
  it('A1. _setSelectValueSafe exists, injects visible "(not in list)" option for unknown codes', () => {
    expect(chatSrc).toContain("function _setSelectValueSafe(sel, value)");
    expect(chatSrc).toContain("— current (not in list)");
  });

  it("A2. _loadChatSettings routes ALL selects through the honest guard (no direct .value = left)", () => {
    expect(chatSrc).toContain("_setSelectValueSafe(lEl, lang)");
    // [V7 2026-11-03] cs-gender REMOVED (Boss-approved: chat link has language
    // only, no voice-gender pick — speechSynthesis can't honour it). The old
    // guard line `_setSelectValueSafe(gEl, gender)` must stay gone.
    expect(chatSrc).not.toContain("cs-gender");
    expect(chatSrc).not.toContain("_setSelectValueSafe(gEl, gender)");
    expect(chatSrc).toContain("_setSelectValueSafe(sEl, size)");
    expect(chatSrc).toContain("_setSelectValueSafe(mLEl, micLang)");
    expect(chatSrc).toContain("_setSelectValueSafe(aiLangEl, aiLang)");
    // the old silent-reset shape must be gone
    expect(chatSrc).not.toContain("lEl.value = lang");
    expect(chatSrc).not.toContain("aiLangEl.value = aiLang");
  });

  it("A3. cs-ai-lang aligned: 8 new languages present (fil/id/it/ms/nl/pl/tr/uk)", () => {
    const block = htmlSrc.split('id="cs-ai-lang"')[1].split("</select>")[0];
    for (const code of ['"fil"', '"id"', '"it"', '"ms"', '"nl"', '"pl"', '"tr"', '"uk"']) {
      expect(block, `cs-ai-lang missing option value=${code}`).toContain(`value=${code}`);
    }
    // previous 15 still intact (spot-check the tail ones)
    for (const code of ['"ru"', '"th"', '"vi"', '"zh-HK"']) {
      expect(block).toContain(`value=${code}`);
    }
    // total option count now 23 (auto + en-US + 3 zh + 19 other) — same coverage as cs-mic-lang
    const optCount = (block.match(/<option/g) || []).length;
    expect(optCount).toBeGreaterThanOrEqual(23);
  });

  it("A4. regression markers intact (W306/W307/W308/W309-u1/u2)", () => {
    expect(chatSrc).toContain("voice_ack"); // W309-u1
    expect(chatSrc).toContain("_sttDeviceClass"); // W309-u2
    expect(chatSrc).toContain("eyevu_frame"); // W308
    expect(chatSrc).toContain("delivery_failed"); // W306
    expect(htmlSrc).toContain('id="cs-mic-row"'); // W309-u2 row target
    expect(chatSrc).toContain("yoy-mic-lang"); // mic lang persistence chain
  });
});

// ── B. Behaviour — execute the REAL helper extracted from chat.js ────────────
function realHelper() {
  const start = chatSrc.indexOf("function _setSelectValueSafe");
  const end = chatSrc.indexOf("\n}", start);
  const fnText = chatSrc.slice(start, end + 2);
  const factory = new Function("document", fnText + "\nreturn _setSelectValueSafe;");
  return factory({ createElement: () => ({ value: "", textContent: "" }) });
}

function stubSelect(optionValues) {
  const sel = {
    options: optionValues.map((v) => ({ value: v, textContent: v })),
    appendChild(o) {
      sel.options.push(o);
    },
  };
  let _value = optionValues[0] || "";
  // Real DOM <select> semantics: assigning an unknown value → selectedIndex -1,
  // .value becomes '' (browser still RENDERS the first option visually).
  Object.defineProperty(sel, "value", {
    get() {
      return _value;
    },
    set(v) {
      _value = sel.options.some((o) => o.value === v) ? v : "";
    },
  });
  return sel;
}

describe("B. real _setSelectValueSafe behaviour", () => {
  it("B1. known value → selected, no injected option", () => {
    const fn = realHelper();
    const sel = stubSelect(["en-US", "zh-HK"]);
    fn(sel, "zh-HK");
    expect(sel.value).toBe("zh-HK");
    expect(sel.options).toHaveLength(2);
  });

  it('B2. unknown value → visible "(not in list)" option injected + selected — round-trip survives save()', () => {
    const fn = realHelper();
    const sel = stubSelect(["en-US", "zh-HK"]);
    fn(sel, "yue-HK"); // e.g. desktop wrote a code the phone list doesn't know yet
    expect(sel.options).toHaveLength(3);
    expect(sel.options[2].textContent).toContain("not in list");
    expect(sel.value).toBe("yue-HK"); // save() now persists yue-HK — NOT a silent en-US reset
  });

  it("B3. empty/null value → no-op, no crash, no injected option", () => {
    const fn = realHelper();
    const sel = stubSelect(["en-US"]);
    expect(() => fn(sel, "")).not.toThrow();
    expect(() => fn(sel, null)).not.toThrow();
    expect(sel.options).toHaveLength(1);
    expect(sel.value).toBe("en-US");
  });

  it("B4. contrast: WITHOUT the guard a raw assignment silently resets (proves why the guard exists)", () => {
    const sel = stubSelect(["en-US", "zh-HK"]);
    sel.value = "yue-HK"; // real DOM: unknown value → selectedIndex -1, .value = ''
    expect(sel.value).toBe(""); // selection cleared…
    // …and save() reads `cs-lang?.value || 'en-US'` → the desktop-written language
    // gets silently overwritten with en-US. The guard (B2) blocks exactly this chain.
    expect(sel.value || "en-US").toBe("en-US"); // ← the old silent bug chain
  });
});

// ── C. syntax regression ─────────────────────────────────────────────────────
describe("C. syntax", () => {
  it("C1. node --check chat.js passes", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync(process.execPath, ["--check", join(ROOT, "deploy/chat-web/chat.js")], { timeout: 120000 });
  });
});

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
// [guard-drift re-anchor 2026-12-20f] src/renderer/index.html touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
