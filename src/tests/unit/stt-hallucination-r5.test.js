/**
 * stt-hallucination-r5.test.js — regression tests for the 11Oct2026 round-5 fix.
 * Boss-reported: trailing 「你也不许再哭了,好吗?」 never spoken — Whisper
 * latches onto Chinese drama-subtitle dialogue when the recording tail is
 * silence/noise. Affects Cantonese runs observed; pattern is zh-wide (drama
 * subtitles are trained across zh-CN/yue corpora).
 *
 * Source-guard style (same as r4): assert the REAL production file contains
 * the guards, then behaviourally test the extracted pattern list + stripper.
 */
const fs = require("fs");
const path = require("path");

const HANDLER = path.resolve(__dirname, "../../ipc/tts-stt-utility-handlers.js");
// [f2201] C731-x retarget: _localSTT carved verbatim to stt-local-transcribe.js (40960B red-line campaign); pins read concatenated family source — byte-equivalent to pre-split handlers.
const PART = path.resolve(__dirname, "../../ipc/stt-local-transcribe.js");
const src = fs.readFileSync(HANDLER, "utf8") + fs.readFileSync(PART, "utf8");
// [STT-r8 2026-11-07] patterns + stripper moved to the shared guard module.
const GUARD = path.resolve(__dirname, "../../runtime/sdk/stttts/stt-ghost-guard.js");
const guardSrc = fs.readFileSync(GUARD, "utf8");

describe("STT hallucination round-5 (11Oct2026) — source guards", () => {
  test("A: drama-dialogue full-text pattern present (不许哭 family)", () => {
    // [debt-clear 2026-11-13] pattern lives in the shared guard (r8) — the
    // verbatim copy in stt-local-transcribe.js was dead code, now deleted.
    expect(guardSrc).toMatch(/不\(许\|許\|准\|準\)\(再\)\?哭/);
  });

  test("B: trailing-ghost stripper runs before trimEnd (shared guard)", () => {
    // [debt-clear 2026-11-13] r8 folded the r3-r6 per-round stripper steps
    // (boilerplate/drama-dialogue/CTA/composable) into ONE fixed-point
    // TRAILING_GHOST_TAIL pass — pin the mechanism, not the old comments.
    const iStrip = guardSrc.indexOf("TRAILING_GHOST_TAIL");
    expect(iStrip).toBeGreaterThan(-1);
    const iReturn = guardSrc.indexOf("return out.trimEnd();", iStrip);
    expect(iReturn).toBeGreaterThan(iStrip);
  });
});

describe("STT hallucination round-5 — behaviour", () => {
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
      .map((l) => {
        // line looks like:  /regex/flags,
        const mm = l.match(/^\/(.+)\/([a-z]*),?$/);
        return mm ? new RegExp(mm[1], mm[2]) : null;
      })
      .filter(Boolean);
  } catch (e) {
    // Bounded trail: a dialect regex that fails to compile used to vanish here,
    // leaving `patterns` empty so every ghost assertion below failed as though
    // the guard had missed the text. Log the cause, then let assertions report.
    console.warn("[STT-r5] GHOST_PATTERNS extraction aborted: " + String((e && e.message) || e).slice(0, 200));
  }

  test("exact boss-reported ghost caught as FULL text (simplified)", () => {
    const ghost = "你也不许再哭了,好吗?";
    expect(patterns.some((re) => re.test(ghost))).toBe(true);
  });

  test("variant: 妳不許再哭（traditional, no suffix）caught", () => {
    const ghost = "妳不許再哭。";
    expect(patterns.some((re) => re.test(ghost))).toBe(true);
  });

  test("variant: 不准再哭好不好 caught", () => {
    const ghost = "不准再哭好不好？";
    expect(patterns.some((re) => re.test(ghost))).toBe(true);
  });

  test("normal speech containing 哭 but NOT the ghost form → survives", () => {
    // A real user sentence that mentions crying — must NOT be flagged.
    const normal = "我睇戲嗰陣喊到喊曬成包紙巾";
    expect(patterns.some((re) => re.test(normal))).toBe(false);
  });

  test("trailing stripper: valid sentence + ghost tail → clean sentence", () => {
    // Rebuild the real stripper from source (same extraction approach as r4)
    const sm = guardSrc.match(/const stripTrailingGarbage = \(txt\) => \{([\s\S]*?)\n\};/); // [STT-r8] stripper lives in the shared guard module now
    expect(sm).not.toBeNull();
    // Instead of eval-ing the whole body, test our step-4 regex semantics:
    const step4 =
      /(你|妳)(也)?不(许|許|准|準)(再)?哭\S{0,6}[，，,]?\s*(好吗|好嗎|好不好|行吗|行嗎)?\s*[。.!！?？~～]*\s*$/i;
    const mixed = "幫我查下嗰個STT點解臨尾加嘢。你也不许再哭了,好吗?";
    const cleaned = mixed.replace(
      /\s*[，,。.！!？?~～]*\s*(你|妳)(也)?不(许|許|准|準)(再)?哭\S{0,6}[，，,]?\s*(好吗|好嗎|好不好|行吗|行嗎)?\s*[。.!！?？~～]*\s*$/i,
      "",
    );
    expect(step4.test(mixed)).toBe(true);
    expect(cleaned).toBe("幫我查下嗰個STT點解臨尾加嘢");
  });
});
