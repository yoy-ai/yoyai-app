/**
 * W1110-A27 — ContinuationDriver: per-unit wall-clock enforcement.
 *
 * Why these pins exist
 * ────────────────────
 * The driver's own docblock promises "Budget (maxUnits / maxWallClockMs) is a
 * hard stop." That was FALSE: the budget was only consulted BETWEEN units, so
 * an executor that never settled (hung LLM stream / dead socket) held the
 * mission lock for the life of the process.
 *
 * These pins assert behaviour, not implementation:
 *   1. a hung executor cannot outlive the mission wall clock,
 *   2. the unit is parked (not fatal) with a reason a human can read,
 *   3. the mission lock is released so a later drive() can re-enter,
 *   4. an abandoned executor rejecting LATER never becomes an
 *      unhandledRejection (settle-once discipline, not just "try/catch"),
 *   5. observer hooks that throw leave a warn trail instead of dying silently.
 *
 * Header warning (lesson from ledger 02:32): do NOT invent APIs here — the real
 * contract is MissionStore.create({objective, plan}) + ContinuationDriver({store,
 * executeUnit, budget, logger}). A pin built on a non-existent option arms
 * nothing and passes vacuously.
 *
 * Re-anchor (W1212, 2026-12-12): the driver changed. drive() now reports a
 * wall-clock stop from its own verdict (this._wallClockSpent) instead of a
 * second Date.now() read, and an already-spent mission clock no longer falls
 * through to an unbounded plain call. The static pin at the bottom of this file
 * still holds on the new bytes (clearTimeout / unref / settle-once unchanged).
 * The pins for the change itself live in
 * ame-continuation-driver-wallclock-verdict.test.js.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { ContinuationDriver, DRIVE_RESULT } = require("../../runtime/ame/continuation-driver.js");

const spec = (units) => ({ objective: "wallclock pin mission", plan: units });
// One owner for "executor never settles": the 3 inline copies below drifted apart
// in comment style only, which is exactly how a fixture stops meaning one thing.
const neverSettles = () => new Promise(() => {});

describe("W1110-A27 ContinuationDriver unit wall-clock", () => {
  let dir, store;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-w1110-a27-"));
    store = new MissionStore({ dir });
  });
  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn("[w1110-a27] teardown rm failed:", err && err.message);
    }
  });

  it("a hung executor cannot outlive the wall clock (drive resolves, unit parked)", async () => {
    store.create(spec([{ id: "u1", title: "hangs forever" }]));
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: 250 },
      executeUnit: neverSettles, // never settles
    });

    const t0 = Date.now();
    const r = await driver.drive();
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(2000); // hard stop, not "leaks forever"
    expect(r.result).toBe(DRIVE_RESULT.BUDGET_EXHAUSTED);
    const units = store.load().units;
    expect(units[0].status).toBe("parked");
    expect(units[0].blockers.at(-1).reason).toMatch(/unit timeout/i);
  });

  it("releases the mission lock so a second drive() can re-enter", async () => {
    store.create(spec([{ id: "u1", title: "hangs" }]));
    const d1 = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: 200 },
      executeUnit: neverSettles,
    });
    await d1.drive();

    const lock = store.acquireLock("pin:reentry");
    expect(lock?.ok).toBe(true);
    store.releaseLock(true);
  });

  it("an abandoned executor rejecting after the timeout never becomes unhandledRejection", async () => {
    const seen = [];
    const onRej = (reason) => seen.push(String(reason?.message || reason));
    process.on("unhandledRejection", onRej);
    try {
      store.create(spec([{ id: "u1", title: "late reject" }]));
      const driver = new ContinuationDriver({
        store,
        budget: { maxWallClockMs: 120 },
        executeUnit: () => new Promise((_res, rej) => setTimeout(() => rej(new Error("late boom")), 400)),
      });
      const r = await driver.drive();
      expect(r.result).toBe(DRIVE_RESULT.BUDGET_EXHAUSTED);
      await new Promise((res) => setTimeout(res, 500)); // past the late rejection
      expect(seen).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onRej);
    }
  });

  it("honours an explicit budget.unitTimeoutMs (smaller than the mission clock)", async () => {
    store.create(
      spec([
        { id: "u1", title: "slow" },
        { id: "u2", title: "fast" },
      ]),
    );
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: 60_000, unitTimeoutMs: 120 },
      executeUnit: async (unit) => {
        if (unit.id === "u1") return neverSettles();
        return { status: "done" };
      },
    });
    const r = await driver.drive();
    const units = store.load().units;
    expect(units.find((u) => u.id === "u1").status).toBe("parked");
    expect(units.find((u) => u.id === "u2").status).toBe("done");
    expect(r.unitsRun).toBe(2);
  });

  it("observer hooks that throw leave a warn trail (never silently swallowed)", async () => {
    store.create(spec([{ id: "u1", title: "one" }]));
    const warn = vi.fn();
    const driver = new ContinuationDriver({
      store,
      logger: { debug() {}, warn },
      onUnitStart: () => {
        throw new Error("start observer boom");
      },
      onUnitOutcome: () => {
        throw new Error("outcome observer boom");
      },
      executeUnit: async () => ({ status: "done" }),
    });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.COMPLETED);
    const lines = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toMatch(/onUnitStart observer threw/g);
    expect(lines).toMatch(/onUnitOutcome observer threw/g);
  });

  it("static: the bounded runner clears AND unrefs its deadline timer", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/runtime/ame/continuation-driver.js"), "utf8");
    // Anchor on the DEFINITION, not the call site (the call site appears first
    // in drive(), which made the first version of this pin slice the wrong text).
    const start = src.indexOf("_runUnitBounded(unit, brief, ctx, remainingMs) {");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("_classify(unitsRun, stoppedForReview) {", start));
    expect(body).toMatch(/clearTimeout\(timer\)/);
    expect(body).toMatch(/timer\.unref\(\)/);
    expect(body).toMatch(/settled = true/);
  });
});
