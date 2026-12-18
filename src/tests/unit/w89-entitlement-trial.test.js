import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");

const UI_SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
const PRELOAD_SRC = path.join(__dirname, "../../preload.js");
const IPC_SRC = path.join(__dirname, "../../account/entitlement-ipc-handlers.js");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-10-20T00:00:00Z");

/**
 * W89 — WALL CHOICE (b): the Pro trial must actually work (Launch Bible §5).
 *
 * W88 shipped the wall, but choice (b) was a dead click: it dispatched an
 * event nobody listened to and closed the wall. A dead button on the revenue
 * path is the "silent product" the Bible forbids outright.
 *
 * This suite pins: trial granted once per machine, unlimited access while it
 * runs, a clean fall back to the free quota afterwards, paying customers never
 * downgraded, and the UI re-presenting the wall if the grant fails.
 */

describe("W89 Pro trial — gate + counter behaviour", () => {
  function makeGate(tier = "free") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w89-"));
    const storePath = path.join(dir, "ledger.json");
    const nowRef = { t: T0 };
    const counter = new DeepTaskCounter({ storePath, clock: () => nowRef.t });
    const gate = new EntitlementGate({
      counter,
      accountManager: { getTier: () => tier },
      mode: "enforce",
      clock: () => nowRef.t,
    });
    return { gate, counter, storePath, nowRef };
  }

  it("grants the 14-day trial exactly once per machine", () => {
    const { gate } = makeGate();
    const first = gate.startTrial({ now: T0 });
    expect(first.success).toBe(true);
    expect(first.started).toBe(true);
    expect(first.alreadyStarted).toBe(false);
    expect(Date.parse(first.until) - T0).toBe(14 * DAY);

    const second = gate.startTrial({ now: T0 + DAY });
    expect(second.success).toBe(true);
    expect(second.started).toBe(false);
    expect(second.alreadyStarted).toBe(true);
    // Idempotent: the clock is never re-armed, which is the anti-re-trial rule.
    expect(second.until).toBe(first.until);
  });

  it("unlocks unlimited Deep Tasks the moment the trial starts", () => {
    const { gate, nowRef } = makeGate();
    // First run arms the machine-bound 14-day honeymoon at T0...
    gate.getAccess({ now: T0 });
    // ...so moving the clock past it is what puts us on the free quota, which
    // is the only state where "the trial unlocks more" means anything.
    nowRef.t = T0 + 15 * DAY;
    const before = gate.getAccess({ now: nowRef.t });
    expect(before.unlimited).toBe(false);
    expect(before.limit).toBe(5);

    gate.startTrial({ now: nowRef.t });
    const after = gate.getAccess({ now: nowRef.t });
    expect(after.unlimited).toBe(true);
    expect(after.reason).toBe("pro_trial");
    expect(after.limit).toBeNull();
    expect(after.remaining).toBeNull();
    expect(after.label).toContain("試用");
    expect(Date.parse(after.trialEndsAt) - nowRef.t).toBe(14 * DAY);
  });

  it("falls back to the 5/day free quota once the trial expires", () => {
    const { gate, nowRef } = makeGate();
    gate.startTrial({ now: T0 });

    nowRef.t = T0 + 14 * DAY + 1000; // one second past expiry
    const after = gate.getAccess({ now: nowRef.t });
    expect(after.unlimited).toBe(false);
    expect(after.reason).not.toBe("pro_trial");
    expect(after.limit).toBe(5);
  });

  it("never downgrades a paying Pro customer", () => {
    const { gate } = makeGate("pro");
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(true);
    expect(res.alreadyPro).toBe(true);
    expect(res.started).toBe(false);
    expect(res.until).toBeNull();

    const access = gate.getAccess({ now: T0 });
    expect(access.reason).toBe("paid");
    expect(access.unlimited).toBe(true);
  });

  it("survives a counter re-read — the trial is machine-bound, not session-bound", () => {
    const { gate, storePath } = makeGate();
    const first = gate.startTrial({ now: T0 });

    const reopened = new DeepTaskCounter({ storePath, clock: () => T0 + DAY });
    const gate2 = new EntitlementGate({
      counter: reopened,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => T0 + DAY,
    });
    const again = gate2.startTrial({ now: T0 + DAY });
    expect(again.alreadyStarted).toBe(true);
    expect(again.until).toBe(first.until);
  });

  it("keeps the meter out of the way while the trial is unlimited", () => {
    const { gate } = makeGate();
    gate.startTrial({ now: T0 });
    const meter = gate.getMeter();
    expect(meter.visible).toBe(false);
  });
});

describe("W89 Pro trial — wiring (display only)", () => {
  it("exposes the trial bridge from preload", () => {
    const src = fs.readFileSync(PRELOAD_SRC, "utf8");
    expect(src).toContain("startEntitlementTrial");
    expect(src).toContain("entitlement-start-trial");
  });

  it("registers a main-process handler for the trial", () => {
    const src = fs.readFileSync(IPC_SRC, "utf8");
    expect(src).toContain('ipcMain.handle("entitlement-start-trial"');
    expect(src).toContain("gate.startTrial");
  });

  it("routes wall choice (b) to the bridge instead of a dead click", () => {
    const src = fs.readFileSync(UI_SRC, "utf8");
    expect(src).toContain('action === "trial"');
    expect(src).toContain("startEntitlementTrial");
    expect(src).toContain("yoy:pro-trial-started");
  });

  it("NEVER hides the wall when the trial grant fails (Bible §5: never silent)", () => {
    const src = fs.readFileSync(UI_SRC, "utf8");
    const start = src.indexOf("function requestTrial");
    const end = src.indexOf("function dispatchWallAction");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    // On failure it must speak again with the remaining two choices.
    expect(body).toContain("speakAgain");
    expect(body).toContain("openWallFromMeter");
  });

  it("keeps pricing numbers out of the renderer", () => {
    const src = fs.readFileSync(UI_SRC, "utf8");
    // Display only — the UI must never hardcode the trial length or prices.
    expect(src).not.toContain("PROMO_TRIAL_DAYS");
    expect(src).not.toContain("$29");
  });
});
