// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
"use strict";
/**
 * [P0-AME 2026-10-26] Scheduler overlap guard tests.
 *
 * Fleet incident (Grace/Mini1, 2026-10-25): every-10-min AME relay tasks fired
 * giant prompts whose turns run longer than the interval. _fireRecurring is
 * fire-and-forget with no in-flight tracking, so turns STACKED — main process
 * pegged at 100% CPU, Telegram polls aborted, error spam in the room.
 *
 * The guard: a recurring fire whose predecessor (same task id) is still
 * executing must SKIP (counted as task.overlapSkips) instead of stacking.
 *
 * Note: scheduleRecurring clamps intervals to a 60s minimum, so these tests
 * use fake timers and advance whole minutes per tick.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");
const os = require("os");

const MOD = path.resolve(__dirname, "../../runtime/scheduler/index.js");
const MIN = 60_000; // scheduler min interval

let tmpDir;
let sched;

function buildScheduler(executionFn) {
  const { TaskScheduler } = require(MOD);
  return new TaskScheduler({
    dataDir: tmpDir,
    executionFn,
    notifyFn: () => {},
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p0-ame-"));
  vi.useFakeTimers();
});

// Single owner for teardown. Both cleanup sites used to be empty catches, so a
// throwing stop()/rmSync() vanished and the suite still reported green — exactly
// the shape that hid scheduler crashes in the P0-AME incident. One bounded line
// names the failing step; teardown still never aborts the run.
function teardown(step, fn) {
  try {
    fn();
  } catch (err) {
    console.warn(`[p0-ame teardown] ${step}: ${(err && err.message) || err}`);
  }
}

afterEach(() => {
  teardown("stop", () => {
    if (sched && typeof sched.stop === "function") sched.stop();
    else if (sched) sched.removeAllListeners?.();
  });
  vi.useRealTimers();
  teardown("rm", () => fs.rmSync(tmpDir, { recursive: true, force: true }));
});

describe("P0-AME: scheduler overlap guard", () => {
  test("G1: overlapping recurring fires are skipped and counted, never stacked", async () => {
    let executions = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    sched = buildScheduler(async () => {
      executions++;
      await gate; // mission turn outlives the interval
    });

    const task = sched.scheduleRecurring("relay mission overlap", 60_000);
    expect(task.active).toBe(true);

    // t0: first fire begins (execution hangs)
    await vi.advanceTimersByTimeAsync(MIN + 10);
    expect(executions).toBe(1);

    // t+1min, t+2min: guard must SKIP both fires
    await vi.advanceTimersByTimeAsync(MIN);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(executions).toBe(1); // still exactly ONE execution

    const live = sched.store.getTasks().find((t) => t.id === task.id);
    expect(live.overlapSkips).toBeGreaterThanOrEqual(2); // both skipped, counted

    release();
    await vi.advanceTimersByTimeAsync(50);
    expect(sched._execInFlight.size).toBe(0); // in-flight tracking cleaned up
  }, 15000);

  test("G2: after the in-flight execution finishes, the next interval fires again", async () => {
    let executions = 0;
    let resolveFirst;
    const first = new Promise((r) => (resolveFirst = r));
    let once = true;
    sched = buildScheduler(async () => {
      executions++;
      if (once) {
        once = false;
        await first;
      }
    });

    sched.scheduleRecurring("relay resume after completion", 60_000);
    await vi.advanceTimersByTimeAsync(MIN + 10);
    expect(executions).toBe(1);

    await vi.advanceTimersByTimeAsync(MIN * 2); // still hung → skipped
    expect(executions).toBe(1);

    resolveFirst();
    await vi.advanceTimersByTimeAsync(100); // finally-hook releases the guard
    await vi.advanceTimersByTimeAsync(MIN); // next interval fires normally
    expect(executions).toBeGreaterThanOrEqual(2);
  }, 15000);

  test("G3: fast executions never trip the guard (normal cadence intact)", async () => {
    let executions = 0;
    sched = buildScheduler(async () => {
      executions++;
    });
    const t0 = sched.scheduleRecurring("fast heartbeat", 60_000);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(MIN);
    expect(executions).toBeGreaterThanOrEqual(5); // every tick executed
    const live = sched.store.getTasks().find((t) => t.id === t0.id);
    expect((live && live.overlapSkips) || 0).toBe(0); // nothing skipped
  }, 15000);
});

describe("P0-MODELUX: clearAllProviderAffinity", () => {
  test("A1: helper wipes every pin and reports the count", () => {
    const ah = require(path.resolve(__dirname, "../../runtime/sdk/agent-helpers.js"));
    ah._providerAffinity.set("c1", {
      provider: "zai-coding",
      model: "glm-5.3",
      inputTokens: 90000,
      lastSeen: Date.now(),
    });
    ah._providerAffinity.set("c2", { provider: "deepseek", model: "d", inputTokens: 90000, lastSeen: Date.now() });
    const dropped = ah.clearAllProviderAffinity();
    expect(dropped).toBe(2);
    expect(ah._providerAffinity.size).toBe(0);
    expect(ah.getProviderAffinity("c1", null)).toBe(null);
    ah._providerAffinity.clear();
  });

  test("A2: save-config wiring calls the clear when apiKeys change (source guard)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../ipc/security-config-handlers.js"), "utf8");
    expect(src).toContain("clearAllProviderAffinity");
    expect(src).toContain("_prevApiKeysRaw"); // snapshot taken BEFORE saveConfig
    const iSnap = src.indexOf("_prevApiKeysRaw = (() =>");
    const iSave = src.indexOf("saveConfig(config)");
    expect(iSnap).toBeGreaterThan(-1);
    expect(iSave).toBeGreaterThan(-1);
    expect(iSnap).toBeLessThan(iSave); // ordering: snapshot first, then save
  });

  // [2026-12-12 re-anchor, Grace — PR #5107] security-config-handlers.js touched in this change, but only
  // _saveSecurityHandler (it now pushes the merged security to the live SDK agent). This file's A2 guard is
  // about save-config's apiKeys path, a different handler; re-anchored per the guard-drift union rule.
  test("A3 [5107]: the apiKeys wiring and the new SDK sync stay in separate handlers (source guard)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../ipc/security-config-handlers.js"), "utf8");
    // the live-agent sync is ONE call site, and it is inside save-security only
    expect(src.split("relay.yar.updateConfig(").length - 1).toBe(1);
    const secStart = src.indexOf("function _saveSecurityHandler");
    const secEnd = src.indexOf("function _saveUiLanguageHandler");
    const saveSecurity = src.slice(secStart, secEnd);
    expect(secStart).toBeGreaterThan(-1);
    expect(secEnd).toBeGreaterThan(secStart);
    expect(saveSecurity).toContain("relay.yar.updateConfig(");
    // the apiKeys clear still sits in its own function, which never calls the SDK sync
    const clrStart = src.indexOf("function _clearAffinityIfApiKeysChanged");
    const clrEnd = src.indexOf("\nfunction ", clrStart + 1);
    const apiKeyFn = src.slice(clrStart, clrEnd);
    expect(clrStart).toBeGreaterThan(-1);
    expect(apiKeyFn).toContain("clearAllProviderAffinity()");
    expect(apiKeyFn).not.toContain("relay.yar.updateConfig(");
  });
});

// [guard-drift re-anchor 2026-12-19] src/ipc/security-config-handlers.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
