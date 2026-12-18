"use strict";
/**
 * focus-recovery.test.js — W-E/P2-4b: contract tests (all DI, no real `open`).
 *  1. kill switch -> skipped
 *  2. no expected -> invalid with explicit hint
 *  3. already matching -> recovered immediately, zero rungs acted
 *  4. refocus works -> recovered, verified:true on refocus rung
 *  5. refocus fails, settle recovers -> recovered on settle rung
 *  6. both fail + no telemetry -> unverified (fail-open, ok:true)
 *  7. both fail + popupRisk -> exhausted ok:false, hint forbids blind retry
 *  8. both fail no popup -> exhausted ok:false, names the foreign app
 */
describe("focus-recovery (W-E/P2-4b)", () => {
  const ORIG_ENV = process.env.YOY_DISABLE_FOCUS_RECOVERY;

  function fresh() {
    const modPath = require.resolve("../../tools/focus-recovery");
    if (require.cache[modPath]) delete require.cache[modPath];
    return require("../../tools/focus-recovery");
  }

  function fakeSense(frontApp, events) {
    return {
      status: () => ({ ok: true, state: { focusApp: frontApp, apps: [] } }),
      recentEvents: () => ({ ok: true, events: events || [] }),
    };
  }

  /** sense whose focus changes after N status() reads (simulates open -a latency). */
  function stagedSense(seq) {
    let reads = 0;
    return {
      status: () => {
        const front = seq[Math.min(reads++, seq.length - 1)];
        return { ok: true, state: { focusApp: front, apps: [] } };
      },
      recentEvents: () => ({ ok: true, events: [] }),
    };
  }

  const noWait = async () => {};

  beforeEach(() => {
    delete process.env.YOY_DISABLE_FOCUS_RECOVERY;
  });
  afterEach(() => {
    if (ORIG_ENV === undefined) delete process.env.YOY_DISABLE_FOCUS_RECOVERY;
    else process.env.YOY_DISABLE_FOCUS_RECOVERY = ORIG_ENV;
  });

  test("kill switch -> skipped", async () => {
    process.env.YOY_DISABLE_FOCUS_RECOVERY = "1";
    const { recoverFocus } = fresh();
    const r = await recoverFocus({ expected: "Safari", sense: fakeSense("Finder"), waitFn: noWait });
    expect(r.state).toBe("skipped");
    expect(r.ok).toBe(true);
    expect(r.rungs).toEqual([]);
  });

  test("no expected -> invalid with explicit hint", async () => {
    const { recoverFocus } = fresh();
    const r = await recoverFocus({ sense: fakeSense("Finder"), waitFn: noWait });
    expect(r.state).toBe("invalid");
    expect(r.ok).toBe(false);
    expect(r.hint).toMatch(/expected/i);
  });

  test("already matching -> recovered immediately, no rungs acted", async () => {
    const { recoverFocus } = fresh();
    let refocusCalled = 0;
    const r = await recoverFocus({
      expected: "Safari",
      sense: fakeSense("Safari"),
      refocusFn: async () => {
        refocusCalled++;
        return true;
      },
      waitFn: noWait,
    });
    expect(r.state).toBe("recovered");
    expect(r.ok).toBe(true);
    expect(refocusCalled).toBe(0);
    expect(r.rungs).toEqual([]);
  });

  test("refocus works -> recovered, verified rung", async () => {
    const { recoverFocus } = fresh();
    // reads: s0=Finder -> (refocus) -> s1=Safari
    const r = await recoverFocus({
      expected: "Safari",
      sense: stagedSense(["Finder", "Safari"]),
      refocusFn: async () => true,
      waitFn: noWait,
    });
    expect(r.state).toBe("recovered");
    expect(r.refocused).toBe(true);
    expect(r.rungs).toHaveLength(1);
    expect(r.rungs[0]).toMatchObject({ rung: "refocus", acted: true, verified: true });
    expect(r.hint).toMatch(/re-perceive/i);
  });

  test("refocus fails but settle recovers -> recovered on rung 2", async () => {
    const { recoverFocus } = fresh();
    // reads: s0=Finder -> s1=Finder (refocus no-op) -> settle -> s2=Safari
    const r = await recoverFocus({
      expected: "Safari",
      sense: stagedSense(["Finder", "Finder", "Safari"]),
      refocusFn: async () => false,
      waitFn: noWait,
    });
    expect(r.state).toBe("recovered");
    expect(r.rungs).toHaveLength(2);
    expect(r.rungs[0]).toMatchObject({ rung: "refocus", verified: false });
    expect(r.rungs[1]).toMatchObject({ rung: "settle", verified: true });
  });

  test("both fail + no telemetry -> unverified fail-open", async () => {
    const { recoverFocus } = fresh();
    const r = await recoverFocus({
      expected: "Safari",
      sense: fakeSense(null),
      refocusFn: async () => true,
      waitFn: noWait,
    });
    expect(r.state).toBe("unverified");
    expect(r.ok).toBe(true);
    expect(r.hint).toMatch(/re-perceive/i);
  });

  test("both fail + popupRisk -> exhausted, hint forbids blind retry", async () => {
    const { recoverFocus } = fresh();
    const ev = [{ at: new Date().toISOString(), type: "window_created" }];
    const r = await recoverFocus({
      expected: "Safari",
      sense: fakeSense("Preview", ev),
      refocusFn: async () => false,
      waitFn: noWait,
    });
    expect(r.state).toBe("exhausted");
    expect(r.ok).toBe(false);
    expect(r.popupRisk).toBe(true);
    expect(r.hint).toMatch(/DO NOT blindly retry/i);
    expect(r.hint).toMatch(/popup/i);
  });

  test("both fail no popup -> exhausted, names foreign app", async () => {
    const { recoverFocus } = fresh();
    const r = await recoverFocus({
      expected: "Safari",
      sense: fakeSense("Preview"),
      refocusFn: async () => false,
      waitFn: noWait,
    });
    expect(r.state).toBe("exhausted");
    expect(r.ok).toBe(false);
    expect(r.hint).toContain("Preview");
    expect(r.hint).toMatch(/DO NOT blindly retry/i);
  });
});
