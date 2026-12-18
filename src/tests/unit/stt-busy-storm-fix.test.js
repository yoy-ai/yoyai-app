// stt-busy-storm-fix.test.js — [STT-BLAME-FIX 2026-11-09]
// Boss-reported on Grace: "STT error: voice engine is busy (not responding)"
// storm after one broken recording. Root cause (Grace main.log evidence):
//   ffmpeg 9.0.1 banner OK → "Error opening input file yoy-stt-*.webm"
//   → old code called markFfmpegDead() on a HEALTHY binary
//   → 45s back-off window → every later mic press toasted "engine busy".
// The engine was never at fault — the recording was a husk (mic track died
// mid-press). This suite locks the blame-reversal:
//   G1  sub-200B recording husk returns an honest recording error BEFORE
//       ffmpeg is ever resolved (engine untouched)
//   G2  "Error opening input file" from the plain-conversion retry returns a
//       recording error and NEVER calls markFfmpegDead
//   G3  non-input failures (dyld crash etc.) still self-heal via
//       markFfmpegDead — the real self-heal path is preserved
//   S1  source pins: both gates exist in stt-local-transcribe.js

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(REPO, "src", "ipc", "stt-local-transcribe.js");
const src = fs.readFileSync(SRC, "utf8");

describe("[STT-BLAME-FIX] busy-storm regression (Boss 2026-11-09)", () => {
  it("S1a: input-husk size gate exists (<200B → honest recording error)", () => {
    // [T2-BD 2026-11-16] The gate was REFACTORED into _isRecordingHusk(); the literal
    // `audioBuffer.length < 200` no longer appears in the handler, so this grep was failing on a
    // behaviour that is fully intact. Assert the invariant at the level it now lives at: a named
    // single owner with the <200 threshold, wired into the handler before any engine contact.
    expect(src).toContain("_isRecordingHusk");
    expect(src).toMatch(/function _isRecordingHusk\(b\)\s*\{[^}]*b\.length < 200/);
    expect(src).toContain("Recording didn't capture audio");
    // and it must actually gate the handler
    expect(src).toMatch(/if \(_isRecordingHusk\(audioBuffer\)\)/);
  });

  it("S1b: bad-recording pattern match never marks engine dead", () => {
    expect(src).toContain("_badRecording");
    expect(src).toContain("error opening input file", );
    expect(src).toContain("engine healthy, not blacklisted");
  });

  it("S1c: bad recording returns BEFORE any engine condemnation in the plain-conversion catch", () => {
    // [MISSION-B RE-PIN 2026-11-13] markFfmpegDead is deleted with the
    // blacklist; the LAW survives: the corrupt-recording return must still
    // fire before any self-heal cache invalidation can be reached.
    const iBad = src.indexOf("const _badRecording");
    // [2026-12-03] The return's message is now chosen by _unreadableAudioVerdict (an empty input must read
    // as "no audio reached YOY", not as engine trouble). The LAW this pin protects is unchanged: the
    // corrupt-recording return fires before any self-heal invalidation. Anchor on the return statement.
    const iReturn = src.indexOf("_verdictUnreadable.message", iBad);
    const iHeal = src.indexOf("_cachedFfmpeg = null;", iBad); // new self-heal entry point
    expect(iBad).toBeGreaterThan(-1);
    expect(iReturn).toBeGreaterThan(-1);
    // The recording-error return must come before any engine condemnation.
    expect(iHeal).toBeGreaterThan(iReturn);
  });

  it("S1d: real self-heal path preserved (invalidate + re-resolve for true engine deaths)", () => {
    // [MISSION-B RE-PIN 2026-11-13] markFfmpegDead is deleted with the
    // blacklist; the self-heal it anchored survives in the new form:
    // classifyFfmpegFailure verdict → cache invalidate → re-resolve → one
    // retry. The cache invalidation + fresh resolve are the surviving proof.
    expect(src).toContain("classifyFfmpegFailure(_condErr || _plainErr)");
    expect(src).toContain("_cachedFfmpeg = null;");
    expect(src).toContain("ffmpeg = await _ffmpegVerified();");
  });
});

describe("[STT-BLAME-FIX] behavioural: husk buffer never touches the engine", () => {
  it("G1: <200B audioBuffer → recording error, engine functions never invoked", async () => {
    // Spy on the RESOLVER FUNCTIONS (not module load — the module has a
    // legitimate top-level require). A husk recording must return before
    // resolveFfmpeg/markFfmpegDead are ever CALLED.
    const Module = require("module");
    const origLoad = Module._load;
    let calls = { resolve: 0, markDead: 0 };
    Module._load = function (request, parent, isMain) {
      if (request === "./ffmpeg-resolver.js" && parent && parent.filename && parent.filename.includes("stt-local-transcribe")) {
        return {
          resolveFfmpeg: () => (calls.resolve++, null),
          markFfmpegDead: () => calls.markDead++,
          hasAnyFfmpegOnDisk: () => true,
        };
      }
      return origLoad.apply(this, arguments);
    };
    let mod;
    try {
      mod = require("../../ipc/stt-local-transcribe.js");
    } finally {
      Module._load = origLoad;
    }

    const r = await mod.localSTT({ audioBuffer: [1, 2, 3, 4], lang: "yue" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("Recording didn't capture audio");
    // THE lock: neither engine-health function ran — a broken recording
    // must not even QUESTION the engine's health.
    expect(calls.resolve).toBe(0);
    expect(calls.markDead).toBe(0);
  });
});
