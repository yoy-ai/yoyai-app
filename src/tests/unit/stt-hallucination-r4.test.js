/**
 * stt-hallucination-r4.test.js — regression tests for the 08Oct2026 round-4 fix.
 * Boss-reported UX bugs:
 *   1. Trailing "謝謝觀看" (variant never covered — only 感謝觀看 was)
 *   2. Literal "Foreign Language" transcript on bad reception
 *   3. Cantonese speech pasted as an ENGLISH TRANSLATION (langAlt retry
 *      forcing -l en on Chinese audio → Whisper hallucinates translation)
 *
 * Source-guard style: assert the REAL production file contains the guards,
 * then behaviourally test the extracted pattern list + helpers.
 */
const fs = require("fs");
const path = require("path");

// [f2201] C731-x retarget: _localSTT carved verbatim to stt-local-transcribe.js (40960B red-line campaign); pins read concatenated family source — byte-equivalent to pre-split handlers.
const HANDLER = path.resolve(__dirname, "../../ipc/tts-stt-utility-handlers.js");
const PART = path.resolve(__dirname, "../../ipc/stt-local-transcribe.js");
const src = fs.readFileSync(HANDLER, "utf8") + fs.readFileSync(PART, "utf8");
// [STT-r8 2026-11-07] patterns moved to the shared guard module — extract
// from THERE (single source of truth consumed by all STT paths).
const GUARD = path.resolve(__dirname, "../../runtime/sdk/stttts/stt-ghost-guard.js");
const guardSrc = fs.readFileSync(GUARD, "utf8");
// r8: every STT path must consume the shared module (anti-drift pin)
const SPEECH_TOOLS = path.resolve(__dirname, "../../tool-handlers/speech-tools.js");
const VIDEO_UND = path.resolve(__dirname, "../../runtime/video-understander.js");
const consumersSrc =
  fs.readFileSync(PART, "utf8") + fs.readFileSync(SPEECH_TOOLS, "utf8") + fs.readFileSync(VIDEO_UND, "utf8");

describe("STT hallucination round-4 (08Oct2026) — source guards", () => {
  test("P1: 謝謝觀看 + Foreign Language patterns live in the shared guard", () => {
    // [debt-clear 2026-11-13] r8 moved the pattern list to stt-ghost-guard.js;
    // the verbatim copy in stt-local-transcribe.js was dead code, now deleted.
    // [debt-clear 2026-11-13b] #1910 deleted the standalone 謝謝觀看|谢谢观看
    // line: it was a strict SUBSET of the r7 composable pattern, so this literal
    // pin was pinning a duplicate that no longer exists. Pin the families the OWNER
    // still carries; the behaviour describe below proves 謝謝觀看 is still caught.
    expect(guardSrc).toContain("謝謝");
    expect(guardSrc).toContain("觀看");
    expect(guardSrc.toLowerCase()).toContain("foreign");
  });

  test("P2: translation-guard helpers present (_isChineseLang, _asciiRatio)", () => {
    expect(src).toContain("_isChineseLang");
    expect(src).toContain("_asciiRatio");
  });

  test("P3: translation-hallucination guard wired into langAlt retry", () => {
    // [debt-clear 2026-11-13b] #1914 collapsed 21 patch-scar narratives and took
    // the "translation-hallucination guard" comment with it. A comment string is
    // not a mechanism — pin the guard expression that actually runs.
    expect(src).toContain("_asciiRatio(transcript) > 0.95");
    // [debt beat 2026-11-16] PR #3203 extracted the two inline guards into the single
    // owner _guardTranslation(langCode, altCode, transcript) — pin moved with it.
    expect(src).toContain("function _guardTranslation(langCode, altCode, transcript)");
    // [2026-11-29] Robustness re-anchor: the previous pin required the literal
    // `_guardTranslation(langCode,` on ONE line, so a formatter-safe multi-line call
    // (`_guardTranslation(\n langCode, …)`) read as "one call site" while the mechanism
    // was untouched. #4773 made exactly that edit and main went red with the guard still
    // present. The intent is "two call sites exist" (langAlt retry + auto third strike),
    // so count calls, not line shapes. Verified same commit: definition at :615 still
    // carries the `_asciiRatio(transcript) > 0.95` test and both calls (retry, auto) run
    // in that order — the behaviour pins below are unchanged.
    const callSites = (src.match(/(?<!function )_guardTranslation\(/g) || []).length;
    expect(callSites).toBe(2); // retry + auto call sites
  });

  test("P4: unbiased auto-detect third strike present", () => {
    // 2026-10-25: warm-server port (window PR #114) routes whisper calls
    // through _transcribeOnce (server-first, CLI fallback); the unbiased
    // auto-detect third strike now sits on that wrapper.
    expect(src).toContain('transcript = await _transcribeOnce("auto", null)');
  });

  test("P5: trailing boilerplate stripper lives in the shared guard", () => {
    // [debt-clear 2026-11-13] the verbatim copy here was dead code (r8);
    // the shared guard folds boilerplate stripping into TRAILING_GHOST_TAIL.
    expect(guardSrc).toMatch(/TRAILING_GHOST_TAIL/);
  });

  test("r8: all three STT paths consume the shared ghost guard", () => {
    // dictation IPC + mic/file STT + video whisper must all require it —
    // Boss 07Nov2026: ghosts recurred on the paths that never got r1-r7.
    const partSrc = fs.readFileSync(PART, "utf8");
    const stSrc = fs.readFileSync(SPEECH_TOOLS, "utf8");
    const vuSrc = fs.readFileSync(VIDEO_UND, "utf8");
    const REQ = /require\((["'])[^"']*stt-ghost-guard\1\)/;
    expect(REQ.test(partSrc)).toBe(true);
    expect(REQ.test(stSrc)).toBe(true);
    // p30 carve: video path wires through runtime/whisper-video-r8.js —
    // two-hop chain vu -> wv-r8 -> guard (same design r8 test pins).
    const WVR8 = fs.readFileSync(path.resolve(__dirname, "../../runtime/whisper-video-r8.js"), "utf8");
    expect(fs.readFileSync(VIDEO_UND, "utf8")).toContain("whisper-video-r8");
    expect(REQ.test(WVR8)).toBe(true);
  });
});

describe("STT hallucination round-4 — behaviour", () => {
  // Extract the real HALLUCINATION_PATTERNS array from production source.
  const m = guardSrc.match(/const GHOST_PATTERNS = \[([\s\S]*?)\n\];/);
  test("pattern array extracted from production file", () => {
    expect(m).not.toBeNull();
  });

  let patterns = [];
  try {
    patterns = m[1]
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, "").trim())
      .filter((l) => l.startsWith("/") && l.length > 2)
      .map((l) => eval(l.replace(/,+$/, "").trim())); // strip trailing comma first
  } catch (_) {
    patterns = [];
  }

  const isHallucinationFull = (txt) =>
    patterns.some((re) => {
      try {
        return re.test(txt);
      } catch (_) {
        return false;
      }
    });

  test("「謝謝觀看」 full-text is caught (round-4 variant)", () => {
    expect(isHallucinationFull("謝謝觀看")).toBe(true);
    expect(isHallucinationFull("谢谢观看！")).toBe(true);
    expect(isHallucinationFull("多謝收聽")).toBe(true);
  });

  test("「Foreign Language」 literal is caught", () => {
    expect(isHallucinationFull("Foreign Language")).toBe(true);
    expect(isHallucinationFull("[Foreign Language]")).toBe(true);
  });

  test("legitimate Cantonese praise is NOT caught by round-4 additions", () => {
    // A user genuinely saying thanks mid-sentence should survive round-3
    // patterns only when standalone — verify normal speech passes.
    expect(isHallucinationFull("今日天氣真好，我哋去咗海邊散步。")).toBe(false);
  });

  test("_asciiRatio logic: pure English > 0.95, Cantonese < 0.95", () => {
    const ratio = (t) => (t.match(/[\x20-\x7E]/g) || []).length / t.length;
    expect(ratio("Let me verify the relay config")).toBeGreaterThan(0.95);
    expect(ratio("唔該晒你今日幫我手")).toBeLessThan(0.95);
  });

  test("_isChineseLang logic: yue/zh prefixes match, en does not", () => {
    const isCN = (l) => /^(yue|zh)/i.test(String(l || ""));
    expect(isCN("yue")).toBe(true);
    expect(isCN("zh-HK")).toBe(true);
    expect(isCN("en-AU")).toBe(false);
  });
});
