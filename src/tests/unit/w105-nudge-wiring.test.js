import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const nudge = require("../../renderer/js/entitlement-nudge.js");

const ROOT = path.join(__dirname, "../..");
const PRELOAD_SRC = path.join(ROOT, "preload.js");
const IPC_SRC = path.join(ROOT, "account/entitlement-ipc-handlers.js");
const NUDGE_SRC = path.join(ROOT, "renderer/js/entitlement-nudge.js");
const INDEX_SRC = path.join(ROOT, "renderer/index.html");

/**
 * W105 — THE SELF-PROMOTE BANNER FINALLY HAS A VOICE (Launch Bible §7).
 *
 * W91 shipped entitlement-nudge.js with a green test suite and zero wiring:
 *
 *   1. it was loaded in index.html but NEVER booted (the meter had a
 *      DOMContentLoaded hook; the nudge did not), so placements 2/3/4 could
 *      never appear in a real session;
 *   2. it asked the bridge for getEntitlementNudge() — which did not exist in
 *      preload, and had no IPC handler behind it either, so even a manual
 *      init() could only ever paint the generic fallback;
 *   3. its CTA dispatched a CustomEvent that NOTHING listened for — a
 *      guaranteed dead click, the exact failure W90 fixed for the wall.
 *
 * A promo surface that can never render is worse than absent: it looks
 * shipped, is counted as done, and earns nothing.
 *
 * This suite pins the whole chain: main context -> bridge -> boot -> click.
 */

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 5, 1, 10, 0, 0).getTime();

describe("W105 - nudge wiring (Bible §7)", () => {
  let dir;
  let storePath;
  let counter;
  let gate;

  const build = (trialAgeDays = 0) => {
    // ensureTrialStarted() is idempotent by design (a machine's 14-day clock
    // must never be reset), so an aged trial needs a genuinely fresh ledger.
    try {
      fs.rmSync(storePath, { force: true });
    } catch (_) {
      /* first run */
    }
    counter = new DeepTaskCounter({
      storePath,
      dailyLimit: 5,
      clock: () => NOW,
    });
    counter.ensureTrialStarted(NOW - trialAgeDays * DAY);
    gate = new EntitlementGate({
      counter,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => NOW,
    });
    return gate;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w105-"));
    storePath = path.join(dir, "ledger.json");
    nudge.resetDismissals();
    build(0);
  });

  afterEach(() => {
    nudge.resetDismissals();
    delete globalThis.YOYEntitlementMeter;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  // ── main-side context ──────────────────────────────────────────────────
  describe("gate.getNudgeContext()", () => {
    it("derives the free-window end from the same clock the gate bills from", () => {
      const ctx = gate.getNudgeContext({ now: NOW });
      // Fresh trial => exactly 14 days from the machine-bound start.
      expect(ctx.freeEndsAt).toBe(new Date(NOW + 14 * DAY).toISOString());
    });

    it("carries plan, today's usage and the event flag", () => {
      const ctx = gate.getNudgeContext({ now: NOW, justCompletedTask: true });
      expect(ctx.plan).toBe("free");
      expect(ctx.tasksCompletedToday).toBe(0);
      expect(ctx.justCompletedTask).toBe(true);
      expect(ctx.now).toBe(NOW);
    });

    it("defaults justCompletedTask to false (no invented events)", () => {
      expect(gate.getNudgeContext({ now: NOW }).justCompletedTask).toBe(false);
    });

    it("reports no award when this machine has never referred anyone", () => {
      // Stubbed so the assertion cannot depend on the developer's real
      // referral ledger (~/.yoy) which earlier runs may have written to.
      gate._getReferral = () => ({
        getLastAwardedAt: () => null,
        getStats: () => ({ code: null }),
      });
      const ctx = gate.getNudgeContext({ now: NOW });
      expect(ctx.referralAwardedAt).toBeNull();
      expect(ctx.referralCode).toBeNull();
    });

    it("forwards the newest award timestamp and the share code", () => {
      const awardedAt = new Date(NOW - 60 * 1000).toISOString();
      gate._getReferral = () => ({
        getLastAwardedAt: () => awardedAt,
        getStats: () => ({ code: "A7X9" }),
      });
      const ctx = gate.getNudgeContext({ now: NOW });
      expect(ctx.referralAwardedAt).toBe(awardedAt);
      expect(ctx.referralCode).toBe("A7X9");
    });

    it("never throws when the counter explodes (fail-soft, Bible §5)", () => {
      gate.counter = {
        getStatus: () => {
          throw new Error("boom");
        },
        beginOrContinue: () => ({}),
      };
      let ctx;
      expect(() => {
        ctx = gate.getNudgeContext({ now: NOW });
      }).not.toThrow();
      expect(ctx.error).toBe("boom");
      expect(ctx.freeEndsAt).toBeNull();
      expect(ctx.plan).toBe("free");
    });
  });

  // ── the actual decision, end to end ────────────────────────────────────
  describe("context -> placement", () => {
    it("a free window closing in 2 days selects the expiry placement", () => {
      const nearEnd = build(12); // 14 - 12 = 2 days left
      const ctx = nearEnd.getNudgeContext({ now: NOW });
      expect(nudge.selectPlacement(ctx, NOW)).toBe("expiry");
    });

    it("a brand-new free window is not nagged yet", () => {
      const ctx = gate.getNudgeContext({ now: NOW });
      expect(nudge.selectPlacement(ctx, NOW)).toBeNull();
    });

    it("a fresh award outranks the expiry warning", () => {
      const ctx = {
        referralAwardedAt: new Date(NOW - 1000).toISOString(),
        freeEndsAt: new Date(NOW + 2 * DAY).toISOString(),
        justCompletedTask: true,
      };
      expect(nudge.selectPlacement(ctx, NOW)).toBe("award");
    });

    it("an empty context keeps the banner hidden instead of inventing a nudge", () => {
      expect(nudge.selectPlacement({}, NOW)).toBeNull();
    });
  });

  // ── the wiring that was missing ────────────────────────────────────────
  describe("wiring", () => {
    it("preload bridges getEntitlementNudge to the IPC channel", () => {
      const src = fs.readFileSync(PRELOAD_SRC, "utf8");
      expect(src).toContain("getEntitlementNudge:");
      expect(src).toContain('ipcRenderer.invoke("entitlement-get-nudge")');
    });

    it("preload exposes onEntitlementNudge on the push channel", () => {
      const src = fs.readFileSync(PRELOAD_SRC, "utf8");
      expect(src).toContain("onEntitlementNudge:");
      expect(src).toContain('"entitlement-nudge"');
    });

    it("main registers the entitlement-get-nudge handler", () => {
      const src = fs.readFileSync(IPC_SRC, "utf8");
      expect(src).toContain('ipcMain.handle("entitlement-get-nudge"');
      expect(src).toContain("getNudgeContext");
    });

    it("the nudge module boots itself (the W91 defect)", () => {
      const src = fs.readFileSync(NUDGE_SRC, "utf8");
      expect(src).toContain("function boot(");
      expect(src).toContain("DOMContentLoaded");
      // and actually calls it outside of the no-browser path
      expect(src).toContain("boot();");
    });

    it("index.html loads the wall before the banner (no orphan CTA)", () => {
      const html = fs.readFileSync(INDEX_SRC, "utf8");
      const meterAt = html.indexOf("js/entitlement-meter.js");
      const nudgeAt = html.indexOf("js/entitlement-nudge.js");
      expect(meterAt).toBeGreaterThan(-1);
      expect(nudgeAt).toBeGreaterThan(-1);
      expect(meterAt).toBeLessThan(nudgeAt);
    });
  });

  // ── no dead clicks ─────────────────────────────────────────────────────
  describe("CTA routing", () => {
    it("hands the action to the wall instead of relying on a listener", () => {
      const calls = [];
      globalThis.YOYEntitlementMeter = {
        dispatchWallAction: (action) => {
          calls.push(action);
          return { action };
        },
      };
      const result = nudge.dispatchNudgeAction("refer");
      expect(calls).toEqual(["refer"]);
      expect(result.dispatched).toBe(true);
      expect(result.via).toBe("wall");
    });

    it("still reports the action even with no wall available (never silent)", () => {
      const result = nudge.dispatchNudgeAction("trial");
      expect(result.action).toBe("trial");
      expect(result.via).toBeUndefined();
    });

    it("collapses unknown ids to the free 'teach' route", () => {
      const calls = [];
      globalThis.YOYEntitlementMeter = {
        dispatchWallAction: (action) => {
          calls.push(action);
          return { action };
        },
      };
      const result = nudge.dispatchNudgeAction("__nonsense__");
      expect(result.action).toBe("teach");
      expect(calls).toEqual(["teach"]);
    });
  });
});
