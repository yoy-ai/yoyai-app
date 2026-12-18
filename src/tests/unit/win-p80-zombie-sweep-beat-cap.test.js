/**
 * W-P80 — zombie sweep before health-check re-arm + agent beat cap
 * (Windows parity port, win#80 682a0642, Jason incident structural fix).
 *
 * WHY THIS PIN EXISTS (real Windows-fleet defect, absent on Mac main 63d23ce2f):
 *   The 5-min health check re-arms ANY active recurring task that lacks a live
 *   timer — including never-armed paper zombies (fireCount=0, nextFireAt long
 *   past). That re-arm pass was the engine that resurrected dead beats after
 *   every external kill: the 2026-11-15/16 Jason loop injected "Continue your
 *   task" desktop prompts ~30 min apart for hours, surviving store-level
 *   cancels, because re-arm kept handing the zombie a fresh timer.
 *
 * Mac sites confirmed absent at port time (origin/main 63d23ce2f):
 *   - src/runtime/scheduler/health-family.js — _runHealthCheck has NO sweep
 *     before the re-arm pass (grep _sweepZombieTasks = 0 in src/)
 *   - src/tool-handlers/scheduler-tools.js — scheduleTask() has NO concurrent
 *     recurring-task cap (grep "Recurring-task cap" = 0 in src/)
 *
 * Windows fix legs (win 682a0642, 2026-11-16):
 *   1. _sweepZombieTasks runs at the TOP of _runHealthCheck (BEFORE re-arm):
 *      cancels via the store the three zombie classes —
 *      (a) never fired + >24h old, (b) never fired + nextFireAt >10min past
 *      + unarmed, (c) nextFireAt >24h past + unarmed.
 *   2. [BEAT-CAP] scheduleTask rejects a 4th concurrent active recurring task
 *      with cleanup guidance — agents can no longer stack self-perpetuating
 *      beats. User asks at sane volumes unaffected.
 *
 * Fail-first: P80-1..P80-4 are RED on pre-fix main 63d23ce2f.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("W-P80: zombie sweep + beat cap (win 682a0642 port, Jason incident)", () => {
  it("P80-1: sweep method exists with the three zombie classes, cancels via store", () => {
    const src = read("src/runtime/scheduler/health-family.js");
    expect(src).toContain("TaskScheduler.prototype._sweepZombieTasks = function (tasks, now)");
    // (a) never fired + older than 24h
    expect(src).toContain("now - created > 24 * 3600 * 1000");
    // (b) never fired + nextFireAt >10min past + not armed
    expect(src).toContain("now - nf > 10 * 60000");
    // (c) nextFireAt >24h past + not armed
    expect(src).toContain("now - nf > 24 * 3600 * 1000");
    // cancel is persistent (store), not memory-only
    expect(src).toContain('status: "CANCELLED"');
    expect(src).toContain("zombie-sweep-2026-11-16");
  });

  it("P80-2: sweep runs BEFORE the health check's re-arm pass", () => {
    const src = read("src/runtime/scheduler/health-family.js");
    const sweepCall = src.indexOf("this._sweepZombieTasks(tasks, now)");
    const rearm = src.indexOf("this._armRecurring({ ...task, nextFireAt: now + 60000 })");
    expect(sweepCall).toBeGreaterThan(-1);
    expect(rearm).toBeGreaterThan(-1);
    expect(sweepCall).toBeLessThan(rearm);
  });

  it("P80-3: behavioural — zombie classes cancelled, live/armed/done survive", () => {
    // Load the live mixin and apply it to a fake class — the family file only
    // defines prototype methods, so a bare class + stub store is enough.
    const { applyHealthFamily } = require(path.join(ROOT, "src/runtime/scheduler/health-family.js"));
    class FakeScheduler {}
    applyHealthFamily(FakeScheduler);
    const now = Date.now();
    const cancelled = [];
    const sched = new FakeScheduler();
    sched.store = {
      updateTask: (id, patch) => {
        cancelled.push([id, patch]);
      },
    };
    sched._timers = new Map();
    const tasks = [
      {
        id: "live",
        type: "recurring",
        active: true,
        status: "ACTIVE",
        fireCount: 5,
        createdAt: now - 3600e3,
        nextFireAt: now + 600e3,
      },
      {
        id: "never-fired-old",
        type: "recurring",
        active: true,
        status: "ACTIVE",
        fireCount: 0,
        createdAt: now - 25 * 3600e3,
        nextFireAt: now - 3600e3,
      },
      {
        id: "stale-unarmed",
        type: "recurring",
        active: true,
        status: "ACTIVE",
        fireCount: 0,
        createdAt: now - 3600e3,
        nextFireAt: now - 11 * 600e3,
      },
      {
        id: "armed-fresh",
        type: "recurring",
        active: true,
        status: "ACTIVE",
        fireCount: 0,
        createdAt: now - 60e3,
        nextFireAt: now - 60e3,
      },
      {
        id: "done",
        type: "recurring",
        active: false,
        status: "DONE",
        fireCount: 3,
        createdAt: now - 48 * 3600e3,
        nextFireAt: now - 48 * 3600e3,
      },
    ];
    sched._timers.set("armed-fresh", { dummy: 1 });
    const swept = sched._sweepZombieTasks(tasks, now);
    expect(swept).toBe(2);
    const ids = cancelled.map(([id]) => id);
    expect(ids).toContain("never-fired-old");
    expect(ids).toContain("stale-unarmed");
    expect(ids).not.toContain("live");
    expect(ids).not.toContain("armed-fresh"); // armed = not class (b) — re-arm owns it
    expect(ids).not.toContain("done");
    for (const [, patch] of cancelled) {
      expect(patch.status).toBe("CANCELLED");
      expect(patch.active).toBe(false);
    }
  });

  it("P80-4: beat cap — scheduleTask rejects a 4th active recurring task with guidance", () => {
    const src = read("src/tool-handlers/scheduler-tools.js");
    // The cap lives in the scheduleTask helper (Mac delegates from the tool mixin).
    expect(src).toContain("Recurring-task cap reached");
    expect(src).toContain("3 active");
    // Cap must be best-effort: a store read failure must never block creation.
    expect(src).toMatch(/cap is best-effort[^\n]*/);
  });
});
