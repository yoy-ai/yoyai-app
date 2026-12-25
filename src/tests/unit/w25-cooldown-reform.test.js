import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// [W25] browser launch cooldown reform — contract lock
// Locks: (1) cooldown reduced 10min → 5min (overnight E2E starvation fix)
// (2) isAvailable port-probe acts as cooldown early-release: if Chrome came
// back during cooldown, _launchFailedAt clears immediately — no starvation
// against a healthy browser. Window-spam guards intact (single-flight + cooldown).
const src = readFileSync(new URL("../../tools/cdp-browser.js", import.meta.url), "utf8");
// [AME C50] launch family extracted to cdp-launch.js - W25a/W25c tokens live in the part now
const launchSrc = readFileSync(new URL("../../tools/cdp-launch.js", import.meta.url), "utf8");

describe("W25 cooldown reform", () => {
  it("W25a: cooldown is 5 minutes (was 10 — overnight starvation)", () => {
    expect(launchSrc).toContain("LAUNCH_FAIL_COOLDOWN_MS = 5 * 60 * 1000");
    expect(launchSrc).not.toContain("LAUNCH_FAIL_COOLDOWN_MS = 10 * 60 * 1000");
  });

  it("W25b: port probe clears cooldown (early-release on healthy Chrome)", () => {
    expect(src).toContain('cdpState.set("_launchFailedAt", 0); return true;'); // [AME C45] accessor form
  });

  it("W25c: window-spam guards intact — single-flight launch still enforced", () => {
    expect(launchSrc).toContain("if (_launchPromise) return _launchPromise; // dedupe concurrent callers");
    // [re-anchor 2026-12-22, Charles] #5385 re-formatted this condition across lines (biome:
    // `_launchFailedAt &&\n    Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS`). The guard is
    // byte-identical in meaning — compare whitespace-collapsed so a formatter can never redden this pin.
    const _ws = (s) => s.replace(/\s+/g, " ");
    expect(_ws(launchSrc)).toContain("_launchFailedAt && Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS");
  });

  it("W25d: W25 marker stamped for traceability", () => {
    expect(src).toContain("[W25 2026-10-16]");
  });
});
