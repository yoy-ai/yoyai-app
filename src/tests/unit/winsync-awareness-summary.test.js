/**
 * [win-sync w1137f/g] The capability list must describe itself honestly: a SUMMARY of the active groups, not a
 * whitelist. The old line ("only tools listed here are active") contradicted the schema-is-truth rule shipped
 * minutes earlier in the same block, and taught the model to deny tools it could actually call.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/runtime/sdk/tool-awareness-block.js"), "utf8");

describe("the capability list knows what it is", () => {
  it("no longer claims to be the complete set", () => {
    expect(SRC).not.toMatch(/Only tools listed here are active — do NOT claim tools that are disabled/);
  });

  it("declares itself a summary and defers to the schema", () => {
    expect(SRC).toMatch(/This list is a SUMMARY, not a limit/);
    expect(SRC).toMatch(/authoritative set/);
  });

  it("covers both directions of drift", () => {
    expect(SRC).toMatch(/A tool present in the schema but not named below is still callable/);
    expect(SRC).toMatch(/A tool named\s*\n?\s*below but absent from the schema is NOT callable this turn/);
  });
});

describe("the summary actually names what ships (w1137f/g)", () => {
  const names = ["memory_status", "create_presentation", "create_qrcode", "create_3d_model"];

  for (const n of names) {
    it(`names ${n} among the active groups`, () => {
      // the group strings are composed above the template that renders them; presence in the file is the
      // meaningful pin, and the heading itself is asserted elsewhere.
      expect(SRC).toContain(n);
    });
  }

  // CORRECTION (2026-12-05): the first version of this pin asserted that media rides automate_desktop. On Mac the
  // media tools are TOP-LEVEL (catalog-diagrams.js), so that sentence was wrong — a wrong routing hint is worse
  // than none. The pin now asserts the corrected statement.
  it("states that local media tools are top-level and called directly", () => {
    expect(SRC).toMatch(
      /Local media\*\* \(watch_video, watch_screen, record_screen, transcribe_audio, edit_media, tts\) are TOP-LEVEL tools/,
    );
    expect(SRC).not.toMatch(/OR any LOCAL MEDIA task/);
  });
});
