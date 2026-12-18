/**
 * [LaneB 2026-11-09 §5] Pin: MissionHost presentation/observability sinks
 * must NEVER break the chain (no-throw contract) but must NEVER be silent —
 * every failure counts (host.emitErrors) and reaches onEmitError / warn-once.
 *
 * Covers the 3 surfaced silent-catches in runtime-bridge.js:
 *   - run() dedup presentation  (run.dedup)
 *   - _emit() scheduler.emit    (emit.scheduler)  — mission-event stream
 *   - _emit() formatHeartbeat/_notify (emit.notify) — G13/P1 progress line
 */
import { describe, it, expect, vi } from "vitest";
import { MissionHost } from "../../../src/runtime/ame/runtime-bridge.js";

function makeHost(opts = {}) {
  return new MissionHost({
    // default: no scheduler, no-op notify — tests override what they probe
    ...opts,
  });
}

describe("LaneB §5: runtime-bridge presentation sink surfacing", () => {
  it("counts emit.scheduler failures and calls onEmitError (mission-event stream)", () => {
    const seen = [];
    const boom = new Error("scheduler sink exploded");
    const host = makeHost({
      scheduler: {
        emit: () => {
          throw boom;
        },
      },
      onEmitError: (where, err) => seen.push([where, err]),
    });
    expect(() => host._emit({ type: "unit-done" })).not.toThrow();
    expect(host.emitErrors).toBe(1);
    expect(seen).toEqual([["emit.scheduler", boom]]);
  });

  it("counts emit.notify failures (G13/P1 progress line) without breaking _emit", () => {
    const seen = [];
    const host = makeHost({
      notify: () => {
        throw new Error("notify dead");
      },
      onEmitError: (where, err) => seen.push([where, String(err.message)]),
    });
    // genuine-progress event → formatHeartbeat returns a line → notify throws
    const ev = { type: "unit-done", missionId: "m1", unit: { title: "u" }, counts: { done: 1, total: 3 } };
    expect(() => host._emit(ev)).not.toThrow();
    expect(host.emitErrors).toBe(1);
    expect(seen).toEqual([["emit.notify", "notify dead"]]);
  });

  it("run() dedup presentation failure is counted, duplicate still returns the SAME promise", async () => {
    const seen = [];
    // a mission already in flight whose notify explodes inside dedupCheck path
    const host = makeHost({
      notify: () => {
        throw new Error("notify dead on dedup");
      },
      onEmitError: (where, err) => seen.push([where, String(err.message)]),
    });
    const fake = Promise.resolve({ missionId: "m1", ok: true });
    host._active.set("m1", fake);
    const again = host.run({ missionId: "m1" });
    expect(again).toBe(fake); // dedup contract intact
    expect(host.emitErrors).toBe(1);
    expect(seen).toEqual([["run.dedup", "notify dead on dedup"]]);
  });

  it("default path = bounded warn-once (no hook, no throw, subsequent failures stay counted)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const host = makeHost({
        scheduler: {
          emit: () => {
            throw new Error("x");
          },
        },
      });
      host._emit({ type: "unit-done" });
      host._emit({ type: "unit-done" });
      host._emit({ type: "unit-done" });
      expect(host.emitErrors).toBe(3); // every failure counted
      expect(warn).toHaveBeenCalledTimes(1); // but noise bounded to one line
      expect(warn.mock.calls[0][0]).toContain("emit.scheduler");
    } finally {
      warn.mockRestore();
    }
  });

  it("clean path: zero counters, no warn, onEmitError untouched", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onEmitError = vi.fn();
    try {
      const host = makeHost({
        scheduler: { emit: () => {} },
        notify: () => {},
        onEmitError,
      });
      host._emit({ type: "unit-done", missionId: "m1", unit: { title: "u" }, counts: { done: 1, total: 2 } });
      expect(host.emitErrors).toBe(0);
      expect(warn).not.toHaveBeenCalled();
      expect(onEmitError).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("a throwing onEmitError hook itself can never break the chain", () => {
    const host = makeHost({
      scheduler: {
        emit: () => {
          throw new Error("sink");
        },
      },
      onEmitError: () => {
        throw new Error("hook itself broken");
      },
    });
    expect(() => host._emit({ type: "unit-done" })).not.toThrow();
    expect(host.emitErrors).toBe(1);
  });
});
