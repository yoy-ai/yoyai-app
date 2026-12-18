import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { ContinuationDriver, DRIVE_RESULT } = require("../../runtime/ame/continuation-driver.js");

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g2-"));
  return { dir, store: new MissionStore({ dir }) };
}
// real schema: create({ objective, plan:[units] }); units use dependsOn
function spec(units) {
  return { objective: "test mission", plan: units };
}
const cnt = (store) => store._counts(store.load().units);

describe("G2 ContinuationDriver", () => {
  let dir, store;
  beforeEach(() => {
    const t = tmpStore();
    dir = t.dir;
    store = t.store;
  });
  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.error(`[g2-continuation-driver.test] rmSync cleanup failed for ${dir}: ${err && err.message}`);
    }
  });

  it("runs all units to completion with a session-per-unit executor", async () => {
    store.create(
      spec([
        { id: "u1", title: "one" },
        { id: "u2", title: "two", dependsOn: ["u1"] },
        { id: "u3", title: "three", dependsOn: ["u2"] },
      ]),
    );
    const seen = [];
    const driver = new ContinuationDriver({
      store,
      executeUnit: async (unit) => {
        seen.push(unit.id);
        return { status: "done" };
      },
    });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.COMPLETED);
    expect(r.unitsRun).toBe(3);
    expect(seen).toEqual(["u1", "u2", "u3"]);
    expect(cnt(store).done).toBe(3);
  });

  it("PARKS a blocked unit and keeps going with the rest (user boundary)", async () => {
    store.create(
      spec([
        { id: "u1", title: "will block" },
        { id: "u2", title: "independent" },
      ]),
    );
    const driver = new ContinuationDriver({
      store,
      executeUnit: async (unit) =>
        unit.id === "u1" ? { status: "blocked", reason: "needs external key" } : { status: "done" },
    });
    const r = await driver.drive();
    expect(cnt(store).done).toBe(1);
    expect(cnt(store).parked).toBe(1);
    expect(r.result).not.toBe(DRIVE_RESULT.COMPLETED);
  });

  it("re-enters correctly: a second drive() finishes remaining work", async () => {
    store.create(
      spec([
        { id: "u1", title: "one" },
        { id: "u2", title: "two", dependsOn: ["u1"] },
      ]),
    );
    const d1 = new ContinuationDriver({
      store,
      executeUnit: async (unit) => (unit.id === "u1" ? { status: "done" } : { status: "blocked", reason: "later" }),
    });
    await d1.drive();
    const d2 = new ContinuationDriver({ store, retryParked: true, executeUnit: async () => ({ status: "done" }) });
    const r2 = await d2.drive();
    expect(r2.result).toBe(DRIVE_RESULT.COMPLETED);
  });

  it("classifies AWAITING_REVIEW when only review units remain", async () => {
    store.create(spec([{ id: "u1", title: "one" }]));
    const driver = new ContinuationDriver({ store, executeUnit: async () => ({ status: "review" }) });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.AWAITING_REVIEW);
  });

  it("stops on budget.maxUnits (hard stop, never infinite)", async () => {
    const units = Array.from({ length: 10 }, (_, i) => ({ id: "u" + i, title: "t" + i }));
    store.create(spec(units));
    const driver = new ContinuationDriver({
      store,
      budget: { maxUnits: 3 },
      executeUnit: async () => ({ status: "done" }),
    });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.BUDGET_EXHAUSTED);
    expect(r.unitsRun).toBe(3);
  });

  it("refuses to run when another runner holds the lock", async () => {
    store.create(spec([{ id: "u1", title: "one" }]));
    store.acquireLock("other-runner");
    const driver = new ContinuationDriver({ store, executeUnit: async () => ({ status: "done" }) });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.LOCKED);
    expect(r.unitsRun).toBe(0);
  });

  it("[LaneB 2026-11-09] surfaces onUnitStart/onUnitOutcome hook errors as warns, never breaks the loop", async () => {
    store.create(spec([{ id: "u1", title: "one" }]));
    const warns = [];
    const logger = { debug() {}, warn: (m) => warns.push(String(m)) };
    const driver = new ContinuationDriver({
      store,
      logger,
      onUnitStart: () => {
        throw new Error("start-hook-boom");
      },
      onUnitOutcome: () => {
        throw new Error("outcome-hook-boom");
      },
      executeUnit: async () => ({ status: "done" }),
    });
    const r = await driver.drive();
    // Drive loop survives both hook throws and still completes the mission.
    expect(r.result).toBe(DRIVE_RESULT.COMPLETED);
    expect(r.unitsRun).toBe(1);
    expect(cnt(store).done).toBe(1);
    // Both failures surfaced (silent-catch removed), bounded messages.
    expect(warns.some((m) => m.includes("onUnitStart hook error") && m.includes("start-hook-boom"))).toBe(true);
    expect(warns.some((m) => m.includes("onUnitOutcome hook error") && m.includes("outcome-hook-boom"))).toBe(true);
  });

  it("calls replanHook as a PHASE", async () => {
    store.create(spec([{ id: "u1", title: "one" }]));
    let hookCalled = 0;
    const driver = new ContinuationDriver({
      store,
      executeUnit: async () => ({ status: "done" }),
      replanHook: async () => {
        hookCalled++;
        return null;
      },
    });
    await driver.drive();
    expect(hookCalled).toBe(1);
  });

  it("abort() stops gracefully after current unit", async () => {
    store.create(
      spec([
        { id: "u1", title: "one" },
        { id: "u2", title: "two" },
      ]),
    );
    const driver = new ContinuationDriver({ store, executeUnit: async () => ({ status: "done" }) });
    driver.abort();
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.ABORTED);
  });
});
