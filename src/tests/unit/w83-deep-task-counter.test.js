import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter, localDayKey } = require("../../account/deep-task-counter.js");

const MIN = 60 * 1000;

describe("deep-task-counter", () => {
  let dir;
  let storePath;
  let clock;
  let counter;

  const make = (opts = {}) =>
    new DeepTaskCounter({
      storePath,
      dailyLimit: 5,
      clock: () => clock,
      ...opts,
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-dtc-"));
    storePath = path.join(dir, "usage-ledger.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime(); // local 1 Jun 2026 10:00
    counter = make();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  describe("new task charging", () => {
    it("charges 1 unit for the first deep action", () => {
      const r = counter.beginOrContinue("conv1:turn1");
      expect(r.allowed).toBe(true);
      expect(r.charged).toBe(true);
      expect(r.action).toBe("charged");
      expect(counter.getStatus().used).toBe(1);
      expect(counter.getStatus().remaining).toBe(4);
    });

    it("charges each distinct user instruction separately", () => {
      counter.beginOrContinue("conv1:turn1");
      clock += 2 * MIN;
      counter.beginOrContinue("conv1:turn2");
      clock += 2 * MIN;
      counter.beginOrContinue("conv1:turn3");
      expect(counter.getStatus().used).toBe(3);
    });
  });

  describe("follow-up window (the 20-page-loads rule)", () => {
    it("reuses the unit for repeated actions on the same task", () => {
      counter.beginOrContinue("task-A");
      for (let i = 0; i < 20; i += 1) {
        clock += 30 * 1000; // 20 actions over 10 minutes
        const r = counter.beginOrContinue("task-A");
        expect(r.charged).toBe(false);
        expect(r.action).toBe("reuse");
      }
      expect(counter.getStatus().used).toBe(1);
    });

    it("still reuses after a short pause inside the 30-minute window", () => {
      counter.beginOrContinue("task-A");
      clock += 25 * MIN;
      const r = counter.beginOrContinue("task-A");
      expect(r.action).toBe("reuse");
      expect(counter.getStatus().used).toBe(1);
    });

    it("starts a new unit once the 30-minute window lapses", () => {
      counter.beginOrContinue("task-A");
      clock += 31 * MIN;
      const r = counter.beginOrContinue("task-A");
      expect(r.charged).toBe(true);
      expect(counter.getStatus().used).toBe(2);
    });
  });

  describe("per-task caps", () => {
    it("requires a new unit after 20 minutes of CONTINUOUS work", () => {
      counter.beginOrContinue("long-task");
      // 140 actions, 10s apart => ~23 minutes of uninterrupted execution
      let extraCharges = 0;
      for (let i = 0; i < 140; i += 1) {
        clock += 10 * 1000;
        if (counter.beginOrContinue("long-task").charged) extraCharges += 1;
      }
      expect(extraCharges).toBe(1);
      expect(counter.getStatus().used).toBe(2);
    });

    it("a pause resets the continuous clock instead of charging again", () => {
      counter.beginOrContinue("walked-away");
      clock += 10 * MIN; // 10 min of work time
      counter.beginOrContinue("walked-away");
      clock += 15 * MIN; // user walks away for 15 min (inside 30-min window)
      const r = counter.beginOrContinue("walked-away");
      expect(r.charged).toBe(false);
      expect(counter.getStatus().used).toBe(1);
    });

    it("auto-extends once 150 actions are used inside one task", () => {
      counter.beginOrContinue("action-heavy");
      for (let i = 0; i < 150; i += 1) {
        clock += 1000; // 1s apart -> continuous, well under 20 min
        counter.beginOrContinue("action-heavy");
      }
      // The 150-action unit closed itself and a fresh one was charged.
      expect(counter.getStatus().used).toBe(2);
      const state = JSON.parse(fs.readFileSync(storePath, "utf8"));
      expect(state.units.some((u) => u.endReason === "max_actions")).toBe(true);
    });

    it("blocks at the cap when no quota remains (runaway protection)", () => {
      const c = make({ dailyLimit: 1 });
      c.beginOrContinue("runaway");
      let blocked = null;
      for (let i = 0; i < 200; i += 1) {
        clock += 10 * 1000; // continuous 10s cadence
        const r = c.beginOrContinue("runaway");
        if (!r.allowed) {
          blocked = r;
          break;
        }
      }
      expect(blocked).not.toBeNull();
      expect(blocked.action).toBe("blocked");
      expect(blocked.reason).toBe("daily_limit_reached");
    });
  });

  describe("daily limit", () => {
    it("blocks the 6th task on a 5/day free plan", () => {
      for (let i = 1; i <= 5; i += 1) {
        clock += MIN;
        expect(counter.beginOrContinue(`t${i}`).allowed).toBe(true);
      }
      clock += MIN;
      const r = counter.beginOrContinue("t6");
      expect(r.allowed).toBe(false);
      expect(r.action).toBe("blocked");
      expect(r.reason).toBe("daily_limit_reached");
      expect(r.status.remaining).toBe(0);
    });

    it("never charges a blocked task", () => {
      const c = make({ dailyLimit: 0 });
      const r = c.beginOrContinue("t1");
      expect(r.allowed).toBe(false);
      expect(c.getStatus().used).toBe(0);
    });

    it("resets at local midnight", () => {
      counter.beginOrContinue("a");
      counter.beginOrContinue("b");
      expect(counter.getStatus().used).toBe(2);
      // jump to next local day 00:01
      clock = new Date(2026, 5, 2, 0, 1, 0).getTime();
      expect(counter.getStatus().used).toBe(0);
      expect(counter.getStatus().remaining).toBe(5);
    });

    it("reports a warning on the last remaining unit", () => {
      for (let i = 0; i < 4; i += 1) counter.beginOrContinue(`t${i}`);
      expect(counter.getStatus().nextUnitWarning).toBe(true);
      counter.beginOrContinue("t5");
      expect(counter.getStatus().nextUnitWarning).toBe(false);
    });
  });

  describe("refund (our fault, our cost)", () => {
    it("refunds an open unit and frees quota", () => {
      counter.beginOrContinue("broken-task");
      expect(counter.getStatus().used).toBe(1);
      const r = counter.refund("broken-task", "tool_crash");
      expect(r.refunded).toBe(1);
      expect(counter.getStatus().used).toBe(0);
      expect(counter.getStatus().remaining).toBe(5);
    });

    it("does not double-refund", () => {
      counter.beginOrContinue("x");
      counter.refund("x");
      const second = counter.refund("x");
      expect(second.refunded).toBe(0);
    });

    it("does not refund someone else's task", () => {
      counter.beginOrContinue("mine");
      const r = counter.refund("not-mine");
      expect(r.refunded).toBe(0);
      expect(counter.getStatus().used).toBe(1);
    });
  });

  describe("unlimited users (Pro / 14-day trial)", () => {
    it("allows unlimited deep tasks without consuming quota", () => {
      for (let i = 0; i < 25; i += 1) {
        clock += MIN;
        const r = counter.beginOrContinue(`pro-${i}`, { unlimited: true });
        expect(r.allowed).toBe(true);
        expect(r.charged).toBe(false);
        expect(r.action).toBe("unmetered");
      }
      expect(counter.getStatus().used).toBe(0);
    });
  });

  describe("trial clock (machine-bound)", () => {
    it("starts once and never restarts", () => {
      const first = counter.ensureTrialStarted();
      clock += 5 * 24 * 60 * MIN;
      const second = counter.ensureTrialStarted();
      expect(second).toBe(first);
      expect(counter.getTrialStartedAt()).toBe(first);
    });

    it("accumulates referral bonus days", () => {
      counter.ensureTrialStarted();
      expect(counter.addBonusDays(14)).toBe(14);
      expect(counter.addBonusDays(14)).toBe(28);
      expect(counter.getStatus().bonusDays).toBe(28);
    });

    it("ignores zero/negative bonus", () => {
      counter.ensureTrialStarted();
      expect(counter.addBonusDays(0)).toBe(0);
      expect(counter.addBonusDays(-3)).toBe(0);
    });
  });

  describe("persistence + resilience", () => {
    it("survives a restart", () => {
      counter.beginOrContinue("persist-1");
      counter.beginOrContinue("persist-2");
      counter.addBonusDays(14);
      const revived = make();
      expect(revived.getStatus().used).toBe(2);
      expect(revived.getBonusDays()).toBe(14);
      expect(revived.getTrialStartedAt()).toBeTruthy();
    });

    it("rebuilds clean state from a corrupt file instead of crashing", () => {
      fs.writeFileSync(storePath, "{not json at all");
      const c = make();
      expect(c.getStatus().used).toBe(0);
      expect(c.beginOrContinue("t").allowed).toBe(true);
    });

    it("tolerates a read-only store directory", () => {
      const c = make({ storePath: path.join(dir, "nope", "deep", "ledger.json") });
      expect(() => c.beginOrContinue("t")).not.toThrow();
    });

    it("writes an atomic file that another process can read", () => {
      counter.beginOrContinue("atomic");
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      expect(parsed.version).toBe(1);
      expect(Array.isArray(parsed.units)).toBe(true);
      expect(parsed.units.length).toBe(1);
    });
  });

  describe("wall options (never silent)", () => {
    it("always offers teach / trial / refer", () => {
      const opts = counter.wallOptions();
      expect(opts.map((o) => o.id)).toEqual(["teach", "trial", "refer"]);
      expect(opts.find((o) => o.id === "trial").requiresCard).toBe(true);
    });
  });

  describe("localDayKey", () => {
    it("formats local dates with zero padding", () => {
      expect(localDayKey(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05");
    });
  });
});
