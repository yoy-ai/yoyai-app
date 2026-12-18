/**
 * p25-u04-dictation-sanitizer.test.js — dictated command-word junk + newline
 * spam + round-6 ghosts (Boss pain point #4, 2026-11-05 directive).
 *
 * House style (same as stt-hallucination-r4/r5): source-guard the REAL
 * production file contains the guards, then extract the REAL constants +
 * functions from src/ipc/tts-stt-utility-handlers.js and behaviour-test them
 * (no reimplementation drift).
 */
const fs = require("fs");
const path = require("path");

// [f2201] C731-x retarget: _localSTT carved verbatim to stt-local-transcribe.js (40960B red-line campaign); pins read concatenated family source — byte-equivalent to pre-split handlers.
const HANDLER = path.resolve(__dirname, "../../ipc/tts-stt-utility-handlers.js");
const PART = path.resolve(__dirname, "../../ipc/stt-local-transcribe.js");
const src = fs.readFileSync(HANDLER, "utf8") + fs.readFileSync(PART, "utf8");
// [debt-clear 2026-11-13] ghost patterns live in the shared guard (r8) — G3 pins read from there.
const GUARD = path.resolve(__dirname, "../../runtime/sdk/stttts/stt-ghost-guard.js");
const guardSrc = fs.readFileSync(GUARD, "utf8");

describe("p25-U04 — source guards (production file contains the fix)", () => {
  test("G1: dictation normaliser + newline-collapse functions present", () => {
    expect(src).toContain("_normalizeDictationCommands");
    expect(src).toContain("_collapseNewlineSpam");
    expect(src).toContain("_DICT_CJK");
    expect(src).toContain("_DICT_EN_MAP");
  });

  test("G2: pipeline hook wires both sanitisers after _stripTrailingGarbage", () => {
    const iStrip = src.indexOf("transcript = _stripTrailingGarbage(transcript).trim();");
    const iHook = src.indexOf("transcript = _normalizeDictationCommands(transcript);");
    const iCollapse = src.indexOf("transcript = _collapseNewlineSpam(transcript).trim();");
    expect(iStrip).toBeGreaterThan(-1);
    expect(iHook).toBeGreaterThan(iStrip);
    expect(iCollapse).toBeGreaterThan(iHook);
  });

  // [2026-11-15 RETIRED] G3 used to match the four ghost families as source TEXT
  // in stt-ghost-guard.js. R1 below already proves the same four families against
  // the REAL exported GHOST_PATTERNS objects, so G3 was a duplicate with a textual
  // coupling that broke as soon as the patterns moved into the array. The invariant
  // keeps its owner (R1) — see the DELETED note in this PR.

  test("G4: _DICT_CJK covers both traditional AND simplified (DNA lesson 02Nov2026)", () => {
    expect(src).toMatch(/句號\|句号/);
    expect(src).toMatch(/問號\|问号/);
    expect(src).toMatch(/換行\|换行\|新一行/);
  });
});

describe("p25-U04 — behaviour (real functions extracted from production)", () => {
  // Extract the self-contained chunk: _DICT_CJK … _collapseNewlineSpam end.
  const start = src.search(/const _DICT_CJK = \[/); // [2026-11-07] indent-agnostic (family carve re-indented)
  const end = src.search(
    /(?:\/\/ FIX \(08Oct2026\): helpers for the translation-hallucination guard below\.|\/\/ Translation-hallucination check helpers: _isChineseLang)/,
  ); // indent-agnostic
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const chunk = src.slice(start, end);
  const mod = new Function(chunk + "; return { _normalizeDictationCommands, _collapseNewlineSpam };")();
  const norm = mod._normalizeDictationCommands;
  const collapse = mod._collapseNewlineSpam;

  // [C763 2026-11-07 retarget] #1306 (2f15b2d04) refactored the inline
  // _stripTrailingGarbage into a shared module: src/runtime/sdk/stttts/stt-ghost-guard.js
  // (exported as stripTrailingGarbage, aliased locally in stt-local-transcribe.js L362 as
  // _stripTrailingGarbage = _stripTrailingGarbageShared). Old textual slice died on the
  // alias — require the REAL exported function instead (zero reimplementation drift,
  // same house intent: test production bytes, not a copy).
  const strip = require("../../runtime/sdk/stttts/stt-ghost-guard").stripTrailingGarbage;

  test("chunk extracted cleanly (functions are functions)", () => {
    expect(typeof norm).toBe("function");
    expect(typeof collapse).toBe("function");
    expect(typeof strip).toBe("function");
  });

  // ── English dictated punctuation ─────────────────────────────────────
  test("E1: 'buy milk comma eggs full stop' → 'buy milk, eggs.'", () => {
    expect(norm("buy milk comma eggs full stop")).toBe("buy milk, eggs.");
  });

  test("E2: 'hello new line world' → newline inserted", () => {
    expect(norm("hello new line world")).toBe("hello\nworld");
  });

  test("E3: standalone 'full stop' line dropped entirely", () => {
    expect(norm("full stop").trim()).toBe("");
  });

  test("E4: trailing '…done comma' converts", () => {
    expect(norm("first point comma")).toBe("first point,");
  });

  test("E5: 'are you sure question mark' → '?'", () => {
    expect(norm("are you sure question mark")).toBe("are you sure?");
  });

  // ── Prose protection (never mangle real speech) ──────────────────────
  test("P1: 'The waiting period is long' survives (period in prose)", () => {
    expect(norm("The waiting period is long")).toBe("The waiting period is long");
  });

  test("P2: 'please stop' survives mid-sentence (stop excluded from B4)", () => {
    expect(norm("please stop the music")).toBe("please stop the music");
  });

  test("P3: 'colon' as real anatomy word is boundary-only — leading 'colon' drop is B2-safe for newline only", () => {
    // 'colon' IS in B4 (isolated token); with surrounding words it stays prose
    expect(norm("the colon is an organ")).toBe("the colon is an organ");
  });

  // ── CJK command words (convert anywhere — never prose) ───────────────
  test("C1: 幫我買嘢句號 → 。", () => {
    expect(norm("幫我買嘢句號")).toBe("幫我買嘢。");
  });

  test("C2: 點呀逗號好嗎問號 → ，…？", () => {
    expect(norm("點呀逗號好嗎問號")).toBe("點呀，好嗎？");
  });

  test("C3: simplified 換行 converts too", () => {
    expect(norm("第一行换行第二行")).toBe("第一行\n第二行");
  });

  test("C4: 會議記錄如下冒號 → ：", () => {
    expect(norm("會議記錄如下冒號")).toBe("會議記錄如下：");
  });

  // ── Newline/punct spam collapse ──────────────────────────────────────
  test("N1: 4 newlines collapse to 1", () => {
    expect(collapse("hello\n\n\n\nworld")).toBe("hello\nworld");
  });

  test("N2: punctuation-only line dropped", () => {
    expect(collapse("hello\n.\nworld")).toBe("hello\nworld");
  });

  test("N3: trailing punct run capped/stripped", () => {
    const out = collapse("done....");
    expect(out).toBe("done");
  });

  test("N4: CRLF normalised", () => {
    expect(collapse("a\r\n\r\n\r\nb")).toBe("a\nb");
  });

  // ── Round-6 ghosts (收看/聆聽 families) ──────────────────────────────
  // [C763 2026-11-07 retarget] #1306 moved the live pattern family into
  // GHOST_PATTERNS in stt-ghost-guard.js (destructured at stt-local-transcribe.js
  // L293 as GHOST_PATTERNS: HALLUCINATION_PATTERNS). Testing the REAL exported
  // RegExp objects beats re-parsing source text — zero textual coupling.
  test("R1: full-text 謝謝收看 family present in GHOST_PATTERNS (stt-ghost-guard)", () => {
    const { GHOST_PATTERNS } = require("../../runtime/sdk/stttts/stt-ghost-guard");
    expect(Array.isArray(GHOST_PATTERNS)).toBe(true);
    expect(GHOST_PATTERNS.some((re) => re.test("謝謝收看"))).toBe(true);
    expect(GHOST_PATTERNS.some((re) => re.test("感谢聆听"))).toBe(true);
    expect(GHOST_PATTERNS.some((re) => re.test("订阅频道"))).toBe(true);
    expect(GHOST_PATTERNS.some((re) => re.test("下集再见"))).toBe(true);
  });

  test("R2: trailing stripper cleans valid sentence + 謝謝收看 tail", () => {
    expect(strip("幫我查下嗰個問題。謝謝收看")).toBe("幫我查下嗰個問題");
  });

  test("R3: trailing stripper cleans 感謝聆聽 tail (simplified too)", () => {
    expect(strip("會開完，散水。感谢聆听")).toBe("會開完，散水");
  });

  // ── Pipeline order sanity: stripper → commands → collapse ────────────
  test("O1: full pipeline on junk-heavy transcript", () => {
    let t = "幫手買嘢句號apple comma orange full stop\n\n\n.\n謝謝收看";
    t = strip(t);
    t = norm(t);
    t = collapse(t).trim();
    expect(t).toBe("幫手買嘢。apple, orange.");
  });
});
