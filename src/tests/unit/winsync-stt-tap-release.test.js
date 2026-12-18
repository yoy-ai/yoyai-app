/**
 * Boss directive (2026-12-05): press the mic → record; release → STOP. No modes, no duration exception.
 *
 * Why this file was rewritten rather than amended: the previous contract said a quick tap and every tap-vad release
 * must NOT stop, because the VAD monitor would finish the session. In real rooms the VAD never fired — the recording
 * ran until its maximum window and the user had to press Send to end it ("開住佢一路講…唔識得自己停"). A rule that
 * depends on a silence detector to end a recording the user already released is the bug.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/renderer/js/speech-to-text.js"), "utf8");

// load just the pure rule out of the file (it has no dependencies)
function loadRule() {
  const m = /function _pttReleaseAction\([\s\S]*?\n\}/.exec(SRC);
  expect(m, "_pttReleaseAction not found").toBeTruthy();
  // eslint-disable-next-line no-new-func
  return new Function(m[0] + "\nreturn _pttReleaseAction;")();
}

describe("mic release rule: release always stops", () => {
  const rule = loadRule();

  it("hold mode, long hold → stop", () => {
    expect(rule("hold", Date.now() - 5000, Date.now())).toBe("stop");
  });

  it("hold mode, quick tap → stop (a 120ms tap ends honestly, not into a runaway session)", () => {
    expect(rule("hold", Date.now() - 120, Date.now())).toBe("stop");
  });

  it("a legacy tap-vad setting no longer defers to the VAD", () => {
    expect(rule("tap-vad", Date.now() - 5000, Date.now())).toBe("stop");
  });

  it("an unset start time still stops — never an instant handoff to VAD", () => {
    expect(rule("hold", 0, Date.now())).toBe("stop");
  });
});

describe("wiring", () => {
  it("stopPTT consults the single owner and then stops", () => {
    const body = /function stopPTT[\s\S]*?\n\}/.exec(SRC);
    expect(body).toBeTruthy();
    expect(body[0]).toContain("_pttReleaseAction(");
    expect(body[0]).toContain("stopSTT()");
  });

  it("the picker no longer offers tap-to-talk (it would promise behaviour that does not exist)", () => {
    expect(SRC).not.toMatch(/stt-tapmode-cb/);
  });

  it("a stored tap-vad setting is migrated to hold once", () => {
    expect(SRC).toMatch(/localStorage\.setItem\("yoy-stt-tapmode", "hold"\)/);
  });
});

describe("the transcript cannot be typed twice", () => {
  it("_insertTranscriptAtCursor refuses text already present in the field", () => {
    const body = /function _insertTranscriptAtCursor\([\s\S]*?\n\}/.exec(SRC);
    expect(body).toBeTruthy();
    expect(body[0]).toMatch(/already in the input/);
    expect(body[0]).toMatch(/includes\(clean\)/);
  });

  it("a final transcript that lands in a cleared field is discarded (message already sent)", () => {
    expect(SRC).toMatch(/late transcript discarded/);
    expect(SRC).toMatch(/input\.value\.trim\(\) !== ""/);
  });
});
