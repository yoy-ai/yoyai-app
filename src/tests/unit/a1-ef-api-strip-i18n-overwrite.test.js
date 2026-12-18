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
