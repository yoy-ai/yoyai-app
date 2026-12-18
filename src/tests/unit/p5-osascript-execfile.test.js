import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

/**
 * P5 regression — osascript quote-bomb elimination (2026-09-25)
 *
 * All macOS AppleScript invocations in desktop-tools.js must go through
 * execFile() (argument array). No shell layer => apostrophes or quotes in
 * window titles ("Brian's Chat", «"YOY"») can never detonate the script.
 * The old exec() string-concat form is the bug — guard against its return.
 */

const FILE = path.resolve(__dirname, "../../../src/tool-handlers/desktop-tools.js");

function source() {
  return readFileSync(FILE, "utf8");
}

describe("P5: osascript quote-bomb elimination (desktop-tools)", () => {
  it("imports execFile from child_process", () => {
    const src = source();
    expect(src).toMatch(/const \{ exec, execFile \} = require\("child_process"\)/);
  });

  it("macOS call sites use execFile, not exec, for osascript", () => {
    const src = source();
    // count osascript invocations still routed through exec() string-concat
    const legacyOsascriptExec = /exec\(\s*\n?\s*`osascript/.test(src);
    expect(legacyOsascriptExec).toBe(false);
  });

  it("focusWindow no longer hand-escapes double quotes (shell bypassed)", () => {
    const src = source();
    // the old broken escape line must be gone
    expect(src.includes('title.replace(/"/g')).toBe(false);
    // and the apostrophe-safe execFile form must be present
    expect(src).toMatch(/execFile\(\s*\n?\s*"osascript",\s*\n?\s*\["-e", focusScript\]/);
  });

  it("press_key fallback passes script via argument array", () => {
    const src = source();
    expect(src).toMatch(/\["-e", keyScript\]/);
  });

  it("get_windows fallback passes script via argument array", () => {
    const src = source();
    expect(src).toMatch(/\["-e", 'tell application "System Events" to get name/);
  });

  it("P5 markers present (3 sites)", () => {
    const src = source();
    const count = (src.match(/P5 FIX/g) || []).length;
    expect(count).toBe(3);
  });
});
