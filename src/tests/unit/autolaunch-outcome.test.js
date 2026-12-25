// [guard-drift re-anchor 2026-12-21] CTX-V3 BUG-E — src/renderer/js/index-tail.js touched (send-path contextProfile now reads the Settings source of truth: window._getContextProfileEntry() / localStorage "yoy-context-profile", instead of the removed #context-profile-btn dataset). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [re-anchor 2026-12-20 — David, autoloop dead-code removal] src/renderer/js/index-tail.js touched (Z1 autoloop rich-card family deleted — 0 autoloop refs left in the file; no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// autolaunch-outcome.test.js — "start with the computer" must not promise what the OS refused.
//
// WHY (code review 2026-11-23 10:55). save-startup-setting enabled the OS auto-launch inside a try/catch that warned and
// then FELL THROUGH to {success:true}. The renderer showed "YOY will start with Windows!" no matter what the OS did, so the
// user learned the truth at the next boot — by YOY not being there. Saved-in-YOY and accepted-by-the-OS are two facts.
//
// RED on parent: src/runtime/autolaunch-outcome.js does not exist and the handler had no osApplied concept.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { describeAutoLaunchOutcome } = require("../../runtime/autolaunch-outcome.js");

describe("auto-launch outcome", () => {
  it("success when the OS accepted it", () => {
    const r = describeAutoLaunchOutcome({ osError: null, enabled: true });
    expect(r.level).toBe("success");
    expect(r.osApplied).toBe(true);
    expect(r.message).toMatch(/will start with your computer/i);
  });

  it("warning when the OS refused while ENABLING, and says it will NOT start", () => {
    const r = describeAutoLaunchOutcome({ osError: "EPERM policy", enabled: true });
    expect(r.level).toBe("warning");
    expect(r.osApplied).toBe(false);
    expect(r.message).toMatch(/Saved in YOY/);
    expect(r.message).toMatch(/will NOT start automatically/);
  });

  it("warning when the OS refused while DISABLING, and says it may STILL start", () => {
    const r = describeAutoLaunchOutcome({ osError: "EPERM", enabled: false });
    expect(r.level).toBe("warning");
    expect(r.message).toMatch(/may still start automatically/);
  });

  it("the handler exposes osApplied rather than a bare success", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/behaviour-handlers.js"), "utf8");
    expect(src).toContain("osApplied");
    expect(src).toContain("describeAutoLaunchOutcome");
  });

  it("the renderer honours osApplied and does not toast success", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-tail.js"), "utf8");
    const at = src.indexOf("async function toggleAutoStart()");
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1400);
    expect(block).toContain("osApplied === false");
    expect(block).toContain('"warning"');
  });
});
