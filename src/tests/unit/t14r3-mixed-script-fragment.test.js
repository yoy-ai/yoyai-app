// [T14-R3 2026-11-29] Live re-run acceptance @e63d2d4b4 found the follow-up
// defect: #4763's guard only fires when sanitize returns COMPLETELY empty.
// A MIXED sentence (Cantonese + a Latin fragment like "T14") sanitizes to
// just "T14" under a pinned Latin lang — non-empty, so the guard stays off,
// and the utterance reads the 3-char fragment in an English voice (live
// probe: textHead="T14", lang=en-AU, voice=Karen) while 90% of the message
// is silently dropped.
//
// Fix pinned here: extend BOTH guards (tts-auto-speak.js _resolveTTSLang +
// tts-speak-functions.js speakText) with a DOMINANCE clause — when the
// pinned Latin lang can only deliver <25% of the message's non-whitespace
// content, the text's script wins (re-resolve via _detectScriptLang).
// "Hello 你好 world" (85% Latin) keeps the pinned lang — unchanged behavior.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const AUTO = path.join(ROOT, "src/renderer/js/tts-auto-speak.js");
const SPEAK = path.join(ROOT, "src/renderer/js/tts-speak-functions.js");
const LISTS = path.join(ROOT, "src/renderer/js/email-lang-lists.js");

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

const listsSrc = fs.readFileSync(LISTS, "utf8");
const lists = new Function("window", `${listsSrc}; return { _sanitizeTTSText, _TTS_LATIN_LANGS, stripForSpeech };`)({});

// The EXACT T14 verdict sentence shape (live probe fixture): ~90% CJK, one
// Latin fragment. Sanitizes to "T14" under a pinned Latin lang.
const T14_MIXED = "你好，呢段係 T14 語音測試。我哋而家讀出嚟，睇下把聲啱唔啱。";
const MOSTLY_LATIN = "Hello 你好 world"; // 85% Latin — must keep the pinned lang

function buildResolver(pinnedLang) {
  const autoSrc = fs.readFileSync(AUTO, "utf8");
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

describe("[T14-R3] mixed-script fragment read under a Latin pinned lang", () => {
  it("Cantonese-dominant sentence with a Latin fragment re-resolves to zh", () => {
    const resolve = buildResolver("en");
    const r = resolve(T14_MIXED);
    // Cantonese markers (哋/係/睇/唔/啱) → zh-HK, NOT the pinned "en".
    expect(String(r.savedLang)).toMatch(/^zh/);
  });

  it("re-resolved savedLang is a sanitize key that KEEPS the Cantonese text", () => {
    const resolve = buildResolver("en");
    const r = resolve(T14_MIXED);
    const kept = lists._sanitizeTTSText(T14_MIXED, String(r.savedLang));
    // The full sentence must survive — not just the "T14" fragment.
    expect(kept).toContain("你好");
    expect(kept).toContain("語音測試");
    expect(kept.replace(/\s+/g, "").length).toBeGreaterThan(20);
  });

  it("mostly-Latin mixed text still keeps the pinned lang (no over-trigger)", () => {
    const resolve = buildResolver("en");
    const r = resolve(MOSTLY_LATIN);
    expect(r.savedLang).toBe("en");
  });

  it("pure Cantonese still re-resolves (original #4763 behavior intact)", () => {
    const resolve = buildResolver("en");
    const r = resolve("我哋而家讀出嚟，睇下把聲啱唔啱。");
    expect(String(r.savedLang)).toMatch(/^zh/);
  });

  it("speakText guard carries the dominance clause before the silent drop", () => {
    const speakSrc = fs.readFileSync(SPEAK, "utf8");
    const fn = extractFunction(speakSrc, "speakText");
    // The Latin-lang guard must exist...
    expect(fn).toMatch(/_TTS_LATIN_LANGS\.has/);
    expect(fn).toMatch(/_detectScriptLang/);
    // ...compute what the pinned lang can actually deliver...
    expect(fn).toMatch(/_sanitizeTTSText\(text, ttsLang\)\.trim\(\)/);
    // ...and compare it against the full content (dominance ratio).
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
