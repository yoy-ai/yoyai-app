import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");
const {
  classifyFailure,
  resolveGate,
  buildRefundNotice,
  settleFailedTurn,
  withAutoRefund,
} = require("../../account/deep-task-auto-refund.js");

const MIN = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * W119 — Bible §4: "YOY's own error → auto-refund 1."
 *
 * The promise existed in every layer EXCEPT the one that matters: the main
 * process. `ToolExecutor.refundDeepTask()` had zero callers, so only the
 * renderer could ever request a refund. A failed task silently ate 1 of the
 * user's 5 daily Deep Tasks.
 *
 * This suite proves the settlement step is wired, cap-aware, idempotent,
 * fail-open, and never silent.
 */
describe("W119 - deep task auto-refund (Bible §4)", () => {
  let dir;
  let storePath;
  let clock;
  let counter;

  const makeCounter = (opts = {}) => new DeepTaskCounter({ storePath, dailyLimit: 5, clock: () => clock, ...opts });

  const makeGate = (c = counter) =>
    new EntitlementGate({
      counter: c,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
    });

  /** Expire the honeymoon so the daily free quota actually applies. */
  const expireTrial = () => counter.ensureTrialStarted(clock - 60 * DAY);

  /** Continuous work that trips the 20-minute cap and CLOSES the unit. */
  const burnCap = (key) => {
    counter.beginOrContinue(key);
    for (let i = 0; i < 25; i += 1) {
      clock += MIN;
      counter.beginOrContinue(key);
    }
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w119-"));
    storePath = path.join(dir, "usage-ledger.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    counter = makeCounter();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  describe("classifyFailure — only provably-not-ours is unrefundable", () => {
    it("treats a provider/network crash as ours", () => {
      const e = new Error("socket hang up");
      e.code = "ECONNRESET";
      const c = classifyFailure(e);
      expect(c.kind).toBe("yoy_error");
      expect(c.refundable).toBe(true);
      expect(c.reason).toContain("ECONNRESET");
    });

    it("treats a tool crash with no code as ours (trust > revenue)", () => {
      expect(classifyFailure(new Error("undefined is not a function")).refundable).toBe(true);
    });

    it("treats a missing error as ours", () => {
      expect(classifyFailure(null).refundable).toBe(true);
    });

    it("does NOT refund an explicit user abort (they chose to stop)", () => {
      const e = new Error("Task stopped by user.");
      expect(classifyFailure(e)).toMatchObject({ kind: "user_abort", refundable: false });
    });

    it("does NOT refund an AbortError raised by the stop button", () => {
      const e = new Error("aborted");
      e.name = "AbortError";
      expect(classifyFailure(e).refundable).toBe(false);
    });

    it("DOES refund a timeout AbortError — that one is ours", () => {
      const e = new Error("request timed out");
      e.name = "AbortError";
      e.cause = "timeout";
      expect(classifyFailure(e).refundable).toBe(true);
    });

    it("honours explicit userError / userAborted flags", () => {
      const userErr = new Error("bad input");
      userErr.userError = true;
      expect(classifyFailure(userErr).refundable).toBe(false);
      const aborted = new Error("whatever");
      aborted.userAborted = true;
      expect(classifyFailure(aborted).refundable).toBe(false);
    });
  });

  describe("resolveGate — works with the real main-process shapes", () => {
    it("accepts a gate directly", () => {
      const gate = makeGate();
      expect(resolveGate(gate)).toBe(gate);
    });

    it("accepts a ToolExecutor exposing _getEntitlementGate()", () => {
      const gate = makeGate();
      const toolExecutor = { _getEntitlementGate: () => gate };
      expect(resolveGate(toolExecutor)).toBe(gate);
    });

    it("returns null when there is nothing usable", () => {
      expect(resolveGate(null)).toBeNull();
      expect(resolveGate({})).toBeNull();
      expect(resolveGate({ _getEntitlementGate: () => null })).toBeNull();
    });

    it("never throws when gate building explodes", () => {
      const broken = {
        _getEntitlementGate: () => {
          throw new Error("boom");
        },
      };
      expect(() => resolveGate(broken)).not.toThrow();
      expect(resolveGate(broken)).toBeNull();
    });
  });

  describe("settleFailedTurn — the bill actually gets settled", () => {
    it("refunds an open unit and gives the quota back", () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("t1");
      const before = gate.getMeter().used;
      expect(before).toBe(1);

      const r = settleFailedTurn(gate, { taskKey: "t1", error: new Error("tool crash") });

      expect(r.refunded).toBe(1);
      expect(r.kind).toBe("yoy_error");
      expect(r.used).toBe(0);
      expect(gate.getMeter().used).toBe(0);
    });

    it("refunds a CAP-CLOSED unit — where §4 used to die", () => {
      expireTrial();
      const gate = makeGate();

      // Deterministically build the exact state that used to break §4:
      //   unit A -> closed by the 20-min cap (charged, unreachable by refund())
      //   unit B -> the unit the cap rolled into, then completed normally
      // so no OPEN unit exists and refund() cannot help at all.
      // NOTE: continuous 1-minute steps are required — a single 21-minute jump
      // is treated as a PAUSE (pauseResetMs) and never trips the cap.
      burnCap("long-task");
      counter.endTask("long-task", { reason: "completed" }); // B is legitimate work

      const before = gate.getMeter().used;
      expect(before).toBe(2);
      expect(gate.getMeter().capNotice).not.toBeNull();
      expect(gate.getMeter().capNotice.endReason).toBe("max_duration");

      // The trap: plain refund() reaches NEITHER unit.
      expect(gate.refund("long-task").refunded).toBe(0);

      // Settlement must fall through to refundCapped and still honour §4.
      const r = settleFailedTurn(gate, { taskKey: "long-task", error: new Error("crashed") });

      expect(r.refunded).toBe(1);
      expect(gate.getMeter().used).toBe(before - 1);
    });

    it("never refunds work that actually COMPLETED", () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("done-task");
      counter.endTask("done-task", { reason: "completed" });

      const r = settleFailedTurn(gate, { taskKey: "done-task", error: new Error("later noise") });

      expect(r.refunded).toBe(0);
      expect(gate.getMeter().used).toBe(1);
    });

    it("does not double-refund when settlement runs twice", () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("t2");

      expect(settleFailedTurn(gate, { taskKey: "t2", error: new Error("x") }).refunded).toBe(1);
      expect(settleFailedTurn(gate, { taskKey: "t2", error: new Error("x") }).refunded).toBe(0);
      expect(gate.getMeter().used).toBe(0);
    });

    it("does not touch another task's unit", () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("mine");
      counter.beginOrContinue("theirs");
      const before = gate.getMeter().used;

      settleFailedTurn(gate, { taskKey: "mine", error: new Error("x") });

      expect(gate.getMeter().used).toBe(before - 1);
    });

    it("leaves a user abort charged", () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("stop-me");
      const err = new Error("Task stopped by user.");

      const r = settleFailedTurn(gate, { taskKey: "stop-me", error: err });

      expect(r.refunded).toBe(0);
      expect(r.kind).toBe("user_abort");
      expect(gate.getMeter().used).toBe(1);
    });

    it("falls back to the gate's own task key when none is passed", () => {
      expireTrial();
      const gate = makeGate();
      const key = gate.beginUserTurn("turn-abc");
      counter.beginOrContinue(key);

      const r = settleFailedTurn(gate, { error: new Error("crash") });

      expect(r.refunded).toBe(1);
    });

    it("never throws when the gate is missing or broken", () => {
      expect(() => settleFailedTurn(null, { error: new Error("x") })).not.toThrow();
      expect(settleFailedTurn(null, { error: new Error("x") }).refunded).toBe(0);

      const exploding = {
        refund: () => {
          throw new Error("boom");
        },
        refundCapped: () => {
          throw new Error("boom");
        },
      };
      expect(() => settleFailedTurn(exploding, { error: new Error("x") })).not.toThrow();
      expect(settleFailedTurn(exploding, { error: new Error("x") }).refunded).toBe(0);
    });

    it("still refunds via refundCapped when refund() itself blows up", () => {
      const calls = [];
      const gate = {
        refund: () => {
          throw new Error("refund broken");
        },
        refundCapped: (key, reason) => {
          calls.push([key, reason]);
          return { refunded: 1, used: 4 };
        },
      };
      const r = settleFailedTurn(gate, { taskKey: "k", error: new Error("x") });
      expect(r.refunded).toBe(1);
      expect(calls).toEqual([["k", "yoy_error"]]);
    });
  });

  describe("Bible §5 — never silent", () => {
    it("always returns a human notice, in every branch", () => {
      const cases = [
        settleFailedTurn(null, { error: new Error("x") }),
        settleFailedTurn({ refund: () => ({ refunded: 1, used: 0 }) }, { error: new Error("x") }),
        settleFailedTurn(null, { error: Object.assign(new Error("stop"), { userAborted: true }) }),
        settleFailedTurn(null, { error: Object.assign(new Error("bad"), { userError: true }) }),
      ];
      for (const r of cases) {
        expect(typeof r.notice).toBe("string");
        expect(r.notice.length).toBeGreaterThan(10);
      }
    });

    it("tells the user when the refund landed", () => {
      const n = buildRefundNotice({ refunded: 1, kind: "yoy_error" });
      expect(n).toContain("退返");
      expect(n).not.toMatch(/error|undefined|null/i);
    });

    it("can be silenced explicitly for background log-only callers", () => {
      const r = settleFailedTurn(null, { error: new Error("x"), notice: false });
      expect(r.notice).toBe("");
    });
  });

  describe("withAutoRefund — the Agent.run() seam", () => {
    it("returns the value and charges nothing on success", async () => {
      expireTrial();
      const gate = makeGate();
      const out = await withAutoRefund(gate, async () => "ok");
      expect(out).toBe("ok");
      expect(gate.getMeter().used).toBe(0);
    });

    it("refunds AND rethrows the original error, identity intact", async () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("turn-x");
      const original = new Error("provider exploded");

      await expect(
        withAutoRefund(
          gate,
          async () => {
            throw original;
          },
          { taskKey: "turn-x" },
        ),
      ).rejects.toBe(original);

      expect(gate.getMeter().used).toBe(0);
    });

    it("attaches the refund receipt to the error for the UI", async () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("turn-y");
      const original = new Error("crash");

      await expect(
        withAutoRefund(
          gate,
          async () => {
            throw original;
          },
          { taskKey: "turn-y" },
        ),
      ).rejects.toBe(original);

      expect(original.deepTaskRefund).toMatchObject({ refunded: 1 });
      expect(original.deepTaskRefund.notice).toContain("退返");
    });

    it("reports the settlement to an observer without breaking the rethrow", async () => {
      expireTrial();
      const gate = makeGate();
      counter.beginOrContinue("turn-z");
      const seen = [];
      const original = new Error("crash");

      await expect(
        withAutoRefund(
          gate,
          async () => {
            throw original;
          },
          { taskKey: "turn-z", onSettled: (s) => seen.push(s) },
        ),
      ).rejects.toBe(original);

      expect(seen).toHaveLength(1);
      expect(seen[0].refunded).toBe(1);
    });

    it("still rethrows when the observer itself throws", async () => {
      const original = new Error("crash");
      await expect(
        withAutoRefund(
          null,
          async () => {
            throw original;
          },
          {
            onSettled: () => {
              throw new Error("observer broken");
            },
          },
        ),
      ).rejects.toBe(original);
    });
  });
});
