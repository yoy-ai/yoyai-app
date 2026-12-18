/**
 * d40-native-tts-silent-failure.test.js — D40-F002 fail-first
 *
 * D40｜TTS 語音輸出 — target files per card booklet:
 *   src/renderer/js/tts-speak-functions.js
 *   src/renderer/js/tts-auto-speak.js
 *   src/renderer/js/tts-data-constants.js
 *   src/ipc-handlers/tts.js
 * Acceptance dimensions named in the card: 不自動偷開麥、停止後真正停、
 * 語言對映正確、資源釋放、失敗唔靜默 (a failure must not be silent).
 *
 * D40-F002 (P2): in `speakText` (src/renderer/js/tts-speak-functions.js) the
 * Route 0 native/Edge branch RESETS the guards and RETURNS when no chunk
 * produced audio:
 *
 *     if ((savedVoice?.startsWith("native::") || savedVoice?.startsWith("edge::")) && window.YOY?.invoke) {
 *       ...
 *       try { ...chunk loop, sets nativeOk=true only on r.success && r.audio... }
 *       catch(e) { /* fall through *​/ }
 *       _ttsPending = false;
 *       _ttsPlaying = false;
 *       return;               // <-- NOT a fall-through
 *     }
 *
 * OBSERVED: the `return;` exits `speakText` entirely. Route 1 (Kokoro),
 * Route 1.5 (Piper) and Route 2 (Web Speech) are never reached, and no
 * `showToast(...)` is emitted either. So a user who picked e.g.
 * `native::Sinji` / `edge::zh-HK-HiuMaanNeural` and whose macOS `say`
 * (or edge-tts) run fails gets TOTAL SILENCE — no audio, no error, no
 * fallback. The adjacent espeak branch (Route 0a, "espeak::") has the
 * IDENTICAL failure shape but does NOT return — it genuinely falls through
 * to the next engine — which shows the `return` here is inconsistent with
 * the file's own established contract, and violates the card's "失敗唔靜默".
 *
 * This test extracts the REAL Route 0 block from the shipped source by
 * brace-balancing and EXECUTES it inside an AsyncFunction with stubbed
 * globals, so it cannot pass against a stale copy:
 *   - failure case  → execution MUST reach the fall-through sentinel (RED now)
 *   - success case  → execution MUST still return early, never double-speak
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/renderer/js/tts-speak-functions.js");
const src = fs.readFileSync(SRC, "utf8");

// Extract the inner body of the `if ((savedVoice?.startsWith("native::") ...)` block.
function extractRoute0Block() {
  const at = src.indexOf('savedVoice?.startsWith("native::")');
  if (at < 0) throw new Error("Route 0 native/edge block not found");
  const lineStart = src.lastIndexOf("\n", at);
  const before = src.slice(lineStart + 1, at);
  if (!/^\s*if\s*\(/.test(before)) throw new Error("Route 0 is not an `if (` block");

  const parenOpen = src.indexOf("(", lineStart);
  let d = 0,
    condEnd = -1;
  for (let i = parenOpen; i < src.length; i++) {
    if (src[i] === "(") d++;
    else if (src[i] === ")") {
      d--;
      if (d === 0) {
        condEnd = i;
        break;
      }
    }
  }
  if (condEnd < 0) throw new Error("unbalanced Route 0 condition parens");

  const braceOpen = src.indexOf("{", condEnd);
  let b = 0,
    braceEnd = -1;
  for (let j = braceOpen; j < src.length; j++) {
    if (src[j] === "{") b++;
    else if (src[j] === "}") {
      b--;
      if (b === 0) {
        braceEnd = j;
        break;
      }
    }
  }
  if (braceEnd < 0) throw new Error("unbalanced Route 0 block braces");
  return src.slice(braceOpen + 1, braceEnd);
}

const BLOCK = extractRoute0Block();
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// Execute the real block. `out.reached` becomes true iff control flow reaches
// the statement AFTER the block (i.e. it fell through instead of returning).
async function runRoute0({ savedVoice, invokeResult }) {
  const out = { reached: false };
  const win = { YOY: { invoke: async () => invokeResult }, __YOY_TTS_BUS: { isCurrent: () => true } };
  class FakeAudio {
    play() {
      if (this.onended) this.onended();
      return Promise.resolve();
    }
    pause() {}
  }
  class FakeBlob {}
  const fakeURL = { createObjectURL: () => "blob:stub", revokeObjectURL: () => {} };
  const fn = new AsyncFunction(
    "savedVoice",
    "window",
    "_stChunks",
    "_ttsPending",
    "atob",
    "Blob",
    "URL",
    "Audio",
    "setTimeout",
    "_ttsDequeueNext",
    "out",
    "var _ttsPlaying = false;\n" +
      BLOCK +
      "\nout.reached = true;\nreturn out;",
  );
  await fn(
    savedVoice,
    win,
    ["Hello world"],
    true,
    () => "AAAA",
    FakeBlob,
    fakeURL,
    FakeAudio,
    () => 0,
    () => {},
    out,
  );
  return out.reached;
}

describe("D40-F002 — native::/edge:: failure must fall through, not silently return", () => {
  it("structural: the failure path after the Route 0 degrade catch is not a bare return", () => {
    // [re-anchor 2026-11-11 — hugo/test-debt-71] W1110-A108 (1179de242, landed via
    // #1698 sweep 55dbee965) replaced the original silent
    // `catch (e) { /* fall through */ }` with an on-vocabulary sentinel comment
    // (D40-F001 degrade note). Functionality unchanged — all behavioural tests
    // below pass against HEAD. Anchor moved from the retired silent marker to
    // the HEAD winner exact string; NOT loosened — the sentinel comment itself
    // is still required, so stripping it re-arms this guard.
    const tail = BLOCK.split(/catch\s*\(e\)\s*\{\s*\/\*\s*expected:\s*native::\/edge::\s*degrade[^*]*\*\/\s*\}/)[1];
    if (tail === undefined) throw new Error("Route 0 degrade catch (D40-F001 sentinel) not found — re-anchor required");
    expect(tail.trim()).not.toMatch(/^_ttsPending\s*=\s*false/);
    expect(tail.trim()).not.toMatch(/^return\s*;/);
  });

  it("behavioural: a failed native voice falls through to the next engine (no silent death)", async () => {
    // tts:native-speak returns failure for every chunk → nativeOk stays false
    const reached = await runRoute0({ savedVoice: "native::Ghost", invokeResult: { success: false } });
    expect(reached).toBe(true);
  });

  it("behavioural: a failed edge:: neural voice also falls through", async () => {
    const reached = await runRoute0({
      savedVoice: "edge::zh-HK-HiuMaanNeural",
      invokeResult: { success: false, error: "edge-tts failed" },
    });
    expect(reached).toBe(true);
  });

  it("regression guard: a SUCCESSFUL native voice still returns early (never double-speaks)", async () => {
    const reached = await runRoute0({
      savedVoice: "native::Samantha",
      invokeResult: { success: true, audio: "QUJD", engine: "say" },
    });
    expect(reached).toBe(false);
  });
});
