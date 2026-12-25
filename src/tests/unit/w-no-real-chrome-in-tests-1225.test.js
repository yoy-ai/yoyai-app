"use strict";
/**
 * w-no-real-chrome-in-tests-1225 — [2026-12-25 ROOT FIX]
 *
 * Boss 04:19 crash report: Google Chrome [14120] EXC_BREAKPOINT (SIGTRAP),
 * Coalition: com.yoy.pr-gate-sweep, Responsible PID 14107 (pr-gate-sweep).
 * Crash-list scan: 9 of 10 recent Chrome crashes carry a YOY test-runner
 * coalition (com.yoy.pr-gate-sweep / com.yoy.main-fullsuite / com.yoy.brian) —
 * unit tests were launching the user's REAL Google Chrome (osascript / CDP
 * launch) and those instances crashed hours later → the recurring macOS
 * "Google Chrome quit unexpectedly" dialog.
 *
 * Guards pinned here:
 *  1. browser-controller.isAvailable() → false under vitest (OS lane off in tests).
 *  2. cdp-launch.launchChromeWithDebug() → refuses to spawn Chrome under vitest
 *     unless a launch-chain test explicitly sets YOY_TEST_ALLOW_CHROME_LAUNCH=1.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("tests never drive the user's real Chrome", () => {
  afterEach(() => {
    delete process.env.YOY_TEST_ALLOW_OS_BROWSER;
    delete process.env.YOY_TEST_ALLOW_CHROME_LAUNCH;
  });

  it("browser-controller.isAvailable() is false under vitest by default", () => {
    const bc = require("../../runtime/browser-controller");
    expect(bc.isAvailable()).toBe(false);
  });

  it("explicit opt-in restores the OS lane probe (darwin only — CI runners are linux)", () => {
    process.env.YOY_TEST_ALLOW_OS_BROWSER = "1";
    const bc = require("../../runtime/browser-controller");
    expect(bc.isAvailable()).toBe(process.platform === "darwin");
  });

  it("cdp-launch refuses to spawn Chrome under vitest (source contract)", () => {
    const src = read("src/tools/cdp-launch.js");
    const i = src.indexOf("async function launchChromeWithDebug()");
    expect(i).toBeGreaterThan(0);
    const block = src.slice(i, i + 700);
    expect(block).toMatch(/process\.env\.VITEST/);
    expect(block).toMatch(/YOY_TEST_ALLOW_CHROME_LAUNCH/);
    expect(block).toMatch(/ok:\s*false/);
  });

  it("behaviour: launchChromeWithDebug returns a refusal (no spawn) under vitest", async () => {
    const launch = require("../../tools/cdp-launch");
    const r = await launch.launchChromeWithDebug();
    expect(r && r.ok).toBe(false);
    expect(String(r.error)).toMatch(/disabled during tests/i);
  });
});
