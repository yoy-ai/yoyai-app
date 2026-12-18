import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");

describe("entitlement-gate", () => {
  let dir;
  let storePath;
  let clock;
  let counter;
  let account;
  let gate;

  const build = (opts = {}) => {
    if (opts.freshTrial) {
      try {
        fs.rmSync(storePath, { force: true });
      } catch (_) {
        /* first run */
      }
    }
    counter = new DeepTaskCounter({ storePath, dailyLimit: 5, clock: () => clock });
    // Default: an EXPIRED trial, so we are testing the free daily quota.
    // Pass { freshTrial: true } to test the 14-day window instead.
    if (!opts.freshTrial) {
      counter.ensureTrialStarted(clock - 60 * 24 * 60 * 60 * 1000);
    }
    account = { tier: opts.tier || "free" };
    gate = new EntitlementGate({
      counter,
      accountManager: { getTier: () => account.tier },
      mode: opts.mode || "enforce",
      clock: () => clock,
    });
    return gate;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-gate-"));
    storePath = path.join(dir, "ledger.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    build();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  describe("mode", () => {
    it("defaults to observe so nothing blocks before billing is live", () => {
      const g = new EntitlementGate({ counter: new DeepTaskCounter({ storePath, clock: () => clock }) });
      expect(g.mode).toBe("observe");
      expect(g.isEnforced()).toBe(false);
    });

    it("can be switched to enforce", () => {
      gate.setMode("enforce");
      expect(gate.isEnforced()).toBe(true);
      gate.setMode("nonsense");
      expect(gate.mode).toBe("enforce"); // invalid ignored
    });
  });

  describe("free actions never touch the meter", () => {
    it("allows chat/read/create tools without charging", () => {
      for (const t of ["read_file", "web_search", "create_document", "recall_context"]) {
        const r = gate.checkTool(t);
        expect(r.allow).toBe(true);
        expect(r.deep).toBe(false);
        expect(r.metered).toBe(false);
      }
      expect(gate.getMeter().used).toBe(0);
    });
  });

  describe("deep actions are metered", () => {
    it("charges the first deep action of a turn", () => {
      gate.beginUserTurn("turn-a");
      const r = gate.checkTool("mouse_click");
      expect(r.allow).toBe(true);
      expect(r.deep).toBe(true);
      expect(r.metered).toBe(true);
      expect(gate.getMeter().used).toBe(1);
    });

    it("does not charge again for follow-ups in the same turn", () => {
      gate.beginUserTurn("turn-a");
      gate.checkTool("web_navigate");
      clock += 20 * 1000;
      const r2 = gate.checkTool("web_click");
      expect(r2.metered).toBe(false);
      expect(r2.action).toBe("reuse");
      expect(gate.getMeter().used).toBe(1);
    });

    it("charges a new unit for a new user instruction", () => {
      gate.beginUserTurn("turn-a");
      gate.checkTool("mouse_click");
      clock += 60 * 1000;
      gate.beginUserTurn("turn-b");
      const r = gate.checkTool("mouse_click");
      expect(r.metered).toBe(true);
      expect(gate.getMeter().used).toBe(2);
    });
  });

  describe("wall behaviour (never silent)", () => {
    it("blocks the 6th deep action with a full three-option notice in enforce mode", () => {
      for (let i = 1; i <= 5; i += 1) {
        gate.beginUserTurn(`t${i}`);
        expect(gate.checkTool("mouse_click").allow).toBe(true);
      }
      gate.beginUserTurn("t6");
      const r = gate.checkTool("mouse_click");
      expect(r.allow).toBe(false);
      expect(r.notice.type).toBe("deep_task_wall");
      expect(r.notice.mustRespond).toBe(true);
      expect(r.notice.options.map((o) => o.id)).toEqual(["teach", "trial", "refer"]);
      expect(r.notice.message).toContain("5/5");
      expect(r.notice.message).toContain("教你");
    });

    it("keeps allowing everything but reports wouldBlock in observe mode", () => {
      gate.setMode("observe");
      for (let i = 1; i <= 5; i += 1) {
        gate.beginUserTurn(`t${i}`);
        gate.checkTool("mouse_click");
      }
      gate.beginUserTurn("t6");
      const r = gate.checkTool("mouse_click");
      expect(r.allow).toBe(true); // observe never blocks
      expect(r.wouldBlock).toBe(true);
      expect(r.notice).toBeTruthy();
    });

    it("still lets free (non-deep) tools through at the wall", () => {
      for (let i = 1; i <= 5; i += 1) {
        gate.beginUserTurn(`t${i}`);
        gate.checkTool("mouse_click");
      }
      gate.beginUserTurn("t6");
      expect(gate.checkTool("read_file").allow).toBe(true);
      expect(gate.checkTool("create_chart").allow).toBe(true);
    });
  });

  describe("trial + paid bypass the meter", () => {
    it("does not charge inside the 14-day window", () => {
      build({ freshTrial: true });
      gate.beginUserTurn("t1");
      const r = gate.checkTool("web_navigate");
      expect(r.allow).toBe(true);
      expect(r.unlimited).toBe(true);
      expect(gate.getMeter().used).toBe(0);
      expect(gate.getMeter().visible).toBe(false);
    });

    it("never blocks a Pro user", () => {
      build({ tier: "pro" });
      for (let i = 1; i <= 50; i += 1) {
        gate.beginUserTurn(`p${i}`);
        expect(gate.checkTool("mouse_click").allow).toBe(true);
      }
      expect(gate.getMeter().visible).toBe(false);
    });

    it("treats legacy 'ultimate' as Pro", () => {
      build({ tier: "ultimate" });
      expect(gate.getAccess().reason).toBe("paid");
    });
  });

  describe("refund", () => {
    it("frees quota when we caused the failure", () => {
      gate.beginUserTurn("turn-x");
      gate.checkTool("mouse_click");
      expect(gate.getMeter().used).toBe(1);
      const r = gate.refund("turn-x", "tool_crash");
      expect(r.refunded).toBe(1);
      expect(gate.getMeter().used).toBe(0);
    });
  });

  describe("fail-open guarantee", () => {
    it("allows the tool when the counter throws", () => {
      const broken = new EntitlementGate({
        counter: {
          ensureTrialStarted() {
            throw new Error("boom");
          },
          getStatus() {
            throw new Error("boom");
          },
          beginOrContinue() {
            throw new Error("boom");
          },
        },
        mode: "enforce",
        clock: () => clock,
      });
      const r = broken.checkTool("mouse_click");
      expect(r.allow).toBe(true);
      expect(r.action).toBe("fail_open");
    });

    it("survives a missing account manager", () => {
      const g = new EntitlementGate({
        counter: new DeepTaskCounter({ storePath, clock: () => clock }),
        mode: "enforce",
      });
      expect(() => g.getAccess()).not.toThrow();
      expect(g.getAccess().tier).toBe("free");
    });
  });

  describe("meter payload", () => {
    it("exposes used/limit/warn for the renderer", () => {
      for (let i = 0; i < 4; i += 1) {
        gate.beginUserTurn(`m${i}`);
        gate.checkTool("mouse_click");
      }
      const m = gate.getMeter();
      expect(m).toMatchObject({ visible: true, used: 4, limit: 5, remaining: 1, warn: true, exhausted: false });
      gate.beginUserTurn("m5");
      gate.checkTool("mouse_click");
      expect(gate.getMeter().exhausted).toBe(true);
    });
  });

  describe("trial clock is started automatically for a fresh install", () => {
    it("begins the 14-day window on first access", () => {
      build({ freshTrial: true });
      const a = gate.getAccess();
      expect(a.reason).toBe("trial");
      expect(a.trialDaysLeft).toBeGreaterThan(0);
      expect(counter.getTrialStartedAt()).toBeTruthy();
    });
  });
});
