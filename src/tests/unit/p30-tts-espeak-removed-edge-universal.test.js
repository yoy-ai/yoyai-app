/**
 * p30-TTS — espeak-ng removal + universal Edge neural coverage.
 *
 * Root cause this guards (2026-11-07, Boss):
 *   The voice picker advertised "espeak-ng Neural Fallback (offline, 142 languages)"
 *   for every language with no Kokoro / no OS voice pack. espeak-ng.exe was NEVER
 *   shipped (verified absent from resources/, Program Files, and PATH), so ~40 of
 *   YOY's 50 languages produced TOTAL SILENCE.
 *
 * Fix: Edge neural (Microsoft, free, no API key) is the universal tier instead.
 *   Verified live: 322 voices / 142 locales / 75 base languages, and 50/50 of
 *   YOY's supported languages are covered.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROOT = path.resolve(__dirname, "../../..");
// p30 carve: Edge voice registry lives in tts-edge-voices.js (single owner);
// tts-data-constants.js keeps only Kokoro + non-voice data.
const DATA = path.join(ROOT, "src/renderer/js/tts-edge-voices.js");
const POPULATE = path.join(ROOT, "src/renderer/js/voice-populate-family.js");
const TTS = path.join(ROOT, "src/ipc-handlers/tts.js");

// Every language offered in the picker (index.html #p-response-lang)
const APP_LANGS = [
  "en",
  "en-GB",
  "zh-CN",
  "zh-HK",
  "zh-TW",
  "ja",
  "ko",
  "hi",
  "ta",
  "vi",
  "th",
  "id",
  "ms",
  "fil",
  "ar",
  "he",
  "tr",
  "az",
  "uz",
  "es",
  "es-MX",
  "fr",
  "de",
  "it",
  "pt",
  "pt-BR",
  "nl",
  "sv",
  "da",
  "no",
  "fi",
  "is",
  "ca",
  "cy",
  "pl",
  "ru",
  "uk",
  "cs",
  "sk",
  "ro",
  "hu",
  "el",
  "bg",
  "hr",
  "sl",
  "lt",
  "lv",
  "et",
  "af",
  "sw",
];

function loadConstants() {
  const src = fs.readFileSync(DATA, "utf8");
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  // Production: both scripts share one window global. Mirror: surface window
  // exports (EDGE_VOICES, _edgeVoicesFor, _edgeSupports) directly on ctx.
  Object.assign(ctx, ctx.window);
  return ctx;
}

describe("p30 — espeak-ng removed, Edge neural is the universal fallback", () => {
  it("the picker no longer offers an espeak-ng option (it never worked)", () => {
    const src = fs.readFileSync(POPULATE, "utf8");
    expect(src).not.toContain("espeak::auto");
    expect(src).not.toContain("espeak-ng Neural Fallback");
  });

  it("the picker renders a neural group for EVERY supported language", () => {
    const src = fs.readFileSync(POPULATE, "utf8");
    expect(src).toContain("Neural Voice (cloud, all languages)");
    expect(src).toContain("_edgeVoicesFor");
  });

  it("every one of the 50 picker languages has at least one Edge voice", () => {
    const ctx = loadConstants();
    const missing = APP_LANGS.filter((l) => {
      const list = ctx._edgeVoicesFor(l);
      return !list || list.length === 0;
    });
    expect(missing).toEqual([]);
  });

  it('Edge voice ids are valid ShortNames ("xx-XX-NameNeural")', () => {
    const ctx = loadConstants();
    const bad = [];
    for (const lang of APP_LANGS) {
      for (const v of ctx._edgeVoicesFor(lang)) {
        if (!/^[a-z]{2,3}-[A-Za-z]{2,4}(-[A-Za-z]{2,4})?-[A-Za-z]+Neural$/.test(v.v)) bad.push(lang + ":" + v.v);
      }
    }
    expect(bad).toEqual([]);
  });

  it("Cantonese keeps its three zh-HK neural voices", () => {
    const ctx = loadConstants();
    const ids = ctx._edgeVoicesFor("zh-HK").map((v) => v.v);
    expect(ids).toContain("zh-HK-HiuMaanNeural");
    expect(ids).toContain("zh-HK-HiuGaaiNeural");
    expect(ids).toContain("zh-HK-WanLungNeural");
  });

  it('Norwegian maps to nb-NO (app code "no", edge_tts code "nb")', () => {
    const ctx = loadConstants();
    expect(ctx._edgeVoicesFor("no")[0].v).toMatch(/^nb-NO-/);
  });

  it('backend legacy "espeak-auto" is redirected to Edge neural, not espeak', () => {
    const src = fs.readFileSync(TTS, "utf8");
    const start = src.indexOf('if (voice === "espeak-auto"');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 420);
    expect(block).toContain("_edgeVoiceForLang");
    expect(block).toContain("_speakEdgeNeural");
  });

  it("SAPI / macOS say failure falls back to Edge neural for the language", () => {
    const src = fs.readFileSync(TTS, "utf8");
    // Was a textual count of `_edgeVoiceForLang(lang)` (>=3) — which only held
    // while each branch kept a private copy, i.e. it pinned the duplication.
    // The lookup now has ONE owner, so pin the wiring instead.
    expect((src.match(/return _edgeFallbackFor\(text, lang, speed\)/g) || []).length).toBe(2);
    const owner = src.match(/function _edgeFallbackFor\([\s\S]{0,300}?\n\}/)[0];
    expect(owner).toContain("_edgeVoiceForLang(lang)");
    expect(owner).toContain("_speakEdgeNeural(");
    expect((src.match(/const _ev[MW] = _edgeVoiceForLang\(lang\)/g) || []).length).toBe(0);
  });

  it("espeak-ng is no longer the fallback in either platform branch", () => {
    const src = fs.readFileSync(TTS, "utf8");
    expect(src.includes("FALLBACK: espeak-ng universal")).toBe(false);
  });
});
