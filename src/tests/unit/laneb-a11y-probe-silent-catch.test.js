/**
 * [LaneB 2026-11-10] Pin tests — a11y-bridge availability-probe silent catch (Bible §5).
 *
 * Pins two fixes against regression (someone re-silencing the catch):
 *   1. a11y-bridge.js isAvailable(): helper probe failure now counted + warn-once
 *   2. a11y-bridge-windows.js isAvailable(): UIAutomation probe failure ditto
 *
 * Fail-open semantics are pinned EXACTLY:
 *   - probe failure still returns false (never throws, never "available")
 *   - broken helper is now distinguishable from "not installed" (warn line)
 *   - warn fires exactly once per process (counter keeps counting)
 *   - happy path pays zero visibility tax (no warn on successful probe)
 *   - non-Windows platform never probes at all
 */
import { describe, it, expect } from "vitest";
import { A11yBridge, __laneBCounters } from "../../tools/a11y-bridge";
import WindowsA11yBridge from "../../tools/a11y-bridge-windows";

async function captureWarnAsync(fn) {
  const orig = console.warn;
  const calls = [];
  console.warn = (...a) => calls.push(a.join(" "));
  try {
    return { calls, result: await fn() };
  } finally {
    console.warn = orig;
  }
}

describe("[LaneB] a11y-bridge availability probe visibility", () => {
  it("probe failure: returns false + warns ONCE (fail-open unchanged)", async () => {
    const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
    b._exec = async () => {
      throw new Error("helper exploded");
    };
    const { calls, result } = await captureWarnAsync(() => b.isAvailable());
    expect(result).toBe(false);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("availability probe failed");
    expect(__laneBCounters().probeFailures).toBeGreaterThanOrEqual(1);
  });

  it("subsequent probe failures: still false, NO repeat warn (warn-once)", async () => {
    const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
    b._exec = async () => {
      throw new Error("dead again");
    };
    const { calls, result } = await captureWarnAsync(() => b.isAvailable());
    expect(result).toBe(false);
    expect(calls.length).toBe(0);
    expect(__laneBCounters().probeFailures).toBeGreaterThanOrEqual(2);
  });

  it("non-Error throw: still returns false, never throws", async () => {
    const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
    b._exec = async () => {
      throw "string failure";
    };
    const { result } = await captureWarnAsync(() => b.isAvailable());
    expect(result).toBe(false);
  });

  it("happy path: helper reports version → available, zero visibility tax", async () => {
    const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
    b._exec = async () => "a11y-tree v9.9.9";
    const { calls, result } = await captureWarnAsync(() => b.isAvailable());
    expect(result).toBe(true);
    expect(calls.length).toBe(0);
  });

  it("no helperPath: unavailable without probing (pre-existing fail-open pin)", async () => {
    // NOTE: constructor discovers repo-bundled helper via fallback locations, so
    // we clear helperPath post-construction to pin the no-helper guard branch.
    const b = new A11yBridge({});
    b.helperPath = null;
    let probed = false;
    b._exec = async () => {
      probed = true;
      return "a11y-tree v1";
    };
    const { calls, result } = await captureWarnAsync(() => b.isAvailable());
    expect(result).toBe(false);
    expect(probed).toBe(false);
    expect(calls.length).toBe(0);
  });
});

describe("[LaneB] a11y-bridge-windows availability probe visibility", () => {
  it("UIAutomation probe failure: false + warn ONCE + counter", async () => {
    const w = new WindowsA11yBridge({});
    w._isWindows = true; // force probe path on non-Windows CI
    w._runPowerShell = async () => {
      throw new Error("ps dead");
    };
    const { calls, result } = await captureWarnAsync(() => w.isAvailable());
    expect(result).toBe(false);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("UIAutomation");
    expect(WindowsA11yBridge.__laneBCounters().probeFailures).toBeGreaterThanOrEqual(1);
  });

  it("happy path: PowerShell OK → available, no warn", async () => {
    const w = new WindowsA11yBridge({});
    w._isWindows = true;
    w._runPowerShell = async () => "UIAutomation OK";
    const { calls, result } = await captureWarnAsync(() => w.isAvailable());
    expect(result).toBe(true);
    expect(calls.length).toBe(0);
  });

  it("non-Windows platform: unavailable WITHOUT probing (fail-open pin)", async () => {
    if (process.platform === "win32") return; // pin is for non-Windows behaviour
    const w = new WindowsA11yBridge({});
    let probed = false;
    w._runPowerShell = async () => {
      probed = true;
      return "UIAutomation OK";
    };
    const { calls, result } = await captureWarnAsync(() => w.isAvailable());
    expect(result).toBe(false);
    expect(probed).toBe(false);
    expect(calls.length).toBe(0);
  });
});
