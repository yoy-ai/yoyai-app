// [W1110 2026-11-10] Pin test — ctor-init silent-catch sweep.
//
// WHAT THIS PINS
// tool-executor-ctor-family.js `_initCore()` is a chain of `try { … } catch { this.X = null }`
// blocks. Swallowing errors there is CORRECT (init must never throw) but the a11y
// prewarm block was also *silent*: a failed prewarm/keepAlive left zero trace, so the
// first automation call silently paid the cold cost (1082ms vs 225ms warm) forever.
//
// The fix routes every init degradation through noteInitDegraded() — one bounded,
// never-throw sink with a per-key tally. These tests pin both the structure (no EMPTY
// catch may come back) and the behaviour (each failure path is actually recorded).

import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(__dirname, "../../tool-executor-ctor-family.js");
const mod = require(SRC);

// ── helpers ────────────────────────────────────────────────────────────────

function makeExecutor() {
  // Minimal stand-in: the helpers only need an object to hang state on.
  return {};
}

function readSource() {
  return fs.readFileSync(SRC, "utf8");
}

// Build a ToolExecutor prototype with _initCore applied, using inert deps so that
// only the a11y prewarm block has anything interesting to do.
function buildToolExecutor(A11yBridgeStub) {
  function ToolExecutor(options) {
    ToolExecutor.prototype._initCore.call(this, options);
  }
  mod.applyCtorFamily(ToolExecutor, {
    DesktopSafetyManager: null,
    ActionVerifier: null,
    A11yBridge: A11yBridgeStub,
    VisionClient: null,
    PerceptionRouter: null,
    createTelemetryLogger: () => ({ log: () => {}, event: () => {} }),
    nut: {
      loadNutJs: () => {},
      nutKey: {},
      nutMouse: {},
      nutKeyboard: {},
      nutScreen: {},
      nutStraightTo: {},
      nutPoint: {},
      nutButton: {},
      getNutKey: () => {},
      nutLoaded: true,
    },
  });
  return ToolExecutor;
}

// ── 1. STRUCTURAL PINS ─────────────────────────────────────────────────────

describe("W1110 ctor-init structural pins", () => {
  it("has zero truly-EMPTY catches in the source", () => {
    const src = readSource();
    // Only a body with NOTHING in it counts as EMPTY — same rule as
    // scripts/audit-silent-catch.cjs. A body holding an explanatory comment
    // (e.g. `/* non-fatal — direct path unchanged */`) is a deliberate,
    // documented decision and must NOT be flagged here.
    const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
    const hits = src.match(emptyCatch) || [];
    expect(hits).toEqual([]);
  });

  it("has no silently-swallowed promise rejection (`.catch(() => {})`)", () => {
    const src = readSource();
    expect(src).not.toMatch(/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/);
  });

  it("exports the diagnostic sink and its bound", () => {
    expect(typeof mod.noteInitDegraded).toBe("function");
    expect(typeof mod.INIT_DEGRADED_WARN_LIMIT).toBe("number");
    expect(mod.INIT_DEGRADED_WARN_LIMIT).toBeGreaterThan(0);
  });

  it("wires the a11y prewarm failure paths through the sink (not dead code)", () => {
    const src = readSource();
    expect(src).toContain("a11y-prewarm");
    expect(src).toContain("a11y-prewarm-async");
    expect(src).toContain("a11y-keepalive");
    expect(src).toContain("vision-specialist-router");
  });

  it("exposes getInitDegraded / resetInitDegraded on the prototype", () => {
    const TE = buildToolExecutor(null);
    expect(typeof TE.prototype.getInitDegraded).toBe("function");
    expect(typeof TE.prototype.resetInitDegraded).toBe("function");
  });
});

// ── 2. SINK BEHAVIOUR ──────────────────────────────────────────────────────

describe("W1110 noteInitDegraded behaviour", () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("records a tally and warns exactly once per key", () => {
    const ex = makeExecutor();
    mod.noteInitDegraded(ex, "a11y-prewarm", new Error("spawn ENOENT"));
    mod.noteInitDegraded(ex, "a11y-prewarm", new Error("second"));
    mod.noteInitDegraded(ex, "a11y-prewarm", new Error("third"));

    const tally = ex._initDegraded["a11y-prewarm"];
    expect(tally.count).toBe(3);
    expect(tally.firstReason).toBe("spawn ENOENT");
    expect(tally.lastReason).toBe("third");
    // bounded: 3 failures of the same key must NOT produce 3 warnings (no log flood)
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("warns once per distinct key and then goes quiet past the bound", () => {
    const ex = makeExecutor();
    for (let i = 0; i < mod.INIT_DEGRADED_WARN_LIMIT + 5; i++) {
      mod.noteInitDegraded(ex, `k${i}`, new Error("x"));
    }
    expect(warnSpy.mock.calls.length).toBeLessThanOrEqual(mod.INIT_DEGRADED_WARN_LIMIT);
    // but every key is still counted — quiet is not the same as lost
    expect(Object.keys(ex._initDegraded).length).toBe(mod.INIT_DEGRADED_WARN_LIMIT + 5);
  });

  it("never throws, even for a hostile error object", () => {
    const ex = makeExecutor();
    const hostile = {
      get message() {
        throw new Error("boom in getter");
      },
    };
    expect(() => mod.noteInitDegraded(ex, "hostile", hostile)).not.toThrow();
    expect(ex._initDegraded["hostile"].count).toBe(1);
  });

  it("never throws when the executor itself is frozen", () => {
    const ex = Object.freeze({});
    expect(() => mod.noteInitDegraded(ex, "frozen", new Error("x"))).not.toThrow();
  });

  it("getInitDegraded returns a copy that cannot mutate live state", () => {
    const TE = buildToolExecutor(null);
    const ex = new TE({});
    mod.noteInitDegraded(ex, "a11y-keepalive", new Error("boom"));

    const snapshot = ex.getInitDegraded();
    expect(snapshot["a11y-keepalive"].count).toBe(1);
    snapshot["a11y-keepalive"].count = 999;
    expect(ex.getInitDegraded()["a11y-keepalive"].count).toBe(1);
  });

  it("resetInitDegraded clears the tally", () => {
    const TE = buildToolExecutor(null);
    const ex = new TE({});
    mod.noteInitDegraded(ex, "a11y-prewarm", new Error("boom"));
    expect(Object.keys(ex.getInitDegraded()).length).toBe(1);
    ex.resetInitDegraded();
    expect(ex.getInitDegraded()).toEqual({});
  });
});

// ── 3. INTEGRATION — the real failure paths ────────────────────────────────

describe("W1110 a11y prewarm failure is no longer silent", () => {
  let warnSpy;
  beforeEach(() => {
    vi.useFakeTimers();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warnSpy.mockRestore();
  });

  it("records a11y-prewarm + a11y-keepalive when both throw (was: total silence)", () => {
    class A11yBridgeStub {
      prewarm() {
        throw new Error("worker spawn ENOENT");
      }
      startKeepAlive() {
        throw new Error("keepalive refused");
      }
    }
    const TE = buildToolExecutor(A11yBridgeStub);
    const ex = new TE({});

    // prewarm is deferred 2500ms into boot idle
    expect(ex.getInitDegraded()).toEqual({});
    vi.advanceTimersByTime(2500);

    const tally = ex.getInitDegraded();
    expect(tally["a11y-prewarm"]).toBeDefined();
    expect(tally["a11y-prewarm"].lastReason).toBe("worker spawn ENOENT");
    expect(tally["a11y-keepalive"]).toBeDefined();
    expect(tally["a11y-keepalive"].lastReason).toBe("keepalive refused");
    expect(warnSpy).toHaveBeenCalled();
  });

  it("records a11y-prewarm-async when prewarm rejects (was: .catch(() => {}))", async () => {
    class A11yBridgeStub {
      prewarm() {
        return Promise.reject(new Error("async spawn failed"));
      }
      startKeepAlive() {
        /* fine */
      }
    }
    const TE = buildToolExecutor(A11yBridgeStub);
    const ex = new TE({});
    vi.advanceTimersByTime(2500);
    await vi.runAllTicks?.();
    await Promise.resolve();
    await Promise.resolve();

    const tally = ex.getInitDegraded();
    expect(tally["a11y-prewarm-async"]).toBeDefined();
    expect(tally["a11y-prewarm-async"].lastReason).toBe("async spawn failed");
  });

  it("stays quiet when the bridge is healthy (no false alarms)", () => {
    class A11yBridgeStub {
      prewarm() {
        return Promise.resolve();
      }
      startKeepAlive() {}
    }
    const TE = buildToolExecutor(A11yBridgeStub);
    const ex = new TE({});
    vi.advanceTimersByTime(2500);

    expect(ex.getInitDegraded()).toEqual({});
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("does not throw out of _initCore when the bridge explodes", () => {
    class A11yBridgeStub {
      prewarm() {
        throw new Error("hard fail");
      }
      startKeepAlive() {
        throw new Error("hard fail");
      }
    }
    const TE = buildToolExecutor(A11yBridgeStub);
    expect(() => new TE({})).not.toThrow();
  });
});
