"use strict";
/**
 * focus-guard.test.js — W2/P1-5: contract tests (all DI, no real `open` calls).
 *  1. kill switch -> skip
 *  2. no expected -> ok (visibility only), popupRisk surfaced
 *  3. front matches expected -> ok
 *  4. focus stolen + refocus works -> ok, refocused:true
 *  5. focus stolen + refocus fails -> ok:false, FOCUS_LOST
 *  6. no focus telemetry -> fail-open ok, checked:false
 *  7. guard error -> fail-open ok (never breaks typing)
 */
describe("focus-guard (W2/P1-5)", () => {
  const ORIG_ENV = process.env.YOY_DISABLE_FOCUS_GUARD;

  function fresh() {
    let mod;
    // vitest has NO jest global (r110 lesson) — fresh module load via native
    // require-cache eviction (identical to jest.isolateModules effect).
    const modPath = require.resolve("../../tools/focus-guard");
    if (require.cache[modPath]) delete require.cache[modPath];
    mod = require("../../tools/focus-guard");
    return mod;
  }

  /** Fake sense: fixed focusApp + optional event list. */
  function fakeSense(frontApp, events) {
    return {
      status: () => ({ ok: true, state: { focusApp: frontApp, apps: [] } }),
      recentEvents: () => ({ ok: true, events: events || [] }),
    };
  }

  beforeEach(() => {
    delete process.env.YOY_DISABLE_FOCUS_GUARD;
  });
  afterEach(() => {
    if (ORIG_ENV === undefined) delete process.env.YOY_DISABLE_FOCUS_GUARD;
    else process.env.YOY_DISABLE_FOCUS_GUARD = ORIG_ENV;
  });

  test("kill switch -> skip", async () => {
    process.env.YOY_DISABLE_FOCUS_GUARD = "1";
    const { preActionCheck } = fresh();
    const r = await preActionCheck({ expected: "Safari", sense: fakeSense("Finder") });
    expect(r.skip).toBe("kill-switch");
    expect(r.ok).toBe(true);
  });

  test("no expected -> visibility verdict only", async () => {
    const { preActionCheck } = fresh();
    const r = await preActionCheck({
      sense: fakeSense("Finder", [{ at: new Date().toISOString(), type: "menu_opened" }]),
    });
    expect(r.ok).toBe(true);
    expect(r.checked).toBe(true);
    expect(r.frontmost).toBe("Finder");
    expect(r.popupRisk).toBe(true);
  });

  test("front matches expected -> ok", async () => {
    const { preActionCheck } = fresh();
    const r = await preActionCheck({ expected: ["Safari", "Google Chrome"], sense: fakeSense("Safari") });
    expect(r.ok).toBe(true);
    expect(r.focusLost).toBeUndefined();
  });

  test("stolen + refocus succeeds -> ok, refocused", async () => {
    const { preActionCheck } = fresh();
    let calls = 0;
    const sense = {
      status: () => {
        calls++;
        return { ok: true, state: { focusApp: calls > 1 ? "LibreOffice" : "Finder" } };
      },
      recentEvents: () => ({ ok: true, events: [] }),
    };
    const r = await preActionCheck({ expected: "LibreOffice", sense, refocusFn: async () => true });
    expect(r.ok).toBe(true);
    expect(r.refocused).toBe(true);
    expect(r.frontmost).toBe("LibreOffice");
  });

  test("stolen + refocus fails -> FOCUS_LOST", async () => {
    const { preActionCheck } = fresh();
    const sense = {
      status: () => ({ ok: true, state: { focusApp: "Finder" } }),
      recentEvents: () => ({ ok: true, events: [] }),
    };
    const r = await preActionCheck({ expected: "LibreOffice", sense, refocusFn: async () => false });
    expect(r.ok).toBe(false);
    expect(r.focusLost).toBe(true);
    expect(String(r.detail)).toContain("FOCUS_LOST");
  });

  test("no telemetry -> fail-open", async () => {
    const { preActionCheck } = fresh();
    const r = await preActionCheck({ expected: "Safari", sense: fakeSense(null) });
    expect(r.ok).toBe(true);
    expect(r.checked).toBe(false);
  });

  test("guard error -> fail-open ok", async () => {
    const { preActionCheck } = fresh();
    const bad = {
      status: () => {
        throw new Error("daemon exploded");
      },
      recentEvents: () => ({ ok: true, events: [] }),
    };
    const r = await preActionCheck({ expected: "Safari", sense: bad });
    expect(r.ok).toBe(true);
    expect(r.checked).toBe(false);
  });

  test("lastVerdict records audit trail", async () => {
    const { preActionCheck, lastVerdict } = fresh();
    await preActionCheck({ expected: "Safari", session: "sess-a", sense: fakeSense("Safari") });
    const v = lastVerdict("sess-a");
    expect(v).not.toBeNull();
    expect(v.verdict.ok).toBe(true);
  });
});
