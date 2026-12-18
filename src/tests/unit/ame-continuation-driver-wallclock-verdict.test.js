/**
 * AME — ContinuationDriver: a wall-clock stop is reported as one, and never
 * re-opens the door the unit bound was built to close.
 *
 * RED this pin closes (CI run 48955264496, vitest 3/4, 2026-12-12 09:04 UTC):
 *   w1110-continuation-driver-unit-wallclock › "an abandoned executor rejecting
 *   after the timeout never becomes unhandledRejection":
 *     AssertionError: expected 'blocked' to be 'budget-exhausted'
 *   The file was 6/6 green locally and the driver it pins had not changed
 *   since 2026-11-14.
 *
 * Root cause (a design fault, not a timing accident): the per-unit bound is
 * `remaining = maxWallClockMs - (Date.now() - started)`. When that timer fires
 * the unit is parked as "unit timeout" — the budget IS spent by the driver's
 * own verdict. But drive() then classifies from a SECOND wall-clock read
 * (`_shouldStop`), so the result depends on two clocks (the event loop's timer
 * clock and Date.now()) agreeing to the millisecond. A hair-early second read
 * turns a budget stop into `blocked`, and the summary tells the human "nothing
 * runnable; blockers parked" instead of "budget exhausted".
 *
 * Measured before the fix (launch-reliability/ame-wallclock-slack-probe.js,
 * unmodified driver, budget 120 ms, 600 drives on an idle or 30/80 ms-stale
 * loop clock): the second read lands only 0-10 ms past the budget. The
 * misclassification was NOT reproduced with real clocks on this host; what is
 * reproduced here, deterministically, is the reading itself.
 *
 * Same fault, second door: if the read that computes `remaining` lands AFTER
 * the budget while the loop's own check just missed it, `remaining` is
 * negative, the old code treated "no usable bound" as "plain call" and started
 * the executor with NO bound at all — a hung executor could then hold the
 * mission lock for the life of the process (the W1110-A27 bug, reopened).
 *
 * The pins steer only the clock reads AFTER the event under test (the unit
 * timer firing / the loop check). Everything before it runs on real time.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { ContinuationDriver, DRIVE_RESULT } = require("../../runtime/ame/continuation-driver.js");

const BUDGET = 120;
const neverSettles = () => new Promise(() => {});

/**
 * Steer Date.now() only after `armOn` has happened:
 *   "park"       → after the unit has been parked (i.e. its deadline fired)
 *   "shouldStop" → after the loop's own budget check returned
 * `read(started, realNow)` picks the reading for every steered call.
 * `started` is captured from the driver's own argument, never re-derived.
 */
function steerClockAfter(driver, store, armOn, read) {
  const realNow = Date.now;
  let started;
  let armed = false;
  vi.spyOn(Date, "now").mockImplementation(() =>
    armed && started !== undefined ? read(started, realNow) : realNow.call(Date),
  );
  const origShouldStop = driver._shouldStop.bind(driver);
  driver._shouldStop = (guardState, guardMax, unitsRun, s) => {
    const out = origShouldStop(guardState, guardMax, unitsRun, s); // its own read is real
    started = s;
    if (armOn === "shouldStop") armed = true;
    return out;
  };
  const origPark = store.parkUnit.bind(store);
  store.parkUnit = (...args) => {
    const out = origPark(...args);
    if (armOn === "park") armed = true;
    return out;
  };
}

describe("AME ContinuationDriver: a wall-clock stop is reported as one", () => {
  let dir, store;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-wc-verdict-"));
    store = new MissionStore({ dir });
  });
  afterEach(() => {
    vi.restoreAllMocks(); // puts the real Date.now back
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn("[ame-wc-verdict] teardown rm failed:", err && err.message);
    }
  });

  it("unit deadline fired, next clock read lands 1 ms inside the budget → still budget-exhausted", async () => {
    store.create({ objective: "verdict pin", plan: [{ id: "u1", title: "hangs" }] });
    const driver = new ContinuationDriver({ store, budget: { maxWallClockMs: BUDGET }, executeUnit: neverSettles });
    // The reading CI produced: the deadline fired, the next read says "not yet".
    steerClockAfter(driver, store, "park", (started) => started + (BUDGET - 1));

    const r = await driver.drive();

    const unit = store.load().units[0];
    expect(unit.status).toBe("parked");
    expect(unit.blockers.at(-1).reason).toMatch(/unit timeout/i);
    expect(r.result).toBe(DRIVE_RESULT.BUDGET_EXHAUSTED);
  });

  it("clock already spent when the unit bound is computed → executor is NOT started unbounded", async () => {
    store.create({ objective: "verdict pin", plan: [{ id: "u1", title: "hangs" }] });
    let executorCalls = 0;
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: BUDGET },
      executeUnit: async () => {
        executorCalls += 1;
        return { status: "done" };
      },
    });
    // Loop check (real): inside the budget. The very next read: 50 ms past it.
    steerClockAfter(driver, store, "shouldStop", (started) => started + BUDGET + 50);

    const r = await driver.drive();

    expect(executorCalls).toBe(0);
    const unit = store.load().units[0];
    expect(unit.status).toBe("parked");
    expect(unit.blockers.at(-1).reason).toMatch(/unit timeout/i);
    expect(r.result).toBe(DRIVE_RESULT.BUDGET_EXHAUSTED);
  });

  it("abort during the unit the clock stopped: the user's stop still wins (priority unchanged)", async () => {
    store.create({
      objective: "verdict pin",
      plan: [
        { id: "u1", title: "hangs" },
        { id: "u2", title: "never" },
      ],
    });
    let executorCalls = 0;
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: BUDGET },
      executeUnit: async () => {
        executorCalls += 1;
        driver.abort(); // the user presses stop while this unit is running ...
        return neverSettles(); // ... and the same unit also runs out the mission clock
      },
    });

    const r = await driver.drive();

    expect(executorCalls).toBe(1); // u2 is never started
    expect(store.load().units[0].status).toBe("parked");
    expect(r.result).toBe(DRIVE_RESULT.ABORTED);
  });

  it("control: a unit parked for a non-budget reason still reports blocked (no over-claim)", async () => {
    store.create({ objective: "verdict pin", plan: [{ id: "u1", title: "throws" }] });
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: 60_000 },
      executeUnit: async () => {
        throw new Error("executor boom");
      },
    });
    const r = await driver.drive();
    expect(r.result).toBe(DRIVE_RESULT.BLOCKED);
    expect(store.load().units[0].blockers.at(-1).reason).toMatch(/executor threw: executor boom/);
  });

  it("control: a smaller explicit unitTimeoutMs is a unit timeout, not a budget stop", async () => {
    store.create({
      objective: "verdict pin",
      plan: [
        { id: "u1", title: "slow" },
        { id: "u2", title: "fast" },
      ],
    });
    const driver = new ContinuationDriver({
      store,
      budget: { maxWallClockMs: 60_000, unitTimeoutMs: 120 },
      executeUnit: async (unit) => (unit.id === "u1" ? neverSettles() : { status: "done" }),
    });
    const r = await driver.drive();
    const units = store.load().units;
    expect(units.find((u) => u.id === "u1").status).toBe("parked");
    expect(units.find((u) => u.id === "u2").status).toBe("done");
    expect(r.result).toBe(DRIVE_RESULT.BLOCKED);
  });
});
