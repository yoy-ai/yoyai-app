import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { PROMO_TRIAL_DAYS, FULL_TRIAL_DAYS } = require("../../account/entitlements.js");

/**
 * W146 — the wall must never lie about what it is selling.
 *
 * Bible §5 offers three choices at the limit: teach manually / Pro trial /
 * refer a friend. Each route carries a DURATION that is granted by constants in
 * entitlements.js (PROMO_TRIAL_DAYS, FULL_TRIAL_DAYS). Both wall builders used
 * to print those durations as hardcoded literals (`${30}`, "30 日", "+14 日").
 * The copy and the grant therefore agreed only by coincidence: changing the
 * trial length in entitlements.js would have left the wall selling a number
 * nobody honours — a silent, user-facing pricing bug.
 *
 * These tests pin the COPY to the CONSTANT, not to a number.
 */

const trialLabel = (days) => `開 Pro ${days} 日免費試用`;
const referLabel = (days) => `推薦朋友，即刻 +${days} 日`;

describe("W146 wall copy is derived from the entitlements constants", () => {
  const newCounter = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w146-"));
    return {
      dir,
      counter: new DeepTaskCounter({
        storePath: path.join(dir, "ledger.json"),
        dailyLimit: 5,
      }),
    };
  };

  describe("counter.wallOptions (the primary wall payload)", () => {
    it("quotes the trial duration from PROMO_TRIAL_DAYS", () => {
      const { counter } = newCounter();
      const trial = counter.wallOptions().find((o) => o.id === "trial");
      expect(PROMO_TRIAL_DAYS).toBeGreaterThan(0);
      expect(trial.label).toBe(trialLabel(PROMO_TRIAL_DAYS));
      expect(trial.requiresCard).toBe(true);
    });

    it("quotes the referral duration from FULL_TRIAL_DAYS", () => {
      const { counter } = newCounter();
      const refer = counter.wallOptions().find((o) => o.id === "refer");
      expect(refer.label).toBe(referLabel(FULL_TRIAL_DAYS));
    });

    it("still offers all three routes in the Bible §5 order", () => {
      const { counter } = newCounter();
      expect(counter.wallOptions().map((o) => o.id)).toEqual(["teach", "trial", "refer"]);
    });
  });

  describe("gate.buildWallNotice (the deep_task_wall payload)", () => {
    // A duck-typed counter WITHOUT wallOptions forces the gate's own fallback
    // literals — the second place the durations were hardcoded.
    const fallbackGate = () =>
      new EntitlementGate({
        counter: { beginOrContinue: () => ({ allowed: true }) },
        accountManager: { getTier: () => "free" },
        mode: "enforce",
      });

    it("fallback trial option quotes PROMO_TRIAL_DAYS", () => {
      const wall = fallbackGate().buildWallNotice({ used: 5, limit: 5 });
      const trial = wall.options.find((o) => o.id === "trial");
      expect(trial.label).toBe(trialLabel(PROMO_TRIAL_DAYS));
    });

    it("fallback refer option quotes FULL_TRIAL_DAYS", () => {
      const wall = fallbackGate().buildWallNotice({ used: 5, limit: 5 });
      const refer = wall.options.find((o) => o.id === "refer");
      expect(refer.label).toBe(referLabel(FULL_TRIAL_DAYS));
    });

    it("the spoken message repeats the same durations as the buttons", () => {
      const wall = fallbackGate().buildWallNotice({ used: 5, limit: 5 });
      // Never silent (Bible §5): the AI is told to relay this text.
      expect(wall.mustRespond).toBe(true);
      expect(wall.type).toBe("deep_task_wall");
      expect(wall.message).toContain(trialLabel(PROMO_TRIAL_DAYS));
      expect(wall.message).toContain(`${FULL_TRIAL_DAYS} 日全能力`);
      // (a) manual teach path must always be offered.
      expect(wall.message).toContain("我一步步教你，唔收費");
    });

    it("the wall is never empty at the limit", () => {
      const wall = fallbackGate().buildWallNotice({ used: 5, limit: 5 });
      expect(wall.options).toHaveLength(3);
      expect(wall.message.trim().length).toBeGreaterThan(0);
      expect(wall.mustRespond).toBe(true);
    });
  });

  describe("regression lock: no hardcoded durations back in the wall copy", () => {
    const read = (rel) => fs.readFileSync(path.join(__dirname, "../../account", rel), "utf8");

    it("deep-task-counter.js wall copy has no literal trial/refer days", () => {
      const src = read("deep-task-counter.js");
      expect(src).not.toMatch(/開 Pro \$\{?30\}? 日/);
      expect(src).not.toMatch(/推薦朋友，即刻 \+14 日/);
    });

    it("entitlement-gate.js wall copy has no literal trial/refer days", () => {
      const src = read("entitlement-gate.js");
      expect(src).not.toMatch(/開 Pro 30 日免費試用/);
      expect(src).not.toMatch(/額外 14 日全能力/);
    });
  });
});
