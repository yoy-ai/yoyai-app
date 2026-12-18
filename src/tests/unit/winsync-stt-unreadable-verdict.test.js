/**
 * [2026-12-03 23:15] Boss, right after the fleet restart: "一係 no speech detected，一係 recording 讀唔到 /
 * mic stream ended early". Brian's log for those exact presses (12:14:38–45 UTC) showed four
 * `[STT] recording corrupt (engine healthy, not blacklisted): ffmpeg ... Command failed` lines.
 *
 * The engine was fine the whole time — I captured 40KB from the same instance and transcribed it. What was
 * missing was a message the user could act on, and any record of HOW MUCH audio arrived.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const t = require(path.join(ROOT, "src/ipc/stt-local-transcribe.js")).__testables;

describe("unreadable recording verdict", () => {
  it("empty input is reported as 'no audio reached YOY', not as an engine problem", () => {
    const v = t._unreadableAudioVerdict(0, "Command failed: ffmpeg ...");
    expect(v.emptyish).toBe(true);
    expect(v.message).toMatch(/No audio reached YOY/);
    expect(v.message).toMatch(/no other app/i);
    expect(v.message).not.toMatch(/engine/i);
  });

  it("a header-only webm (no stream) is reported the same way", () => {
    const v = t._unreadableAudioVerdict(900, "Output file #0 does not contain any stream");
    expect(v.noStream).toBe(true);
    expect(v.message).toMatch(/No audio reached YOY/);
  });

  it("damaged-but-present audio keeps the neutral message", () => {
    const v = t._unreadableAudioVerdict(25000, "Invalid data found when processing input");
    expect(v.noStream).toBe(false);
    expect(v.emptyish).toBe(false);
    expect(v.message).toMatch(/microphone stream ended early/);
  });
});
