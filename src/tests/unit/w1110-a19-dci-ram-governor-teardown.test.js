// W1110-A19 — DCI RAM governor had a live timer with ZERO release path.
//
// Defect (found by AME timer-lifecycle sweep, main ec5de5b92):
//   src/memory-dci-pure/semantic.js `_startRamGovernor(log, owner)` arms a
//   module-scoped 2s setInterval. It had:
//     - an idempotency guard (`if (_ramCheckTimer) return;`)  ✅
//     - unref()                                                ✅
//     - NO clearInterval anywhere, NO stop export, NO dispose  ❌
//   Worse: the tick closure captured `owner`, so the FIRST DCISemantic
//   instance stayed strongly reachable from a module-level timer forever —
//   and every later init() was silently ignored (no owner rebind), so the
//   heartbeat logged through a dead instance's log/db after hot-restart.
//   Both existing censuses are structurally blind here:
//     - audit-interval-leaks.js only flags *discarded* handles (this one is bound)
//     - audit-timer-async-callback.cjs only flags async callbacks without try
//
// Pinned here:
//   A19-1  teardown API exists and is exported
//   A19-2  arm returns settle-once true/false and rebinds owner (no retention)
//   A19-3  double arm => exactly ONE live interval
//   A19-4  stop is settle-once (true then false) and clears derived state
//   A19-5  after stop, nothing ticks
//   A19-6  dispose() releases the module timer
//   A19-7  source anti-regression: owner must NOT be closed over
"use strict";

const fs = require("fs");
const path = require("path");

const sem = require("../../memory-dci-pure/semantic.js");
const SRC = path.join(__dirname, "..", "..", "memory-dci-pure", "semantic.js");
const SRC_TEXT = fs.readFileSync(SRC, "utf8");

const stubLog = () => {
  const lines = [];
  return {
    lines,
    info: (m) => lines.push(["info", m]),
    warn: (m) => lines.push(["warn", m]),
    debug: () => {},
    error: () => {},
  };
};

const owner = (n) => ({ _embedBuffer: new Array(n).fill(0) });

describe("W1110-A19 DCI RAM governor timer teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    if (typeof sem.stopRamGovernor === "function") sem.stopRamGovernor();
  });
  afterEach(() => {
    if (typeof sem.stopRamGovernor === "function") sem.stopRamGovernor();
    vi.useRealTimers();
  });

  it("A19-1 — teardown surface is exported (was entirely absent)", () => {
    expect(typeof sem.stopRamGovernor).toBe("function");
    expect(typeof sem._ramGovernorState).toBe("function");
    expect(typeof sem._startRamGovernor).toBe("function");
  });

  it("A19-2 — arm is settle-once AND rebinds owner instead of retaining the first", () => {
    const a = owner(1);
    const b = owner(7);
    expect(sem._startRamGovernor(stubLog(), a)).toBe(true);
    // Second arm must NOT stack a timer, and must NOT keep owner `a` pinned.
    expect(sem._startRamGovernor(stubLog(), b)).toBe(false);
    const st = sem._ramGovernorState();
    expect(st.armed).toBe(true);
    expect(st.owner).toBe(b); // ← the leak: pre-fix this is still `a`
  });

  it("A19-3 — double arm leaves exactly ONE live interval", () => {
    const base = vi.getTimerCount();
    sem._startRamGovernor(stubLog(), owner(0));
    sem._startRamGovernor(stubLog(), owner(0));
    sem._startRamGovernor(stubLog(), owner(0));
    expect(vi.getTimerCount() - base).toBe(1);
  });

  it("A19-4 — stop is settle-once and resets derived state (stale pause must not survive)", () => {
    sem._startRamGovernor(stubLog(), owner(0));
    expect(sem.stopRamGovernor()).toBe(true);
    expect(sem.stopRamGovernor()).toBe(false); // clean no-op, safe in dispose paths
    const st = sem._ramGovernorState();
    expect(st.armed).toBe(false);
    expect(st.owner).toBe(null);
    expect(st.paused).toBe(false);
    expect(st.ticks).toBe(0);
  });

  it("A19-5 — after stop nothing ticks any more (handle is really released)", () => {
    sem._startRamGovernor(stubLog(), owner(0));
    const before = vi.getTimerCount();
    expect(before).toBeGreaterThan(0);
    sem.stopRamGovernor();
    const ticksAtStop = sem._ramGovernorState().ticks;
    vi.advanceTimersByTime(30000); // 15 governor periods
    expect(sem._ramGovernorState().ticks).toBe(ticksAtStop);
  });

  it("A19-6 — DCISemantic.dispose() releases the module-level timer", () => {
    expect(typeof sem.DCISemantic.prototype.dispose).toBe("function");
    const inst = new sem.DCISemantic();
    inst._log = stubLog();
    // arm through the real code path shape (init() does the same call)
    sem._startRamGovernor(inst._log, inst);
    expect(sem._ramGovernorState().armed).toBe(true);
    expect(inst.dispose()).toBe(true);
    expect(sem._ramGovernorState().armed).toBe(false);
    expect(inst.dispose()).toBe(false); // idempotent
  });

  it("A19-7 — anti-regression: the 2s tick must not close over `owner`/`log`", () => {
    // The arm site must rebind module state before the handle guard…
    expect(/_ramOwner\s*=\s*owner/.test(SRC_TEXT)).toBe(true);
    expect(/_ramLog\s*=\s*log/.test(SRC_TEXT)).toBe(true);
    // …and the tick body must read the rebindable state, not the closure args.
    expect(/const\s+owner\s*=\s*_ramOwner/.test(SRC_TEXT)).toBe(true);
    expect(/const\s+log\s*=\s*_ramLog/.test(SRC_TEXT)).toBe(true);
    // And a real release path must exist.
    expect(/clearInterval\(_ramCheckTimer\)/.test(SRC_TEXT)).toBe(true);
    // Guard: the old bare `if (_ramCheckTimer) return;` (owner-pinning) must be gone.
    expect(/if\s*\(_ramCheckTimer\)\s*return;\s*\n\s*_ramCheckTimer\s*=\s*setInterval/.test(SRC_TEXT)).toBe(false);
  });
});
