/**
 * [MISSION-B 2026-11-12] ffmpeg-layer pin for the same root cause as the
 * whisper engine: TIMEOUT IS NOT EVIDENCE.
 *
 * History this pins against:
 *   - [STT-FALSE-POSITIVE 2026-11-09] an 8s `-version` probe timeout
 *     blacklisted a healthy ffmpeg for the whole process lifetime →
 *     "download ffmpeg" dialog on a Mac with ffmpeg 9.0.1 installed.
 *   - [STT-BLAME-FIX 2026-11-09 / C953] a corrupt RECORDING was blamed on the
 *     engine → 45s blacklist → "voice engine is busy" storm on every press.
 *   - The remaining hole (fixed here): the 15s plain-conversion TIMEOUT under
 *     load matched neither the "corrupt input" patterns nor any other
 *     classification, so it fell through to markFfmpegDead() and blacklisted
 *     a healthy binary. Same conflation, one layer down.
 *
 * Invariant: a timeout/kill may only produce a retryable "busy" result. It may
 * never mark a binary dead.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/ipc/stt-local-transcribe.js");

function read() {
  return fs.readFileSync(SRC, "utf8");
}

describe("mission-B ffmpeg layer: timeout never blacklists (I1)", () => {
  it("classifies a killed/timed-out exec as timeout, not as a dead binary", () => {
    const src = read();
    expect(src).toMatch(/_isTimeout/);
    expect(src).toMatch(/_plainErr\.killed === true/);
    expect(src).toMatch(/SIGTERM/);
  });

  it("the timeout branch returns BEFORE any engine condemnation", () => {
    // [MISSION-B RE-PIN 2026-11-13] markFfmpegDead is deleted with the
    // blacklist; the LAW survives: the timeout branch must still return
    // before the self-heal cache invalidation is reached.
    const src = read();
    const timeoutIdx = src.indexOf("if (_isTimeout)");
    const healIdx = src.indexOf("_cachedFfmpeg = null;", timeoutIdx); // new self-heal entry
    expect(timeoutIdx).toBeGreaterThan(-1);
    expect(healIdx).toBeGreaterThan(timeoutIdx); // timeout is handled first
  });

  it("the timeout branch offers a RETRY, never a download prompt", () => {
    const src = read();
    const start = src.indexOf("if (_isTimeout)");
    const branch = src.slice(start, start + 900);
    expect(branch).toMatch(/optIn: false/);
    expect(branch).toMatch(/Try again/i);
    expect(branch).not.toMatch(/markFfmpegDead/);
  });

  it("a corrupt recording still never blames the engine (C953 gate intact)", () => {
    // [MISSION-B RE-PIN 2026-11-13] same re-pin as the timeout branch above:
    // markFfmpegDead is gone, the surviving gate is the self-heal invalidate.
    const src = read();
    expect(src).toMatch(/_badRecording/);
    const badIdx = src.indexOf("if (_badRecording)");
    const healIdx = src.indexOf("_cachedFfmpeg = null;", badIdx); // new self-heal entry
    expect(badIdx).toBeGreaterThan(-1);
    expect(healIdx).toBeGreaterThan(badIdx); // recording-corrupt returns first
  });
});
