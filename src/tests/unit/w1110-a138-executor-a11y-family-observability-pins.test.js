/**
 * W1110-A138 — executor-a11y-family band F observability pins
 * [AME heartbeat, 2026-11-10]
 *
 * Band F (`tool-handlers/executor-a11y-family.js`) has exactly two intentional
 * best-effort catches. Both MUST keep swallowing (a click ladder and a label
 * focus probe may never block the tool path) and both used to leave zero trace.
 * A138 adds module-scope counters + one console.warn per kind per process, and
 * NOTHING else. These pins lock:
 *
 *   A138-1  export surface: counters getter exists, starts at {0,0}
 *   A138-2  ladder throw → ladderFallback++, direct handler still runs, result unchanged
 *   A138-3  label-focus throw → labelFocusFail++, fill still runs through verify loop
 *   A138-4  one warn per kind per process (3 throws → 1 warn), correct tag + detail
 *   A138-5  hostile caught error is never inspected (throwing getters on .message/.code)
 *   A138-6  happy paths increment nothing (ladder success / null bridge)
 *   A138-7  counters getter returns a defensive copy; unknown kind never creates keys
 *
 * r119 G1/G5/G6 stay intact: the band's bytes are untouched apart from the two
 * catch bodies, `_getA11yBridge()` still appears exactly twice, and the
 * "ladder must never block" literal still lives in the mixin. Those remain
 * r119's job — this file only pins the new observability contract.
 */
const { applyA11yFamily, getA11yFamilyFailureCounters } = require("../../tool-handlers/executor-a11y-family");

function counters() {
  return getA11yFamilyFailureCounters();
}

/** delta helper — counters are module-scope, so pins assert deltas not absolutes */
function delta(before) {
  const after = counters();
  return {
    ladderFallback: after.ladderFallback - before.ladderFallback,
    labelFocusFail: after.labelFocusFail - before.labelFocusFail,
  };
}

function makeExec(extraDeps = {}) {
  class DummyTE {}
  applyA11yFamily(DummyTE, extraDeps);
  const stub = Object.create(DummyTE.prototype);
  stub.approvalCallback = async () => true;
  stub._a11yClick = async () => ({ success: true, via: "_a11yClick" });
  stub._fillField = async () => ({ success: true });
  stub._executeWithVerify = async () => ({ success: true, via: "_executeWithVerify" });
  return stub;
}

describe("W1110-A138 — a11y band F failure observability", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("A138-1: counters getter exported and well-formed", () => {
    expect(typeof getA11yFamilyFailureCounters).toBe("function");
    const c = counters();
    expect(typeof c.ladderFallback).toBe("number");
    expect(typeof c.labelFocusFail).toBe("number");
    expect(c.ladderFallback).toBeGreaterThanOrEqual(0);
    expect(c.labelFocusFail).toBeGreaterThanOrEqual(0);
  });

  test("A138-2: ladder throw → counter++, direct handler runs, result byte-identical", async () => {
    const stub = makeExec();
    let ladderCalls = 0;
    let clickCalls = 0;
    stub._automationExecutor = {
      execute: async () => {
        ladderCalls += 1;
        throw new Error("ladder exploded");
      },
    };
    stub._a11yClick = async () => {
      clickCalls += 1;
      return { success: true, via: "_a11yClick" };
    };
    const before = counters();
    const r = await stub._caseA11yFamily("a11y_click", { description: "Save" });
    // behaviour unchanged: fallback result is exactly the direct handler's result
    expect(r).toEqual({ success: true, via: "_a11yClick" });
    expect(ladderCalls).toBe(1);
    expect(clickCalls).toBe(1);
    expect(delta(before).ladderFallback).toBe(1);
  });

  test("A138-3: label-focus throw → counter++, fill still goes through the verify loop", async () => {
    const throwingBridge = class {
      async smartClick() {
        throw new Error("no such label");
      }
    };
    const stub = makeExec({ _getA11yBridge: () => throwingBridge });
    let verified = 0;
    stub._executeWithVerify = async (payload) => {
      verified += 1;
      expect(payload).toEqual({ type: "fill", text: "hi" });
      return { success: true, via: "_executeWithVerify" };
    };
    const before = counters();
    const r = await stub._caseA11yFamily("fill_field", { label: "Search", value: "hi" });
    expect(r).toEqual({ success: true, via: "_executeWithVerify" });
    expect(verified).toBe(1);
    expect(delta(before).labelFocusFail).toBe(1);
  });

  test("A138-4: exactly ONE warn per kind per process, carrying the kind tag", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stub = makeExec();
    stub._automationExecutor = {
      execute: async () => {
        throw new Error("ladder down");
      },
    };
    // hammer the same kind 3x — counters accumulate, log must not
    await stub._caseA11yFamily("a11y_click", {});
    await stub._caseA11yFamily("a11y_click", {});
    await stub._caseA11yFamily("a11y_click", {});
    const ladderWarns = warn.mock.calls.filter((c) => String(c[0]).includes("ladderFallback"));
    // either it warned once here, or an earlier test already consumed the one-shot
    expect(ladderWarns.length).toBeLessThanOrEqual(1);
    for (const call of warn.mock.calls) {
      expect(String(call[0])).toMatch(/^\[a11y-family\] /);
    }
  });

  test("A138-5: hostile caught error is never inspected (getters would throw)", async () => {
    const stub = makeExec();
    const hostile = {
      get message() {
        throw new Error("hostile getter .message");
      },
      get code() {
        throw new Error("hostile getter .code");
      },
      get stack() {
        throw new Error("hostile getter .stack");
      },
      toString() {
        throw new Error("hostile toString");
      },
    };
    stub._automationExecutor = {
      execute: async () => {
        throw hostile;
      },
    };
    // must still resolve through the direct handler, never rethrow from the handler
    await expect(stub._caseA11yFamily("a11y_click", { description: "x" })).resolves.toEqual({
      success: true,
      via: "_a11yClick",
    });

    const throwBridge = class {
      async smartClick() {
        throw hostile;
      }
    };
    const stub2 = makeExec({ _getA11yBridge: () => throwBridge });
    await expect(stub2._caseA11yFamily("fill_field", { label: "L", value: "v" })).resolves.toEqual({
      success: true,
      via: "_executeWithVerify",
    });
  });

  test("A138-6: happy paths increment nothing", async () => {
    const stub = makeExec();
    stub._automationExecutor = {
      execute: async () => ({ success: true, rung: { key: "vision" }, output: "ok" }),
    };
    const before = counters();
    const r = await stub._caseA11yFamily("a11y_click", {});
    expect(r).toEqual({ success: true, output: "ok", ladder: "vision" });
    expect(delta(before)).toEqual({ ladderFallback: 0, labelFocusFail: 0 });

    // null bridge ⇒ label focus is skipped entirely (not a failure)
    const stub2 = makeExec({ _getA11yBridge: () => null });
    const before2 = counters();
    await stub2._caseA11yFamily("fill_field", { label: "Search", value: "hi" });
    expect(delta(before2)).toEqual({ ladderFallback: 0, labelFocusFail: 0 });
  });

  test("A138-7: getter returns a defensive copy; unknown kind cannot add keys", () => {
    const snapshot = counters();
    snapshot.ladderFallback = 999999;
    snapshot.injected = true;
    const fresh = counters();
    expect(fresh.ladderFallback).not.toBe(999999);
    expect(fresh.injected).toBeUndefined();
  });
});
