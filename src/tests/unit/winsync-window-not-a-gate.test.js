/**
 * [win-sync w1147/w1136] The window shell must never gate the toolset, and a provider blip must not put the
 * whole session into Safe Mode. Ported from Alex's Windows line (887a29722, 748614b3e) after verifying the
 * same defects existed on Mac: nerve-degradation-family mapped "electron-window" -> L6 (nothing ever
 * re-heartbeats it, so every lane stayed in Emergency Mode all session) and "stream" -> L5 for rate limits
 * that cascade failover already handles.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function loadFamily() {
  vi.resetModules();
  const { nerveBus } = require(path.join(ROOT, "src/chatroom/nerve-bus.js"));
  const emit = vi.spyOn(nerveBus, "emit");
  const fam = require(path.join(ROOT, "src/chatroom/nerve-degradation-family.js"));
  return { fam, emit };
}

describe("window is not a degradation gate (win-sync w1147)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("escalating on electron-window changes nothing and emits no degradation-change", () => {
    const { fam, emit } = loadFamily();
    fam._escalateDegradation({}, "electron-window");
    const changes = emit.mock.calls.filter((c) => c[0] === "degradation-change");
    expect(changes).toHaveLength(0);
  });

  it("a stream/provider blip does not jump the session to L5", () => {
    const { fam, emit } = loadFamily();
    fam._escalateDegradation({}, "stream");
    const changes = emit.mock.calls.filter((c) => c[0] === "degradation-change");
    expect(changes).toHaveLength(0);
  });

  it("real subsystem failures still escalate (control — the ladder is not disabled)", () => {
    const { fam, emit } = loadFamily();
    fam._escalateDegradation({}, "channels");
    const changes = emit.mock.calls.filter((c) => c[0] === "degradation-change");
    expect(changes.length).toBeGreaterThan(0);
  });
});

describe("emergency toolset keeps dependency-free basics (win-sync w1147)", () => {
  it("EMERGENCY list carries search, todo and self-health", () => {
    const src = readFileSync(path.join(ROOT, "src/runtime/sdk/tools/tool-composition.js"), "utf8");
    const block = src.slice(src.indexOf("const EMERGENCY"));
    const list = block.slice(0, block.indexOf("];"));
    for (const tool of ["web_search", "web_fetch", "todo_read", "todo_write", "yoy_health_check"]) {
      expect(list, `EMERGENCY must keep ${tool}`).toContain(tool);
    }
  });
});

describe("window health is still reported (win-sync w1147)", () => {
  it("window-init arms a liveness probe that heartbeats electron-window", () => {
    const src = readFileSync(path.join(ROOT, "src/window-init.js"), "utf8");
    expect(src).toContain("_wiStartWindowLivenessProbe");
    expect(src).toMatch(/heartbeat\("electron-window"/);
    expect(src).toMatch(/45000/);
  });
});

// [guard-drift re-anchor 2026-12-19] src/runtime/sdk/tools/tool-composition.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-23] src/runtime/sdk/tools/tool-composition.js +2 lines (tool-awareness require + applyAwarenessDemotion call);
// assertions unchanged — re-verified green by running the suite.
