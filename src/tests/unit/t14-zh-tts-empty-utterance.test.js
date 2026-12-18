// [T14 2026-11-29] Read-aloud on a Chinese reply produced an EMPTY utterance
// with an English voice (live probe: utt text='' + lang=en-AU + voice=Karen):
// langPrimary=en (any Latin lang) + pure-CJK text → _sanitizeTTSText strips
// every character → speechSynthesis utters "".
//
// Root cause (two sites, same shape):
//   1. tts-auto-speak.js _resolveTTSLang: a pinned (non-"auto") saved lang is
//      used verbatim; the text's script is never consulted. detectLanguage()
//      cannot help — its first line returns the pinned ttsLanguage global.
//   2. tts-speak-functions.js speakText: ttsLang = langPrimary verbatim, then
//      `if (!text) return;` silently drops the whole auto-speak turn.
//
// Fix pinned here: when the resolved lang is Latin (per _TTS_LATIN_LANGS) AND
// the text sanitizes to whitespace, re-resolve the lang from the text's
// SCRIPT (probes factored into _detectScriptLang) and recompute. Non-Latin
// saved langs keep current behavior. Latin text under Latin langs: unchanged.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const AUTO = path.join(ROOT, "src/renderer/js/tts-auto-speak.js");
const SPEAK = path.join(ROOT, "src/renderer/js/tts-speak-functions.js");
const LISTS = path.join(ROOT, "src/renderer/js/email-lang-lists.js");

/** Pull a top-level `function name(...) { ... }` body out by brace matching. */
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`${name} not found — fix not applied?`);
  const bodyStart = src.indexOf("{", start);
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces for ${name}`);
}

// email-lang-lists.js is a plain renderer script: its top-level consts are
// file-local, so eval it once and export the three pieces both sites need.
const listsSrc = fs.readFileSync(LISTS, "utf8");
const lists = new Function("window", `${listsSrc}; return { _sanitizeTTSText, _TTS_LATIN_LANGS, stripForSpeech };`)({});

const ZH = "今日天氣好好，我哋一齊去海邊散步，然後食一餐豐富嘅晚餐。";
const EN = "The quick brown fox jumps over the lazy dog.";
const MIXED = "Hello 你好 world"; // Latin content survives sanitize → no re-resolve

/** Build _resolveTTSLang with its cross-file deps injected. savedLang pins the
 *  localStorage fallback (no DOM in unit env → dropdowns read as null). */
function buildResolver(pinnedLang) {
  const autoSrc = fs.readFileSync(AUTO, "utf8");
  // Throws (test RED) until the fix factors the probes out of detectLanguage.
  const scriptProbe = extractFunction(autoSrc, "_detectScriptLang");
  const detect = extractFunction(autoSrc, "detectLanguage");
  const resolver = extractFunction(autoSrc, "_resolveTTSLang");
  const fakeDoc = { getElementById: () => null };
  const fakeLS = { getItem: (k) => (k === "tts-language" ? pinnedLang : null) };
  return new Function(
    "document",
    "localStorage",
    "ttsLanguage",
    "_WS_BCP47",
    "_TTS_LATIN_LANGS",
    "_sanitizeTTSText",
    "stripForSpeech",
    `${scriptProbe}\n${detect}\n${resolver}\nreturn _resolveTTSLang;`,
  )(fakeDoc, fakeLS, "auto", {}, lists._TTS_LATIN_LANGS, lists._sanitizeTTSText, lists.stripForSpeech);
}

describe("[T14] zh read-aloud: empty utterance under a Latin pinned lang", () => {
  it("_resolveTTSLang re-resolves a Latin saved lang from the text's script", () => {
    const resolve = buildResolver("en");
    const r = resolve(ZH);
    // The re-resolved script lang (Cantonese markers 哋/一齊/嘅 → zh-HK).
    expect(String(r.savedLang)).toMatch(/^zh/);
    expect(String(r.wsLang)).toMatch(/^zh/);
    // Downstream sanitize key is the RETURNED savedLang — the utterance text
    // must survive _sanitizeTTSText (the live probe measured it stripped to "").
    const spoken = lists._sanitizeTTSText(lists.stripForSpeech(ZH), r.savedLang);
    expect(spoken.trim().length).toBeGreaterThan(0);
  });

  it("Latin text under a Latin lang is unchanged (no re-resolve)", () => {
    const resolve = buildResolver("en");
    const r = resolve(EN);
    expect(r.savedLang).toBe("en");
    const spoken = lists._sanitizeTTSText(lists.stripForSpeech(EN), r.savedLang);
    expect(spoken.trim().length).toBeGreaterThan(0);
  });

  it("Mixed text with surviving Latin content keeps the pinned lang", () => {
    const resolve = buildResolver("en");
    const r = resolve(MIXED);
    // "Hello" survives sanitize → guard must NOT fire → current behavior kept.
    expect(r.savedLang).toBe("en");
  });

  it("Non-Latin saved langs are untouched (sanitize keeps everything)", () => {
    const resolve = buildResolver("zh-HK");
    const r = resolve(ZH);
    expect(r.savedLang).toBe("zh-HK");
    expect(r.langLow).toBe("zh-hk");
  });

  it('"auto" still routes through detectLanguage (probe path intact)', () => {
    const resolve = buildResolver("auto");
    const r = resolve(ZH);
    expect(String(r.savedLang)).toMatch(/^zh/);
  });

  it("speakText mirrors the script re-resolve guard (auto-speak path)", () => {
    const speakSrc = fs.readFileSync(SPEAK, "utf8");
    const fn = extractFunction(speakSrc, "speakText");
    // The guard must exist inside speakText itself, before the early return.
    expect(fn).toMatch(/_TTS_LATIN_LANGS\.has/);
    expect(fn).toMatch(/_detectScriptLang/);
    // [T14-R3 2026-11-29 declared re-pin] Guard shape moved from the
    // empty-string check to the DOMINANCE ratio: a pinned Latin lang only
    // wins when it delivers >= 25% of the content. The "" case is dominance
    // 0 — subsumed by < 0.25, not removed. Teeth preserved and extended.
    expect(fn).toMatch(/_sanitizeTTSText\(text, ttsLang\)\.trim\(\)/);
    expect(fn).toMatch(/0\.25/);
    // Re-resolve must happen BEFORE the sanitize-driven `if (!text) return;`
    // silent drop (the second one — the first is the empty-INPUT guard).
    const guardIdx = fn.indexOf("_TTS_LATIN_LANGS.has");
    const dropIdx = fn.indexOf("if (!text) return;", fn.indexOf("_sanitizeTTSText(text, ttsLang)"));
    expect(guardIdx).toBeGreaterThan(-1);
    expect(dropIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(dropIdx);
  });
});
