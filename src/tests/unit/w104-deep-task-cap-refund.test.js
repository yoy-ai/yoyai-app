import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");

const MIN = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * W104 - the 20-minute cap must be refundable and never silent.
 *
 * Launch Bible 4 locks two promises that were both unkeepable:
 *   "20-min cap."            -> the cap closed the unit, fine.
 *   "Failed task auto-refunds." -> IMPOSSIBLE: refund() only touches OPEN
 *                                  units, and the cap sets endedAt first, so a
 *                                  timed-out unit could never be refunded.
 * Bible 5 then forbids the silence that hid it.
 */
describe("W104 - deep task cap: refundable, never silent", () => {
  let dir;
  let storePath;
  let clock;
  let counter;

  const make = (opts = {}) => new DeepTaskCounter({ storePath, dailyLimit: 5, clock: () => clock, ...opts });

  const readState = () => JSON.parse(fs.readFileSync(storePath, "utf8"));
  const unitsFor = (key) => readState().units.filter((u) => u.key === key);

  // Continuous work keeps gaps under the 5-minute pause reset, so the clock
  // really accumulates toward the 20-minute cap.
  const burnCap = (key) => {
    counter.beginOrContinue(key);
    for (let i = 0; i < 25; i += 1) {
      clock += MIN;
      counter.beginOrContinue(key);
    }
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w104-"));
    storePath = path.join(dir, "usage-ledger.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    counter = make();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  describe("the trap that made 'failed task auto-refunds' a lie", () => {
    it("closes the unit at the 20-minute cap and charges the extension", () => {
      burnCap("long-task");
      const capped = unitsFor("long-task").filter((u) => u.endReason === "max_duration");
      expect(capped.length).toBe(1);
      expect(counter.getStatus().used).toBe(2);
    });

    it("refund() cannot reach the capped unit - it stays charged forever", () => {
      burnCap("long-task");
      counter.refund("long-task", "tool_crash");
      const capped = unitsFor("long-task").filter((u) => u.endReason === "max_duration");
      expect(capped[0].refunded).toBe(false);
      expect(counter.getStatus().used).toBe(1); // the timed-out unit is still billed
    });
  });

  describe("refundCapped - our timeout, our cost", () => {
    it("refunds the timed-out unit and gives the quota back", () => {
      burnCap("long-task");
      expect(counter.getStatus().used).toBe(2);
      const r = counter.refundCapped("long-task");
      expect(r.refunded).toBe(1);
      expect(counter.getStatus().used).toBe(1);
      expect(counter.getStatus().remaining).toBe(4);
    });

    it("never refunds a task that actually completed its work", () => {
      counter.beginOrContinue("done-task");
      counter.endTask("done-task", { reason: "completed" });
      expect(counter.refundCapped("done-task").refunded).toBe(0);
    });

    it("does not refund someone else's task", () => {
      burnCap("mine");
      expect(counter.refundCapped("not-mine").refunded).toBe(0);
      expect(counter.getStatus().used).toBe(2);
    });

    it("does not double-refund", () => {
      burnCap("t");
      expect(counter.refundCapped("t").refunded).toBe(1);
      expect(counter.refundCapped("t").refunded).toBe(0);
    });

    it("refunds an action-capped unit too, not just a timed-out one", () => {
      counter.beginOrContinue("heavy");
      for (let i = 0; i < 150; i += 1) {
        clock += 1000;
        counter.beginOrContinue("heavy");
      }
      expect(unitsFor("heavy").some((u) => u.endReason === "max_actions")).toBe(true);
      expect(counter.refundCapped("heavy").refunded).toBe(1);
    });
  });

  describe("never silent (Bible 5)", () => {
    it("stays quiet while a task is healthy", () => {
      counter.beginOrContinue("ok-task");
      expect(counter.getStatus().capNotice).toBeNull();
    });

    it("surfaces the cap with an actionable message", () => {
      burnCap("long-task");
      const notice = counter.getStatus().capNotice;
      expect(notice).not.toBeNull();
      expect(notice.endReason).toBe("max_duration");
      expect(notice.refundable).toBe(true);
      expect(typeof notice.message).toBe("string");
      expect(notice.message.length).toBeGreaterThan(10);
    });

    it("stops nagging once acknowledged", () => {
      burnCap("long-task");
      expect(counter.ackCapNotice().acknowledged).toBeGreaterThan(0);
      expect(counter.getStatus().capNotice).toBeNull();
    });

    it("tells the truth once the refund landed", () => {
      burnCap("long-task");
      counter.refundCapped("long-task");
      const notice = counter.getStatus().capNotice;
      expect(notice.refunded).toBe(true);
      expect(notice.refundable).toBe(false);
    });
  });

  describe("entitlement gate surface", () => {
    let gate;

    const buildGate = () => {
      counter.ensureTrialStarted(clock - 60 * DAY); // expired trial -> free quota
      gate = new EntitlementGate({
        counter,
        accountManager: { getTier: () => "free" },
        mode: "enforce",
        clock: () => clock,
      });
      return gate;
    };

    it("carries the cap notice into the meter the UI renders", () => {
      buildGate();
      burnCap("long-task");
      const meter = gate.getMeter();
      expect(meter.capNotice).not.toBeNull();
      expect(meter.capNotice.endReason).toBe("max_duration");
    });

    it("refunds through the gate and frees quota", () => {
      buildGate();
      burnCap("long-task");
      const before = gate.getMeter().used;
      expect(gate.refundCapped("long-task").refunded).toBe(1);
      expect(gate.getMeter().used).toBe(before - 1);
    });

    it("clears the notice through the gate", () => {
      buildGate();
      burnCap("long-task");
      gate.ackCapNotice();
      expect(gate.getMeter().capNotice).toBeNull();
    });

    it("fails soft when the counter has no cap-notice support", () => {
      buildGate();
      counter.getCapNotice = undefined;
      expect(() => gate.getMeter()).not.toThrow();
      expect(gate.getMeter().capNotice).toBeNull();
    });

    it("fails soft when refundCapped throws", () => {
      buildGate();
      counter.refundCapped = () => {
        throw new Error("boom");
      };
      expect(gate.refundCapped("x").refunded).toBe(0);
    });
  });
});
