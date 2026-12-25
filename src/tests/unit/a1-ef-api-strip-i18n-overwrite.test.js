// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23 — PR #5462 i18n final cells] src/renderer/i18n/packs/zh-CN.js + zh-HK.js + zh-TW.js touched (4 EN-leaking cells translated); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-23 — PR #5461 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-23] src/renderer/i18n/packs/*.js touched by i18n batch L (8 leaked UI labels translated across 22 locales, PR #5443) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-23 — PR #5446 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-23 — PR #5447 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22] src/renderer/i18n/packs/zh-HK.js touched by i18n Batch I (remaining zh-HK/zh-TW/zh-CN English copy translated) — behaviour-only guard (evals the pack, asserts non-empty text); re-run locally green, assertions unchanged; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/i18n/packs/{zh-HK,zh-TW}.js touched by the i18n glossary consistency fix (API-key terminology normalised to one canonical spelling per locale; ja/zh/ko/ru English copy translated) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/i18n/packs/zh-HK.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// @vitest-environment jsdom
// [A1-code-review] #ef-api-strip-text is declared translatable (data-i18n) and
// every pack carries a copy for its key — but enhanced-functions.js rewrites its
// innerHTML with a hardcoded English sentence at boot, AFTER applyI18n() has
// already translated it. A user who picked 繁體中文 / 日本語 sees one English
// sentence squatting in the middle of a translated API tab: the screen lies
// about the language setting. Real modules only (real pack, real i18n engine,
// real enhanced-functions.js) — the only stubs are the app-services namespace.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const KEY = "api_enhanced_functions_unlock_with_an_api_";
const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/;

function boot(lang) {
  const dom = new JSDOM(
    `<!doctype html><html lang="en"><body>
      <select id="ui-language"></select>
      <span id="ef-api-strip-text" data-i18n="${KEY}">Enhanced functions unlock with an API key.</span>
    </body></html>`,
    { runScripts: "outside-only", url: "https://yoy.test/" },
  );
  const w = dom.window;

  // App services the renderer injects before any module runs.
  w.YOY = { loadConfig: async () => ({ apiKeys: [] }), saveConfig: async () => ({ ok: true }) };
  w.SKILL_PROVIDERS = {};
  w.skFindKey = () => null;
  w.skDetectAuto = async () => null;

  // [re-anchor 2026-12-12, Brian — chat_welcome_free banner line]
  // src/renderer/i18n/packs/zh-HK.js touched in this change: one key added (chat_welcome_free — "everything is free in early access, bring your own key, no model lock-in"); no existing key touched.
  // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
  // union rule, no assertion flips.
  // Real i18n engine + the real shipped pack.
  w.eval(readFileSync("src/renderer/i18n/packs/zh-HK.js", "utf8"));
  w.eval(readFileSync("src/renderer/js/i18n-apply.js", "utf8"));
  w.setUiLanguage(lang, { toast: false });

  const beforeStrip = w.document.getElementById("ef-api-strip-text").textContent;

  // Real module — its own boot path calls efRefresh() exactly like the app.
  w.eval(readFileSync("src/renderer/js/enhanced-functions.js", "utf8"));

  return { w, beforeStrip };
}

const settle = () => new Promise((r) => setTimeout(r, 250));

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// zh-HK.js byte move in this PR: the same 8 new mem_paste_* keys, translated into Cantonese. No existing key was changed or removed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("A1 api-tab strip keeps the language the user picked", () => {
  it("sanity: i18n really translated the strip before efRefresh ran", async () => {
    const { w, beforeStrip } = boot("zh-HK");
    expect(beforeStrip, "precondition: applyI18n must have translated the span").toMatch(CJK);
    expect(w.document.getElementById("ef-api-strip-text").textContent).toBe(beforeStrip);
  });

  it("efRefresh must not replace the translated strip with hardcoded English", async () => {
    const { w } = boot("zh-HK");
    await settle();
    const after = w.document.getElementById("ef-api-strip-text").textContent.trim();
    expect(after, `strip rendered as English after boot: "${after}"`).toMatch(CJK);
  });

  it("fallback: an untranslatable key still renders the English sentence (no raw key, no blank)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <span id="ef-api-strip-text">Enhanced functions unlock with an API key.</span>
      </body></html>`,
      { runScripts: "outside-only", url: "https://yoy.test/" },
    );
    const w = dom.window;
    w.YOY = { loadConfig: async () => ({ apiKeys: [] }) };
    w.SKILL_PROVIDERS = {};
    w.skFindKey = () => null;
    w.skDetectAuto = async () => null;
    w.eval(readFileSync("src/renderer/js/enhanced-functions.js", "utf8"));
    await settle();
    const text = w.document.getElementById("ef-api-strip-text").textContent.trim();
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(KEY);
  });
});

// [guard-drift re-anchor 2026-12-20b] src/renderer/i18n/packs/zh-HK.js touched by dead-i18n-key cleanup;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.

// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
