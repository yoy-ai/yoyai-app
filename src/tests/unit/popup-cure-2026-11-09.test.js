"use strict";
/**
 * 2026-11-09 POPUP-CURE regression lock (Fay)
 * Root causes fixed this day:
 *  A. focus refocus helpers used `open -a <app>` which LAUNCHES non-running apps
 *     (repeating Finder windows after anchor recorded Finder as frontmost).
 *  B. agents could walk `open "x-apple.systempreferences:…"` deep links from
 *     shell_exec → System Settings panes erupting over the user's screen
 *     (live eruptions 14:06 / 15:16 on 2026-11-09).
 * This file locks BOTH cures at source level.
 */
const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("POPUP-CURE 2026-11-09 (Settings eruptions + Finder re-launch)", () => {
  it("focus-guard refocus probes running-state before `open -a`", () => {
    const src = read("src/tools/focus-guard.js");
    assert.ok(src.includes("POPUP-CURE Fay"), "focus-guard must carry the POPUP-CURE marker");
    // [2026-12-24 re-anchor] probe is now `application "X" is running` — `tell application X to version`
    // answered WITHOUT launching (verified 2026-12-24) so it never detected a closed app.
    const probeAt = src.indexOf("is running");
    const openAt = src.indexOf('["-a", name]');
    assert.ok(probeAt > 0 && openAt > probeAt, "refocus must version-ping the app BEFORE opening it");
    assert.ok(/not running/i.test(src), "refocus must skip apps that are not running");
  });

  it("focus-anchor refocus probes running-state before `open -a`", () => {
    const src = read("src/tools/focus-anchor.js");
    assert.ok(src.includes("POPUP-CURE Fay"), "focus-anchor must carry the POPUP-CURE marker");
    // [2026-12-24 re-anchor] probe is `application "X" is running` (version ping never detected a closed app)
    const probeAt = src.indexOf("is running");
    const openAt = src.indexOf('["-a", name]');
    assert.ok(probeAt > 0 && openAt > probeAt, "refocus must version-ping the app BEFORE opening it");
  });

  it("shell_exec blocks macOS Settings deep links (popup channel)", () => {
    const src = read("src/tool-handlers/executor-desktop-core-family.js");
    assert.ok(src.includes("x-apple.systempreferences:"), "deep-link guard must mention the scheme");
    assert.ok(
      /POPUP-CURE[\s\S]{0,600}?blocked: true/.test(src),
      "guard must return { blocked: true } for Settings deep links",
    );
    // the guard must sit BEFORE the C2 attachShellHints passthrough so blocked
    // results never reach _runCommand
    const gi = src.indexOf("POPUP-CURE");
    const ai = src.indexOf("attachShellHints(await this._runCommand");
    assert.ok(gi > 0 && ai > gi, "deep-link guard must precede the shell passthrough");
  });
});
