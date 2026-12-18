/**
 * [W1110-A26] Smart Monitor — async timer callbacks guarded + handles unref'd
 *
 * Finding (census `node scripts/audit-timer-async-callback.cjs`, main @ ec5de5b92):
 *   Async timer callbacks: 29 (covered 25)
 *   UNPROTECTED: 4
 *     src/chatroom/matrix.js:156                       setInterval(async ...)
 *     src/mcp/mcp-manager.js:212                       setImmediate(async ...)
 *     src/runtime/routine-agent/smart-monitor.js:200   setInterval(async ...)
 *     src/runtime/routine-agent/smart-monitor.js:210   setTimeout(async ...)
 *
 * The two smart-monitor sites belong to no lane: W1109-C1 (67c2e1b7e) fixed
 * matrix + mcp-manager and explicitly left this file alone, while #1424 shipped
 * the overlap guard here with no async-rejection coverage. Both handles were
 * also un-unref'd, so a node-only require() of this module (routine-agent boot
 * in scripts/tests) was pinned alive by the monitor interval.
 *
 * What is pinned:
 *   1. REJECTION CONTAINED — a rejecting check never escapes the timer callback
 *      (no unhandledRejection in the main process) and the interval keeps
 *      ticking afterwards.
 *   2. SYNC THROW CONTAINED — a toolExecutor that throws synchronously is the
 *      same bounded path, not an uncaught exception inside the tick.
 *   3. SETTLE-ONCE FIRST CHECK — the pending handle is dropped before the check
 *      body runs; stopping mid-flight cannot resurrect a second invocation.
 *   4. UNREF GUARDED — both armed handles pass through a typeof-guarded unref,
 *      so browser/fake-timer shapes cannot throw and node cannot be pinned.
 *   5. CENSUS ZERO for this file — no unguarded async timer callback left.
 *
 * Harness note: production API is initSmartMonitor({ config, toolExecutor,
 * saveFn }) + addMonitor(). There is no `executionFn` — passing an unknown key
 * silently leaves _executionFn null and NO timer is armed, which is exactly how
 * a green-looking pin ends up testing nothing.
 *
 * CommonJS on purpose: same module instance production require() sees.
 */
import { describe, test, expect, vi, afterEach } from "vitest";

const fs = require("fs");
const path = require("path");

const MOD_PATH = "../../runtime/routine-agent/smart-monitor.js";
const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "routine-agent", "smart-monitor.js"), "utf8");

const FIVE_MIN = 5 * 60 * 1000;
const ONE_MIN = 60 * 1000;

function freshConfig() {
  return { timezone: "Australia/Sydney", proactive: { monitors: [] } };
}

afterEach(() => {
  try {
    require(MOD_PATH).stopSmartMonitor();
  } catch (_) {
    /* module never initialised in this test */
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("[W1110-A26] smart-monitor async timer callbacks", () => {
  test("P1: a REJECTING check cannot escape the timer callbacks (no unhandledRejection), interval survives", async () => {
    vi.useFakeTimers();
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);

    const { initSmartMonitor, addMonitor } = require(MOD_PATH);
    let calls = 0;
    initSmartMonitor({
      config: freshConfig(),
      toolExecutor: async () => {
        calls++;
        throw new Error("monitor check exploded");
      },
      saveFn: () => {},
    });
    addMonitor({ type: "custom", label: "p1", intervalMinutes: 1 });

    await vi.advanceTimersByTimeAsync(FIVE_MIN); // first check rejects
    await vi.advanceTimersByTimeAsync(ONE_MIN); // interval tick rejects
    await vi.advanceTimersByTimeAsync(ONE_MIN); // and keeps ticking
    await Promise.resolve();

    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  test("P2: a SYNC-throwing toolExecutor is contained too, and the interval keeps firing", async () => {
    vi.useFakeTimers();
    const unhandled = [];
    const onUnhandled = (e) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);

    const { initSmartMonitor, addMonitor } = require(MOD_PATH);
    let calls = 0;
    initSmartMonitor({
      config: freshConfig(),
      toolExecutor: () => {
        calls++;
        throw new Error("sync explosion");
      },
      saveFn: () => {},
    });
    addMonitor({ type: "custom", label: "p2", intervalMinutes: 1 });

    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    await vi.advanceTimersByTimeAsync(ONE_MIN);
    await vi.advanceTimersByTimeAsync(ONE_MIN);
    await Promise.resolve();

    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(2); // pre-fix: sync throw escaped the tick
  });

  test("P3: first-check handle is dropped before the body runs — stop() mid-flight cannot resurrect it", async () => {
    vi.useFakeTimers();
    const { initSmartMonitor, addMonitor, stopSmartMonitor } = require(MOD_PATH);
    let release;
    const gate = new Promise((r) => (release = r));
    let calls = 0;

    initSmartMonitor({
      config: freshConfig(),
      toolExecutor: async () => {
        calls++;
        await gate;
        return { content: "quiet" };
      },
      saveFn: () => {},
    });
    addMonitor({ type: "custom", label: "p3", intervalMinutes: 120 });

    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    expect(calls).toBe(1); // first check in flight

    stopSmartMonitor();
    release();
    await vi.advanceTimersByTimeAsync(0);

    // nothing re-arms: no interval tick, no zombie first check
    await vi.advanceTimersByTimeAsync(120 * ONE_MIN);
    expect(calls).toBe(1);
  });

  test("P4: both armed handles pass through the typeof-guarded unref helper", () => {
    expect(SRC).toMatch(/function\s+_armUnref\s*\(/);
    expect(SRC).toMatch(/typeof\s+\w+\.unref\s*===\s*["']function["']/);
    // every module-armed timer in this file must be wrapped
    const armed = SRC.match(/(?<!_armUnref\()\b(?:const\s+\w+\s*=\s*)?(setInterval|setTimeout)\(/g) || [];
    const wrapped = SRC.match(/_armUnref\(\s*(?:\n\s*)?(setInterval|setTimeout)\(/g) || [];
    expect(wrapped.length).toBe(2);
    expect(SRC).toMatch(/_timers\.set\(monitor\.id,\s*timer\)/);
    expect(SRC).toMatch(/_firstCheckTimers\.set\(monitor\.id,\s*firstCheck\)/);
  });

  test("P5: census stays at zero UNPROTECTED async timer callbacks for this file", () => {
    // audit-timer-async-callback.cjs: a callback is COVERED only when its own
    // body holds a top-level try. Pin that shape for both async sites.
    const deComment = SRC.replace(/^\s*\/\/.*$/gm, "");
    const sites = deComment.split(/(?:setInterval|setTimeout)\(\s*async/g).slice(1);
    expect(sites.length).toBe(2);
    for (const body of sites) {
      // the callback's own body up to its first closing brace-group
      const head = body.slice(0, 400);
      expect(head).toMatch(/try\s*\{/);
      expect(head).toMatch(/catch\s*\(/);
    }
    // no unguarded bare await left behind
    expect(SRC).not.toMatch(/set(?:Interval|Timeout)\(async\s*\(\)\s*=>\s*\{\s*\n\s*await\s+_runMonitorCheck/);
  });
});
