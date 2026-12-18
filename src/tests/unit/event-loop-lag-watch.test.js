/**
 * [w1132a] event-loop lag watch — pure-core tests.
 *
 * The freeze itself cannot be faked in CI, so the contract under test is the decision
 * logic: which samples count as a spike, what the record carries, that the ring is
 * bounded, and that the timer shell degrades instead of throwing when the monitor is
 * unavailable. Real freezes are what `main.log` gets `[freeze] ...` lines for.
 */
import { describe, expect, it, vi } from "vitest";
const {
  createLagWatch,
  startLagWatch,
  tallyResources,
  THRESHOLD_DEFAULT_MS,
} = require("../../runtime/util/event-loop-lag-watch.js");

const ok = (maxMs = 30) => ({
  maxMs,
  p99Ms: maxMs / 2,
  meanMs: maxMs / 4,
  rssMb: 400.4,
  heapMb: 120.6,
  uptimeS: 90,
  resources: ["Timeout", "Timeout", "FSReqCallback"],
});

describe("[w1132a] event-loop lag watch", () => {
  it("defaults to a 1500ms threshold", () => {
    expect(THRESHOLD_DEFAULT_MS).toBe(1500);
    expect(createLagWatch().thresholdMs).toBe(1500);
  });

  it("ignores lag the user does not feel, but still counts the sample", () => {
    const w = createLagWatch();
    expect(w.evaluate(ok(300))).toBeNull();
    expect(w.snapshot().samples).toBe(1);
    expect(w.snapshot().spikes).toBe(0);
    expect(w.snapshot().worstMs).toBe(300);
  });

  it("records a spike with the fields a postmortem needs", () => {
    const w = createLagWatch({ now: () => 1730000000000 });
    const rec = w.evaluate({ ...ok(4321.27), driftMs: 4321.27 });
    expect(rec).not.toBeNull();
    expect(rec.maxMs).toBe(4321.3);
    expect(rec.driftMs).toBe(4321.3);
    expect(rec.at).toBe("2024-10-27T03:33:20.000Z");
    expect(rec.rssMb).toBe(400);
    expect(rec.heapMb).toBe(121);
    expect(rec.uptimeS).toBe(90);
    expect(rec.resources).toEqual({ Timeout: 2, FSReqCallback: 1 });
  });

  it("names drift in the line when the spike came from a late timer (the real freeze path)", () => {
    const w = createLagWatch({ now: () => 0 });
    const line = w.format(w.evaluate({ ...ok(2400), driftMs: 2400 }));
    expect(line).toContain("(drift 2400ms,");
  });

  it("a synchronous block is caught by timer drift, which the histogram under-reports", () => {
    vi.useFakeTimers();
    try {
      const logger = { warn: vi.fn(), debug: vi.fn() };
      // Histogram seen on this box during a 2.4s block: 31ms. It proves nothing.
      const monitor = { max: 31e6, mean: 1e6, percentile: () => 20e6, reset() {}, enable() {}, disable() {} };
      const h = startLagWatch({ logger, monitorFactory: () => monitor, intervalMs: 500 });
      vi.advanceTimersByTime(500);
      expect(logger.warn).not.toHaveBeenCalled();
      // The app is blocked for 2.2s: wall clock jumps, the timer fires late.
      vi.setSystemTime(Date.now() + 2200);
      vi.advanceTimersByTime(500);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const line = String(logger.warn.mock.calls[0][0]);
      expect(line).toContain("[freeze] lag");
      expect(line).toContain("drift ");
      h.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resyncs after a block so the next sample is not a phantom spike", () => {
    vi.useFakeTimers();
    try {
      const logger = { warn: vi.fn(), debug: vi.fn() };
      const monitor = { max: 1e6, mean: 1e6, percentile: () => 1e6, reset() {}, enable() {}, disable() {} };
      const h = startLagWatch({ logger, monitorFactory: () => monitor, intervalMs: 500 });
      vi.setSystemTime(Date.now() + 5000); // one long block
      vi.advanceTimersByTime(500);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(500); // back to normal
      expect(logger.warn).toHaveBeenCalledTimes(1);
      h.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("threshold boundary is inclusive (>= threshold is a spike)", () => {
    const w = createLagWatch({ thresholdMs: 1000 });
    expect(w.evaluate(ok(999.9))).toBeNull();
    expect(w.evaluate(ok(1000))).not.toBeNull();
  });

  it("keeps the ring bounded and ordered oldest→newest", () => {
    const w = createLagWatch({ thresholdMs: 1, keep: 3 });
    for (const ms of [10, 20, 30, 40, 50]) w.evaluate(ok(ms));
    const recent = w.snapshot().recent;
    expect(recent).toHaveLength(3);
    expect(recent.map((r) => r.maxMs)).toEqual([30, 40, 50]);
    expect(w.snapshot().spikes).toBe(5);
    expect(w.snapshot().worstMs).toBe(50);
  });

  it("formats one greppable line, with handles when known", () => {
    const w = createLagWatch({ now: () => 0 });
    const line = w.format(w.evaluate(ok(2000)));
    expect(line.startsWith("[freeze] lag 2000ms")).toBe(true);
    expect(line).toContain("handles Timeoutx2,FSReqCallbackx1");
  });

  it("format tolerates a record with no handle data", () => {
    const w = createLagWatch({ now: () => 0 });
    const rec = w.evaluate({ ...ok(3000), resources: undefined });
    expect(w.format(rec)).not.toContain("handles");
  });

  it("tallyResources survives junk input", () => {
    expect(tallyResources(null)).toEqual({});
    expect(tallyResources([null, "", 42, "Timeout"])).toEqual({ Timeout: 1 });
  });

  it("timer shell samples the monitor, resets it, and logs only spikes", () => {
    vi.useFakeTimers();
    try {
      const calls = { reset: 0, disabled: 0 };
      const logger = { warn: vi.fn(), debug: vi.fn() };
      const monitor = {
        max: 5e6, // 5ms
        mean: 1e6,
        percentile: () => 2e6,
        reset: () => {
          calls.reset += 1;
        },
        enable: () => {},
        disable: () => {
          calls.disabled += 1;
        },
      };
      const h = startLagWatch({ logger, monitorFactory: () => monitor, intervalMs: 1000 });
      vi.advanceTimersByTime(3000);
      expect(h.snapshot().samples).toBe(3);
      expect(calls.reset).toBe(3);
      expect(logger.warn).not.toHaveBeenCalled();

      // Now a real freeze: 3.2s of lag on the next read.
      monitor.max = 3200e6;
      vi.advanceTimersByTime(1000);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(String(logger.warn.mock.calls[0][0])).toContain("[freeze] lag 3200ms");

      h.stop();
      expect(calls.disabled).toBe(1);
      h.stop(); // idempotent
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns null instead of throwing when the monitor cannot be created", () => {
    const logger = { warn: vi.fn(), debug: vi.fn() };
    const h = startLagWatch({
      logger,
      monitorFactory: () => {
        throw new Error("no perf_hooks");
      },
    });
    expect(h).toBeNull();
    expect(logger.debug).toHaveBeenCalled();
  });

  it("a throwing sample never escapes the interval", () => {
    vi.useFakeTimers();
    try {
      const logger = { warn: vi.fn(), debug: vi.fn() };
      const monitor = {
        get max() {
          throw new Error("boom");
        },
        reset: () => {},
        enable: () => {},
        disable: () => {},
      };
      const h = startLagWatch({ logger, monitorFactory: () => monitor, intervalMs: 500 });
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
      expect(logger.debug).toHaveBeenCalled();
      h.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
