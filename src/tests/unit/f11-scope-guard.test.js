/**
 * F-11 SCOPE GUARD — regression lock (OSWorld benchmark→production promotion 2026-10-24)
 *
 * OSWorld full-369 failure mining found the "over-deletion" failure family:
 * a task targets ONE site's data but the agent wipes the whole browser profile
 * (cookies DB nuked → the state the grader needed to exist was destroyed).
 *
 * The guard lives in tool-handlers/executor-desktop-core-family.js inside the
 * shell_exec case and blocks wholesale-delete commands on browser profile
 * stores. These tests verify the static wiring + the regex contract so no
 * future refactor can silently remove it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const _file = fileURLToPath(import.meta.url);
const _dir = dirname(_file);
const GUARD_SRC = readFileSync(join(_dir, "..", "..", "tool-handlers", "executor-desktop-core-family.js"), "utf8");

function extractGuardRegex() {
  const m = GUARD_SRC.match(/const _BROWSER_PROFILE_SCOPE =\s*\n?\s*(\/.+\/i);/);
  expect(m, "F-11 _BROWSER_PROFILE_SCOPE regex must exist in executor-desktop-core-family.js").toBeTruthy();
  return new RegExp(m[1].slice(1, -2), "i");
}

describe("F-11 scope guard — browser profile wipe prevention (OSWorld F-11 promotion)", () => {
  it("source contains the F-11 guard with blocked:true semantics", () => {
    expect(GUARD_SRC).toContain("F-11 SCOPE GUARD");
    expect(GUARD_SRC).toContain("blocked: true");
    expect(GUARD_SRC).toContain("browser profile");
  });

  it("blocks rm on Chrome profile Cookies (the OSWorld failure archetype)", () => {
    const rx = extractGuardRegex();
    const cmd = `rm -f ~/.config/google-chrome/Default/Cookies`;
    expect(/\b(rm\b|del\b|Remove-Item)/i.test(cmd)).toBe(true);
    expect(rx.test(cmd)).toBe(true);
  });

  it("blocks rm on macOS Chrome Login Data", () => {
    const rx = extractGuardRegex();
    const cmd = `rm "/Users/x/Library/Application Support/Google/Chrome/Default/Login Data"`;
    expect(rx.test(cmd)).toBe(true);
  });

  it("blocks Remove-Item on Firefox profile store", () => {
    const rx = extractGuardRegex();
    const cmd = `Remove-Item "$HOME/.mozilla/firefox/x.default/cookies.sqlite"`;
    expect(/\bRemove-Item/i.test(cmd)).toBe(true);
    expect(rx.test(cmd)).toBe(true);
  });

  it("does NOT block normal file deletions outside browser profiles", () => {
    const rx = extractGuardRegex();
    expect(rx.test(`rm /tmp/scratch.txt`)).toBe(false);
    expect(rx.test(`rm ~/Documents/old-report.docx`)).toBe(false);
    expect(rx.test(`Remove-Item C:\\temp\\log.txt`)).toBe(false);
  });

  it("does NOT gate read commands on profile paths (only delete verbs gate)", () => {
    const rx = extractGuardRegex();
    expect(/\b(rm\b|del\b|Remove-Item)/i.test(`cat ~/.config/google-chrome/Default/Cookies`)).toBe(false);
    expect(rx.test(`rm ./node_modules/cache/x.json`)).toBe(false);
  });
});
