/**
 * d39-stt-third-strike-hallucination.test.js — D39-F001 fail-first
 *
 * D39｜STT 語音輸入 — target files per card booklet:
 *   src/renderer/js/speech-to-text.js
 *   src/renderer/js/enhancement-stt.js
 *   src/runtime/whisper-model-manager.js
 *   src/ipc/tts-stt-utility-handlers.js
 * Acceptance dimensions named in the card: 不吐字幕 boilerplate、不吐錯語言翻譯、
 * 模型缺失明確、收音差誠實.
 *
 * D39-F001 (P2): the "third strike" auto-detect recovery pass is gated on the
 * WRONG predicate. In `_localSTT` (src/ipc/tts-stt-utility-handlers.js) the
 * gate read:
 *
 *     if (!transcript && langCode !== "auto") {
 *       transcript = await _runWhisper("auto", null);
 *       ...
 *     }
 *
 * A hallucination is a NON-EMPTY STRING (e.g. "謝謝觀看"), so `!transcript`
 * is FALSE. Therefore, whenever the biased run(s) return boilerplate — which
 * is precisely the bad-reception case this pass was written to recover — the
 * unbiased `-l auto` run is SKIPPED. Execution falls through to the final
 * `if (_isHallucination(transcript)) transcript = "";` and the user gets an
 * empty transcript with no recovery attempt, despite the in-code comment
 * stating auto "usually recovers clean Cantonese when the biased runs choked".
 *
 * Two concrete unreachable paths:
 *   (a) no secondary language configured (langAlt falsy): primary returns
 *       boilerplate → alt block skipped → gate sees truthy transcript → auto
 *       never runs → final guard blanks → returns "".
 *   (b) langAlt set but the alt run also returns a non-ASCII hallucination
 *       (e.g. alt=zh) → translation guard doesn't blank → gate sees truthy
 *       transcript → auto never runs → final guard blanks → returns "".
 *
 * Fix (applied): the gate must also fire when the current transcript is a
 * hallucination:
 *     if ((!transcript || _isHallucination(transcript)) && langCode !== "auto")
 *
 * This test EXTRACTS the actual gate predicate from the shipped source
 * (balanced-paren parser, so it survives the added `_isHallucination(transcript)`
 * nesting) and EVALUATES it, proving RED on the old predicate and GREEN on the
 * fixed one — it cannot pass on a stale copy.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/ipc/tts-stt-utility-handlers.js");
// [f2201] C731-x retarget: _localSTT carved verbatim to stt-local-transcribe.js (40960B red-line campaign); pins read concatenated family source — byte-equivalent to pre-split handlers.
const PART = path.join(REPO, "src/ipc/stt-local-transcribe.js");
const src = fs.readFileSync(SRC, "utf8") + fs.readFileSync(PART, "utf8");

// Mirror the production _isHallucination predicate (the subset that matters
// here: subtitle boilerplate is a whole-string hallucination → non-empty).
const isHallucination = (t) =>
  !!t && /謝謝觀看|谢谢观看|thank you for watching|字幕\s*由|foreign[\s-]?language/i.test(t);

// Extract the third-strike gate predicate by walking up from the auto-pass
// line to its `if (...)` guard and balancing parentheses on that line.
function extractGatePredicate() {
  const lines = src.split("\n");
  const idx = lines.findIndex((l) => /transcript\s*=\s*await\s+(?:_transcribeOnce|_runWhisper)\(\s*"auto"/.test(l));
  if (idx < 0) throw new Error("auto-pass line not found in tts-stt-utility-handlers.js");
  for (let i = idx - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t || t.startsWith("//")) continue;
    const m = t.match(/^if\s*\(/);
    if (!m) break;
    const open = t.indexOf("(");
    let depth = 0;
    for (let j = open; j < t.length; j++) {
      if (t[j] === "(") depth++;
      else if (t[j] === ")") {
        depth--;
        if (depth === 0) return t.slice(open + 1, j);
      }
    }
    throw new Error("unbalanced parentheses in third-strike guard");
  }
  throw new Error("third-strike gate not found in tts-stt-utility-handlers.js");
}

function evalGate(predicate, transcript, langCode) {
  // Bind the identifiers the extracted predicate references, so `eval` runs
  // the real production expression verbatim.
  const _isHallucination = isHallucination; // eslint-disable-line no-unused-vars
  // eslint-disable-next-line no-eval
  return eval(predicate);
}

describe("D39-F001 — third-strike auto pass must fire on hallucination, not only empty", () => {
  it("source gate predicate references the hallucination check", () => {
    expect(extractGatePredicate()).toContain("_isHallucination");
  });

  it("behavioural: a non-empty hallucination triggers the auto pass", () => {
    const predicate = extractGatePredicate();
    // bad reception → biased run returned pure boilerplate (non-empty!)
    expect(evalGate(predicate, "謝謝觀看", "zh")).toBe(true);
    expect(evalGate(predicate, "Thank you for watching", "en")).toBe(true);
  });

  it("behavioural: clean transcript does NOT trigger a redundant auto pass", () => {
    const predicate = extractGatePredicate();
    expect(evalGate(predicate, "你哋幫我 check 下呢個 API", "zh")).toBe(false);
  });

  it("behavioural: empty transcript still triggers the auto pass", () => {
    const predicate = extractGatePredicate();
    expect(evalGate(predicate, "", "zh")).toBe(true);
  });

  it("behavioural: langCode==='auto' never re-enters (no infinite loop)", () => {
    const predicate = extractGatePredicate();
    expect(evalGate(predicate, "", "auto")).toBe(false);
    expect(evalGate(predicate, "謝謝觀看", "auto")).toBe(false);
  });

  it("sanity: the extracted predicate is the third-strike gate (contains langCode!=='auto')", () => {
    expect(extractGatePredicate()).toContain('langCode !== "auto"');
  });
});
