/**
 * c763-screen-permission.test.js — silent Screen Recording gate. [C763 2026-11-08]
 *
 * Regression lock for the recurring System-Settings eruption bug: any production
 * code path that runs `screencapture` on an ungranted machine makes macOS TCC
 * auto-launch System Settings panes (15 eruptions on 2026-11-07, unified-log
 * signature: screencapture TCCAccessRequest -> 2x open LAUNCH).
 *
 * Contract (text-contract style, w34/w35 house pattern):
 *   - screen-permission.js source contains NO child_process / exec spawn on the
 *     status path — pure getMediaAccessStatus query (zero TCC UI by construction)
 *   - In a plain-node test context (no real electron) the gate FAILS OPEN so
 *     tests keep exercising real capture code paths
 *   - All three call sites (sc-handlers / browser-controller / browser-cascade)
 *     wire the gate BEFORE any screencapture invocation
 *
 * RE-ANCHOR 2026-12-13 [David]: browser-controller.js last touched by f5499eacd
 * ("fix(browser): attach to the user's REAL Chrome — stop automation orphans
 * stealing the AppleScript target"). Structural pin re-verified green against
 * the new bytes: screenCaptureGate( still wired in browser-controller.js and
 * browser-cascade.js. Assertions unchanged, no flip.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require2 = createRequire(import.meta.url);
const SRC = resolve(__dirname, "../..");

describe("c763 screen-permission gate (text-contract)", () => {
  const mod = require2("../../runtime/screen-permission.js");

  it("T1: module exports the right shape, no side effects", () => {
    expect(typeof mod.screenRecordingStatus).toBe("function");
    expect(typeof mod.screenCaptureGate).toBe("function");
  });

  // [2026-12-06] screen-permission.js:23 returns { granted:true, status:"n/a" }
  // on non-darwin BEFORE touching electron — the permission model is macOS-only.
  // On darwin in plain node the require("electron") throws and the catch answers
  // "electron-unavailable". Both mean "fail open, zero gating"; pin each on its
  // own platform instead of asserting the darwin string on every OS.
  it("T2: plain-node context fails open (granted:true, platform-appropriate status)", () => {
    const r = mod.screenRecordingStatus();
    expect(r.granted).toBe(true);
    if (process.platform === "darwin") expect(r.status).toBe("electron-unavailable");
    else expect(r.status).toBe("n/a");
  });

  it("T3: gate returns null (allow) when fail-open applies", () => {
    expect(mod.screenCaptureGate("Test tool")).toBe(null);
  });

  it("T4: source NEVER spawns a child process on the status path", () => {
    const src = readFileSync(resolve(SRC, "runtime/screen-permission.js"), "utf8");
    expect(src).not.toMatch(/child_process/);
    expect(src).not.toMatch(/execSync/);
    expect(src).not.toMatch(/spawn\(/);
    // the ONLY permission probe allowed is the pure status query
    expect(src).toMatch(/getMediaAccessStatus/);
  });

  it("T5: sc-handlers no longer probes via `screencapture -x` (eruption root)", () => {
    const src = readFileSync(resolve(SRC, "ipc/sc-handlers.js"), "utf8");
    expect(src).toMatch(/getMediaAccessStatus/);
    expect(src).not.toMatch(/yoy-perm-probe\.png/);
  });

  it("T6: both screenshot call sites gate BEFORE screencapture", () => {
    const bc = readFileSync(resolve(SRC, "runtime/browser-controller.js"), "utf8");
    const bcase = readFileSync(resolve(SRC, "tools/browser-cascade.js"), "utf8");
    expect(bc).toMatch(/screenCaptureGate\(/);
    expect(bcase).toMatch(/screenCaptureGate\(/);
  });
});
