import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const src = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "runtime", "browser-controller.js"),
  "utf8",
);

describe("W1110-A114 browser-controller silent-catch sentinels", () => {
  it("A114-0 file surface: AppleScript browser controller with 3 guarded catches", () => {
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    expectPinSnapshot("w1110-a114-browser-controller", snapshotOf(src), {
      context: { retires: "exact line-count pin (331)", file: "w1110-a114-browser-controller-silent-catch.test.js" },
    });
    expect(src).toContain("detectRunningBrowser");
    expect(src).toContain("async function screenshot()");
    expect(src).toContain('module.exports = {');
    // 3 public helpers pinned
    for (const fn of ["navigate", "getText", "getHTML", "executeJS", "click", "typeText", "isAvailable"]) {
      expect(src).toMatch(new RegExp(`function ${fn}\\(|  ${fn},`));
    }
    // exactly 4 catch clauses: 3 guarded + 1 handled (runAS Apple Events hint)
    expect(src.match(/catch \(/g).length).toBe(4);
  });

  it("A114-1 detectRunningBrowser probe: on-vocab expected/non-fatal sentinel present", () => {
    expect(src).toMatch(
      /pgrep -x[\s\S]{0,200}catch \(_\) \{\s*\/\* expected: browser not running — non-fatal probe, try next candidate \*\//,
    );
  });

  it("A114-2 screenshot bounds fallback: on-vocab best-effort/non-fatal sentinel present", () => {
    expect(src).toMatch(
      /position and size of front window[\s\S]{0,900}\/\* best-effort: window bounds fetch failed — non-fatal, fall through to full-screen capture \*\//,
    );
  });

  it("A114-3 screenshot capture failure: on-vocab best-effort/non-fatal sentinel present", () => {
    expect(src).toMatch(
      /screencapture -x -o "[^"]*"[\s\S]{0,200}\/\* best-effort: capture attempt failed \(e\.g\. TCC denied\) — non-fatal, thrown error below explains \*\//,
    );
  });

  it("A114-4 regression guard: zero empty catch — every catch body has on-vocab sentinel or real handling", () => {
    const catches = src.match(/catch \([^)]*\) \{[\s\S]*?\n\s*\}/g) || [];
    expect(catches.length).toBe(4);
    const vocab = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
    for (const c of catches) {
      const body = c.replace(/^catch \([^)]*\) \{/, "");
      expect(vocab.test(body) || /throw|console\.(warn|error|info)|_gate/.test(body)).toBe(true);
    }
  });

  it("A114-5 control-flow pins: fallback chain + thrown error + gate preserved", () => {
    expect(src).toContain("if (!captured) {"); // bounds failure → full-screen fallback
    expect(src).toContain("Screenshot failed. Possible causes:"); // final thrown error
    expect(src).toContain('screenCaptureGate("Browser screenshot")'); // C763 silent gate
    expect(src).toContain('return BROWSERS[0]; // default to Chrome'); // probe exhaustion fallback
    // no control-flow lines touched by the sentinel change: no new statements in catches
    expect(src).not.toMatch(/catch \(_\) \{\s*[^/\s]/); // every empty catch starts with a comment
  });
});
