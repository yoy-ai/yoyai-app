// P3-126 regression pins — [2026-10-31] RAM governor was silently dead (NaN).
//
// Incident (Mini2, Fay, 2026-10-31): the agent process died of
//   FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory
// at ~3.9GB heap, then was relaunched by keep-agents — every ~30 minutes
// (11:01, 11:32, …). Every crash aborted an in-flight turn (user-stop /
// white-turn class failures in failure-log).
//
// The embed drain is supposed to stop under memory pressure ("RAM Governor"):
//   pause  when heap${USED}% >= 75
//   resume when heap${USED}% <= 55
// but _heapUsedPct() divided by `process.memoryUsage().heapLimit`, a field Node
// does not expose. The division yielded NaN, every comparison against 75 was
// therefore false, the governor NEVER paused, and getQueueStatus() reported
// `heapPct: null` (NaN serialises to null) — an invisible safety valve.
//
// Pinned here:
//   A) computeHeapPct() never returns NaN; uses the real V8 limit
//      (v8.getHeapStatistics().heap_size_limit) and falls back to RSS/totalmem.
//   B) governorAction() pauses/resumes on the documented thresholds only.
//   C) _heapUsedPct() returns a finite integer 0..100 on the live process.
//   D) semantic.js must not reference the non-existent `heapLimit` field again.
"use strict";

const fs = require("fs");
const path = require("path");

const sem = require("../../memory-dci-pure/semantic.js");

const SEMANTIC_SRC = path.join(__dirname, "..", "..", "memory-dci-pure", "semantic.js");

describe("P3-126 RAM governor heap percentage", () => {
  it("A1 — computes a real percentage from a real limit", () => {
    expect(sem.computeHeapPct(512 * 1024 * 1024, 4096 * 1024 * 1024)).toBe(13);
    expect(sem.computeHeapPct(4096 * 1024 * 1024, 4096 * 1024 * 1024)).toBe(100);
  });

  it("A2 — never returns NaN when the limit is missing (the original bug)", () => {
    // Exactly the old shape: heapUsed / undefined → NaN
    const pct = sem.computeHeapPct(512 * 1024 * 1024, undefined, undefined, undefined);
    expect(Number.isFinite(pct)).toBe(true);
    expect(pct).toBe(0);
    expect(Number.isNaN(pct)).toBe(false);
  });

  it("A3 — falls back to RSS vs physical RAM when the V8 limit is unusable", () => {
    expect(sem.computeHeapPct(2 * 1024 ** 3, 0, 4 * 1024 ** 3, 16 * 1024 ** 3)).toBe(25);
    // Garbage in → 0 out, never NaN/Infinity
    expect(sem.computeHeapPct(NaN, NaN, NaN, NaN)).toBe(0);
    expect(sem.computeHeapPct(Infinity, Infinity, Infinity, Infinity)).toBe(0);
  });

  it("A4 — clamps negatives to 0", () => {
    expect(sem.computeHeapPct(-5, 100)).toBe(0);
  });

  it("B1 — governor pauses at/above the pause threshold", () => {
    expect(sem.governorAction(74, false, 75, 55)).toBe("none");
    expect(sem.governorAction(75, false, 75, 55)).toBe("pause");
    expect(sem.governorAction(91, false, 75, 55)).toBe("pause");
  });

  it("B2 — governor does not re-pause while paused, resumes at/below resume threshold", () => {
    expect(sem.governorAction(80, true, 75, 55)).toBe("none");
    expect(sem.governorAction(56, true, 75, 55)).toBe("none");
    expect(sem.governorAction(55, true, 75, 55)).toBe("resume");
    expect(sem.governorAction(10, true, 75, 55)).toBe("resume");
  });

  it("B3 — non-finite pct never triggers a state change", () => {
    expect(sem.governorAction(NaN, false, 75, 55)).toBe("none");
    expect(sem.governorAction(undefined, true, 75, 55)).toBe("none");
    expect(sem.governorAction(Infinity, false, 75, 55)).toBe("none");
  });

  it("C1 — live _heapUsedPct() is a finite integer within 0..100", () => {
    const pct = sem._heapUsedPct();
    expect(Number.isFinite(pct)).toBe(true);
    expect(Number.isInteger(pct)).toBe(true);
    expect(pct).toBeGreaterThanOrEqual(0);
    expect(pct).toBeLessThanOrEqual(100);
  });

  it("C2 — v8 exposes a usable heap_size_limit (the API we now use)", () => {
    const v8 = require("v8");
    expect(v8.getHeapStatistics().heap_size_limit).toBeGreaterThan(0);
    // and process.memoryUsage() still has no heapLimit field — the old bug
    expect(process.memoryUsage().heapLimit).toBeUndefined();
  });

  it("E1 — heartbeat is logged at INFO, not debug (debug is dropped in prod)", () => {
    // The governor was invisible for months partly because nothing was logged at
    // a level production actually keeps — the ramp must be greppable.
    const src = fs.readFileSync(SEMANTIC_SRC, "utf8");
    expect(/log\.info\(line\)/.test(src)).toBe(true);
    expect(/log\.debug\(line\)/.test(src)).toBe(false);
  });

  it("D1 — semantic.js does not reference the non-existent heapLimit field", () => {
    const src = fs.readFileSync(SEMANTIC_SRC, "utf8");
    expect(/\.heapLimit\b/.test(src)).toBe(false);
    expect(/heap_size_limit/.test(src)).toBe(true);
  });
});
