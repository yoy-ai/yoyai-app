/**
 * d40-espeak-fallback-dead.test.js — debt-queue row "tts-auto-speak 2.0" fail-first
 *
 * LATENT BUG (filed 2026-11-18 beat 23:50; PR#3922 deliberately preserved it
 * verbatim — relocation PRs must not fix behaviour):
 *   In _speakNativeFallback (src/renderer/js/tts-auto-speak.js) `normLang` is
 *   declared with `const` INSIDE the first try{} block, but the espeak-ng
 *   fallback branch (the second try{}, reached when no OS/Web Speech voice
 *   matches the language) references it:
 *
 *       lang: normLang,   // <-- ReferenceError: normLang is not defined
 *
 *   The ReferenceError fires while evaluating the invoke() argument object,
 *   lands in the branch's OWN catch, which only console.warn's — so the
 *   last-resort offline engine (espeak-ng, 142 languages; gap languages
 *   yue/af/az/et/uz/fil that ship NO macOS/Windows voice) can NEVER run.
 *   Users in those languages get total silence. This is the D40 card's
 *   失敗唔靜默 (a failure must not be silent) violation class.
 *
 * The row's contract: fix ONLY in a dedicated behaviour PR carrying a red
 * test that proves the espeak path runs. This is that test. Like its sibling
 * d40-native-tts-silent-failure.test.js, it extracts the REAL function from
 * the shipped source by brace-balancing and EXECUTES it with stubbed
 * globals, so it cannot pass against a stale copy:
 *   - RED (bug present): espeak invoke never fires, warn "espeak-ng fallback
 *     error" fires, function returns false, no audio.
 *   - GREEN (bug fixed): espeak invoke fires with lang resolved to the
 *     normalised language, audio plays, returns true + onDone.
 */
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/renderer/js/tts-auto-speak.js");
const src = fs.readFileSync(SRC, "utf8");

// Extract the whole `async function _speakNativeFallback(...) { ... }` block.
// Naive brace balancing is safe here: the body's braces are all code/object
// literals (no template literals, no braces in strings/regexes).
function extractSpeakNativeFallback() {
  const at = src.indexOf("async function _speakNativeFallback(");
  if (at < 0) throw new Error("_speakNativeFallback not found — source moved, re-anchor required");
  const open = src.indexOf("{", at);
  let d = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") d++;
    else if (src[i] === "}") {
      d--;
      if (d === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error("unbalanced braces while extracting _speakNativeFallback");
}

// Execute the REAL function with stubbed globals.
// Default case: no native voice matches (tts:native-voices -> []), espeak
// engine succeeds. `invokeResult` overrides the espeak reply.
async function runEspeakCase({ invokeResult } = {}) {
  const calls = [];
  const played = [];
  const warns = [];
  let onDoneCalled = false;
  const stubWindow = {
    YOY: {
      invoke: async (channel, payload) => {
        calls.push({ channel, payload });
        if (channel === "tts:native-voices") return { voices: [] }; // no OS voice -> espeak branch
        if (channel === "tts:native-speak" && payload && payload.voice === "espeak-auto")
          return invokeResult || { success: true, audio: "QUJD" };
        return { success: false };
      },
    },
  };
  const stubConsole = { warn: (...a) => warns.push(a.map(String).join(" ")) };
  const fn = new AsyncFunction(
    "window",
    "_playWavBase64",
    "_ttsStillMine",
    "console",
    "onDone",
    extractSpeakNativeFallback() +
      "\nreturn _speakNativeFallback(['你好世界'], 'zh-HK', {}, onDone);"
  );
  const ret = await fn(
    stubWindow,
    async (audio) => {
      played.push(audio);
    },
    () => true,
    stubConsole,
    () => {
      onDoneCalled = true;
    }
  );
  return { calls, played, warns, ret, onDoneCalled };
}

describe("D40 — espeak-ng last-resort fallback must actually run (debt row tts-auto-speak 2.0)", () => {
  it("behavioural: no matching OS voice -> espeak branch is reached, speaks, and returns true (RED while the bug lives)", async () => {
    const { calls, played, ret, onDoneCalled } = await runEspeakCase();
    const espeak = calls.filter((c) => c.channel === "tts:native-speak" && c.payload && c.payload.voice === "espeak-auto");
    // On the buggy source the argument object throws ReferenceError while
    // evaluating `lang: normLang`, so the invoke NEVER fires -> length 0 (RED).
    expect(espeak.length).toBe(1);
    // And when it fires, the language must be the normalised one (zh-HK -> zh-hk).
    expect(espeak[0].payload.lang).toBe("zh-hk");
    expect(played).toEqual(["QUJD"]);
    expect(ret).toBe(true);
    expect(onDoneCalled).toBe(true);
  });

  it("regression guard: a FAILED espeak reply still falls through gracefully (false, no onDone, no throw)", async () => {
    const { ret, onDoneCalled, played } = await runEspeakCase({ invokeResult: { success: false } });
    expect(ret).toBe(false);
    expect(onDoneCalled).toBe(false);
    expect(played).toEqual([]);
  });

  it("structural: the latent-bug anchor is gone and normLang is declared at function scope, before the first try", () => {
    // After the dedicated fix the stale "[LATENT BUG" marker must NOT remain
    // in the shipped source (a marker describing a bug that no longer exists
    // is a lie to the next reader).
    expect(src).not.toContain("[LATENT BUG");
    // And the declaration must precede the first try{} of the function body.
    const body = extractSpeakNativeFallback();
    const declAt = body.indexOf("const normLang");
    const firstTryAt = body.indexOf("try {");
    expect(declAt).toBeGreaterThan(-1);
    expect(firstTryAt).toBeGreaterThan(-1);
    expect(declAt).toBeLessThan(firstTryAt);
  });
});
