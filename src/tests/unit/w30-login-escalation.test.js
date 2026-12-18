// W30 — Login-aware browser escalation regression tests
// [W30-LOGIN-ESCALATE 2026-10-17] Boss pain: user remote (telegram) + isolated
// browser hits login wall + no logged-in tab to suggest → agent used to stall
// asking for a login the user cannot perform. Now: auto-escalate to the user's
// real Chrome profile (logins live there) and retry once.
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const SRC = readFileSync(new URL("../../tools/cdp-browser.js", import.meta.url), "utf8"); // [AME C52] nav split: source contracts follow the moved bytes
const NAV = readFileSync(new URL("../../tools/cdp-nav.js", import.meta.url), "utf8");
const SRCAll = SRC + "\n" + NAV;
// [AME C50] launch family extracted to cdp-launch.js - W30b's mode decision lives there now
const LAUNCH_SRC = readFileSync(new URL("../../tools/cdp-launch.js", import.meta.url), "utf8");
// [AME C51] teardown/escalation-reset moved to cdp-session.js (disconnect)
const SESSION_SRC = readFileSync(new URL("../../tools/cdp-session.js", import.meta.url), "utf8");

describe("W30 login escalation — source contracts", () => {
  it("W30a: profile override state exists behind the cdp-state seam (session-scoped, not persisted)", () => {
    // [AME C45 2026-10-18] 12 mutable lets moved behind the cdp-state.js accessor
    // seam (specs/cdp-browser-accessor-spec.md) — declaration lives there now.
    const stateSrc = readFileSync(new URL("../../tools/cdp-state.js", import.meta.url), "utf8");
    expect(stateSrc).toContain("_profileModeOverride: null");
    expect(stateSrc).toContain("_loginEscalated: false");
    expect(SRCAll).toContain('const cdpState = require("./cdp-state");');
    expect(SRCAll).not.toContain("let _profileModeOverride = null;");
  });

  it("W30b: mode decision reads override — override beats config, env beats override", () => {
    expect(LAUNCH_SRC).toContain("const mode = envMode || _profileModeOverride || config?.security?.browserMode;");
  });

  it("W30c: escalation triggers only when NO suggested tabs (logged-in tab hint wins first)", () => {
    expect(SRCAll).toContain("if (suggestedTabs.length === 0 && !_loginEscalated)");
  });

  it("W30d: escalation respects E2E isolation — YOY_BROWSER_MODE env blocks it (gauntlet safety)", () => {
    // envModeNow guard: when env explicitly forces a mode, never escalate
    expect(SRCAll).toMatch(/isolated && !envModeNow/);
  });

  it("W30e: escalation is one-shot per session (no loop)", () => {
    expect(SRCAll).toContain('cdpState.set("_loginEscalated", true);'); // [AME C45] accessor form
  });

  it("W30f: escalated retry failure asks user ONCE with site info (not dead silence)", () => {
    expect(SRCAll).toContain("Even the user's real profile is not logged in here");
    expect(SRCAll).toContain("finalUrl");
  });

  it("W30g: disconnect() resets escalation state (fresh session can re-escalate)", () => {
    expect(SESSION_SRC).toContain(
      'cdpState.set("_profileModeOverride", null);\n  cdpState.set("_loginEscalated", false);',
    ); // [AME C45] accessor form, [AME C51] moved with disconnect()
  });
});

describe("W30 login escalation — behavior (mocked)", () => {
  it("W30h: escalation outcome carries tabHint guidance for the agent", () => {
    // The success path hint must tell the agent WHY escalation happened
    expect(SRCAll).toContain("Escalated to the user's real Chrome profile");
  });
});
