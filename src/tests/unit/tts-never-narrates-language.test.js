// [2026-11-29 Boss] "假如佢哋講亞洲 language 佢就不斷 foreign language foreign language …
// 非常之煩 … 寧願唔講好過講" — the user-facing requirement is: when the selected
// voice cannot deliver the message, read-aloud must go SILENT or speak the right
// language. It must never narrate a meta-phrase about the language.
//
// Why this needs a pin rather than a comment: the behaviour today is correct by
// construction (sanitize → empty → zero chunks → zero utterances), but nothing
// stops a future edit from "helpfully" speaking a placeholder like "Foreign
// language detected" or "Voice not available for this language". That would
// reintroduce exactly the annoyance Boss asked us to kill, and no existing test
// would catch it.
//
// What is pinned here:
//   1. NO TTS production file contains a language-meta phrase as a literal that
//      could reach speechSynthesis.
//   2. The read-aloud path derives its speech text from _sanitizeTTSText and
//      does not substitute a placeholder when the result is empty.
//   3. The STT ghost guard still strips the Whisper "Foreign Language" artifact
//      (the origin of the original repetition) — removal of that guard would be
//      a silent regression of the same user complaint.
//
// This is a source-level pin on purpose: these are renderer files without
// module exports, and the guarantee is about what code may exist, not about a
// function's return value.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const RD = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const TTS_FILES = ["src/renderer/js/tts-auto-speak.js", "src/renderer/js/tts-speak-functions.js"].filter((p) =>
  fs.existsSync(path.join(ROOT, p)),
);

// Phrases that must never be SPOKEN. Listed as regexes over string literals only,
// so comments and log lines (which the user never hears) do not trip the pin.
const FORBIDDEN_SPEECH = [
  /["'`][^"'`]*foreign[\s-]?language[^"'`]*["'`]/i,
  /["'`][^"'`]*language not supported[^"'`]*["'`]/i,
  /["'`][^"'`]*unsupported language[^"'`]*["'`]/i,
  /["'`][^"'`]*voice not available[^"'`]*["'`]/i,
];

describe("read-aloud never narrates the language (Boss 2026-11-29)", () => {
  it("P1: no TTS file carries a speakable language-meta phrase", () => {
    const offenders = [];
    for (const f of TTS_FILES) {
      const src = RD(f);
      // strip comments so prose mentioning the problem does not fail the pin
      const code = src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const re of FORBIDDEN_SPEECH) {
        const m = code.match(re);
        if (m) offenders.push(`${f}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("P2: the speech text comes from the sanitizer, with no placeholder fallback", () => {
    const src = RD("src/renderer/js/tts-auto-speak.js");
    // the sanitize call must exist and feed the chunker
    expect(src).toContain("_sanitizeTTSText(stripForSpeech(text), savedLang)");
    expect(src).toMatch(/_msgChunks\s*=\s*_splitForSpeech\(text\)/);
    // and nothing between them may swap in a substitute string when text is empty
    const between = src.slice(
      src.indexOf("_sanitizeTTSText(stripForSpeech(text), savedLang)"),
      src.indexOf("_msgChunks = _splitForSpeech(text)"),
    );
    expect(between).not.toMatch(/\?\s*["'`][^"'`]+["'`]\s*:/); // no ternary placeholder
    expect(between).not.toMatch(/text\s*=\s*["'`][^"'`]*["'`]\s*;/); // no reassignment to a literal
  });

  it("P3: an empty message yields zero utterances (silent, never a stand-in phrase)", () => {
    const src = RD("src/renderer/js/tts-auto-speak.js");
    const start = src.indexOf("async function _speakChunksWS(");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, start + 4000);
    // the utterance is created only inside the per-chunk loop
    const uttIdx = body.indexOf("new SpeechSynthesisUtterance");
    const loopIdx = body.indexOf("for (const");
    expect(loopIdx).toBeGreaterThan(-1);
    expect(uttIdx).toBeGreaterThan(loopIdx);
  });

  it("P4: the STT ghost guard still strips the Whisper 'Foreign Language' artifact", () => {
    const src = RD("src/runtime/sdk/stttts/stt-ghost-guard.js");
    expect(src).toMatch(/foreign\[\\s\\-\]\?language/i);
  });
});
