/**
 * d40-tts-split-oversize.test.js — D40-F001 fail-first
 *
 * D40｜TTS 語音輸出 — target files per card booklet:
 *   src/renderer/js/tts-speak-functions.js
 *   src/renderer/js/tts-auto-speak.js
 *   src/renderer/js/tts-data-constants.js
 *   src/renderer/js/voice-picker.js
 *   src/voice/ (kokoro-worker.py piper_tts)
 * Acceptance dimensions named in the card: 模型缺失明確、語言/voice 對、失敗唔靜、
 * 長文不截斷.
 *
 * D40-F001 (P3): `_splitForSpeech` (src/renderer/js/enhancement-stt.js) claims
 * to keep every chunk small, because Web Speech silently DROPS utterances that
 * exceed ~200 chars on macOS/iOS:
 *
 *     const MAX = 200; // Web Speech drops text >200 chars on iOS/macOS
 *
 * The sentence-splitting loop only breaks a chunk when `current.length > 0`:
 *
 *     if ((current + s).length > MAX && current.length > 0) { push; current = s; }
 *     else                                                   { current += s; }
 *
 * When a SINGLE sentence already exceeds MAX — e.g. a CJK run-on that only
 * uses commas (，is NOT a sentence terminator in the split set `.!?。！？`),
 * Thai text, a long URL, or a long file path — `current` starts empty, so the
 * `current.length > 0` clause is FALSE and the whole sentence is appended
 * unsplit. The resulting chunk is > MAX and Web Speech silently drops it: the
 * user hears NOTHING (violates the function's own guarantee and the card's
 * 「長文不截斷」 acceptance dimension).
 *
 * This test EXTRACTS the real `_splitForSpeech` from the shipped source
 * (balanced-brace parser, so it survives any change inside the function body)
 * and asserts the invariant the comment promises: NO emitted chunk may exceed
 * the safe limit. It cannot pass against a stale copy.
 */

const fs = require("fs");
const path = require("path");
// describe/it/expect come from vitest globals (see vitest.config).

const SRC = path.resolve(
  __dirname,
  "../../renderer/js/enhancement-stt.js",
);
const source = fs.readFileSync(SRC, "utf8");

// ── Extract a `function NAME(...) { ... }` body by balancing braces ──────────
function extractFunction(src, name) {
  const sig = `function ${name}(`;
  const start = src.indexOf(sig);
  if (start < 0) throw new Error(`function ${name} not found in source`);
  const bodyStart = src.indexOf("{", start);
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

function loadSplitForSpeech() {
  const fnSrc = extractFunction(source, "_splitForSpeech");
  // eslint-disable-next-line no-eval
  const factory = new Function(`${fnSrc}; return _splitForSpeech;`);
  return factory();
}

describe("D40-F001 — _splitForSpeech must never emit a chunk over the safe limit", () => {
  let split;
  try {
    split = loadSplitForSpeech();
  } catch (e) {
    // surfaced as a failing test below rather than a hard crash
    split = null;
  }

  it("extracts the real _splitForSpeech from shipped source", () => {
    expect(typeof split).toBe("function");
  });

  it("CJK run-on (commas only, no sentence punctuation) yields all chunks <= MAX", () => {
    const MAX = 200;
    // 50 lead chars + 2 commas + 400 chars = 452 chars, ONE sentence to the splitter
    const text = "我".repeat(50) + "，".repeat(2) + "你".repeat(400);
    const chunks = split(text);
    const worst = Math.max(...chunks.map((c) => c.length));
    // The function's own comment promises chunks stay small because Web Speech
    // drops >200-char utterances. An oversize chunk here = silently dropped audio.
    expect(worst).toBeLessThanOrEqual(MAX);
  });

  it("a long unpunctuated token (URL/path) yields all chunks <= MAX", () => {
    const MAX = 200;
    const text =
      "https://example.com/" + "a/very/long/deeply/nested/path/".repeat(12) + "end";
    const chunks = split(text);
    const worst = Math.max(...chunks.map((c) => c.length));
    expect(worst).toBeLessThanOrEqual(MAX);
  });

  it("normal multi-sentence text still splits and never exceeds MAX", () => {
    const MAX = 200;
    const text = "Hello there. ".repeat(40).trim();
    const chunks = split(text);
    expect(chunks.length).toBeGreaterThan(1);
    const worst = Math.max(...chunks.map((c) => c.length));
    expect(worst).toBeLessThanOrEqual(MAX);
  });

  it("source guard: the splitter contains an oversize hard-split fallback", () => {
    // A fixed splitter must hard-split any residual chunk larger than MAX,
    // instead of relying solely on sentence boundaries.
    const fnSrc = extractFunction(source, "_splitForSpeech");
    // The fix hard-splits residual oversize chunks with a while-loop bounded by
    // MAX (or equivalent). Detect that oversize guard.
    const hasHardSplit = /while\s*\(\s*(?:rest|[A-Za-z_$][\w$]*)\.length\s*>\s*MAX\s*\)/.test(fnSrc);
    expect(hasHardSplit).toBe(true);
  });
});
