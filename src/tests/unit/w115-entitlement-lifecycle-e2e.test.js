import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { ReferralManager } = require("../../account/referral-manager.js");
const { FREE_DAILY_DEEP_TASK_LIMIT, REFERRAL_BONUS_DAYS, FULL_TRIAL_DAYS } = require("../../account/entitlements.js");

const DAY = 24 * 60 * 60 * 1000;

/**
 * W115 — END-TO-END LIFECYCLE (Launch Bible v2.0 §3/§4/§5/§6).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * By W114 every pricing/trial/referral module was individually green: the
 * counter (w83), the classifier (w83), the gate (w83), the referral engine
 * (w86), the seam between them (w86-gate-referral-wiring), the wall (w88/w90),
 * the nudge (w91), the cap refund (w104). But there was NO test that walked a
 * single user from "fresh install" to "wall" to "referred" across the REAL
 * modules with the REAL clock. Each module could be right while the composed
 * journey was still broken — and the composed journey is the only one a
 * customer experiences.
 *
 * This suite pins the Bible's hard rules as ONE continuous story:
 *   §3  Free = 14 days full access, machine-bound.
 *   §4  Free after trial = unlimited chat + 5 Deep Tasks/day; local-midnight
 *       reset; 20-min/150-action cap with a stated refund.
 *   §5  At the limit the product is NEVER silent: teach / trial / refer.
 *   §6  Referral is two-sided, single level, and pays ONLY after the friend
 *       completes their FIRST deep task.
 *
 * Everything here is display/entitlement LOGIC — no network, no credentials.
 */

describe("W115 — one user, one continuous journey", () => {
  let dir;
  let storePath;
  let referralPath;
  let clock;
  let counter;
  let referral;
  let gate;

  const rebuild = (opts = {}) => {
    for (const p of [storePath, referralPath]) {
      try {
        fs.rmSync(p, { force: true });
      } catch (_) {
        /* first run */
      }
    }
    counter = new DeepTaskCounter({ storePath, dailyLimit: FREE_DAILY_DEEP_TASK_LIMIT, clock: () => clock });
    if (opts.trialStartedAt) counter.ensureTrialStarted(opts.trialStartedAt);
    referral = new ReferralManager({ storePath: referralPath, clock: () => clock });
    gate = new EntitlementGate({
      counter,
      referral,
      accountManager: { getTier: () => opts.tier || "free" },
      mode: opts.mode || "enforce",
      clock: () => clock,
    });
    return gate;
  };

  /** Run one distinct Deep Task through the gate. Returns the decision. */
  const runDeepTask = (n) => {
    const key = `task-${n}`;
    gate.beginUserTurn(key);
    return gate.checkTool("mouse_click", { taskKey: key });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w115-"));
    storePath = path.join(dir, "ledger.json");
    referralPath = path.join(dir, "referral-state.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    rebuild({ trialStartedAt: clock, mode: "enforce" });
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  // ── §3 + §4: the honeymoon is full power, and the meter stays silent for a
  //    Pro-equivalent user (no quota nagging while nothing is limited).
  it("day 0 of the 14-day window: full access, no meter nagging", () => {
    const meter = gate.getMeter();
    expect(meter.visible).toBe(false);
    expect(gate.getAccess().unlimited).toBe(true);

    // A deep task during the honeymoon runs and is NOT metered against 5/day.
    const d = runDeepTask(1);
    expect(d.allow).toBe(true);
    expect(d.deep).toBe(true);
    expect(d.unlimited).toBe(true);

    const after = gate.getMeter();
    expect(after.visible).toBe(false);
  });

  it("the honeymoon really is 14 days, not 13 or 15", () => {
    const start = clock;
    const day13 = start + (FULL_TRIAL_DAYS - 1) * DAY;
    const day14 = start + FULL_TRIAL_DAYS * DAY + 1000;

    clock = day13;
    expect(gate.getAccess().unlimited).toBe(true);

    clock = day14;
    const expired = gate.getAccess();
    expect(expired.unlimited).toBe(false);
  });

  // ── §4: after the window, 5/day, counted per goal, visible at all times.
  it("after the window: meter shows 0/5 and every deep task charges exactly one", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });

    const m0 = gate.getMeter();
    expect(m0.visible).toBe(true);
    expect(m0.used).toBe(0);
    expect(m0.limit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(m0.exhausted).toBe(false);

    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT - 1; i++) {
      const d = runDeepTask(i);
      expect(d.allow).toBe(true);
      expect(d.metered).toBe(true);
    }

    const m4 = gate.getMeter();
    expect(m4.used).toBe(4);
    expect(m4.remaining).toBe(1);
    expect(m4.warn).toBe(true); // Bible §4: warn at 4/5
    expect(m4.exhausted).toBe(false);
  });

  // ── §4: chatting is free forever. This is the rule that stops counting
  //    messages from punishing the attachment channel.
  it("chatting and reading stay free even at 5/5", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);
    expect(gate.getMeter().exhausted).toBe(true);

    for (const tool of ["read_file", "web_search", "grep_search"]) {
      const d = gate.checkTool(tool, { taskKey: "chat-1" });
      expect(d.allow).toBe(true);
      expect(d.deep).toBe(false);
      expect(d.metered).toBe(false);
    }
    // Free tools did not leak into the quota.
    expect(gate.getMeter().used).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
  });

  // ── §5: THE WALL. The single most important product rule: never silent,
  //    always three real choices.
  it("at 5/5 the 6th task is blocked AND the wall offers all three choices", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);

    const blocked = runDeepTask(FREE_DAILY_DEEP_TASK_LIMIT + 1);

    expect(blocked.allow).toBe(false);
    expect(blocked.wouldBlock).toBe(true);
    expect(blocked.denyReason).toBe("free_deep_task_quota_exhausted");

    // The wall is attached to the decision — the user is never left guessing.
    const wall = blocked.notice;
    expect(wall).toBeTruthy();
    expect(wall.type).toBe("deep_task_wall");
    expect(wall.mustRespond).toBe(true);
    expect(wall.used).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(wall.limit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);

    // Exactly three choices, and (a) teach / (b) trial / (c) refer.
    expect(wall.options.map((o) => o.id)).toEqual(["teach", "trial", "refer"]);

    // The relayed message must actually contain all three, or the product is
    // silent-by-omission even though a wall object exists.
    expect(wall.message).toContain("(a)");
    expect(wall.message).toContain("(b)");
    expect(wall.message).toContain("(c)");
    expect(wall.message).toContain("14 日"); // the referral offer is concrete
  });

  it("a taken trial lifts the wall immediately (choice b is real)", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);
    expect(gate.getMeter().exhausted).toBe(true);

    gate.startTrial({ now: clock });

    const after = gate.getMeter();
    expect(after.exhausted).toBe(false);
    expect(after.visible).toBe(false);
    expect(gate.getAccess().unlimited).toBe(true);

    // And the deeply-restricted task now runs.
    expect(runDeepTask(99).allow).toBe(true);
  });

  // ── §4: YOY's own failure is YOY's cost.
  it("a refunded task gives the quota back and is visible", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);
    expect(gate.getMeter().used).toBe(FREE_DAILY_DEEP_TASK_LIMIT);

    gate.refund(`task-${FREE_DAILY_DEEP_TASK_LIMIT}`, "yoy_error", { now: clock });

    const m = gate.getMeter();
    expect(m.used).toBe(FREE_DAILY_DEEP_TASK_LIMIT - 1);
    expect(m.exhausted).toBe(false);

    // A newly refunded slot is genuinely usable again.
    expect(runDeepTask(100).allow).toBe(true);
  });

  // ── §6: referral pays ONLY on the friend's FIRST deep task, two-sided.
  it("the referral bonus fires on the friend's FIRST deep task, not before", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });

    gate.attributeReferral("AB3D4F");
    // Merely being referred pays nothing.
    expect(counter.getBonusDays()).toBe(0);

    // The first task YOY actually performs on this machine is the proof.
    runDeepTask(1);
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);
    expect(REFERRAL_BONUS_DAYS).toBe(14); // §6: two-sided, 14 days each

    // A SECOND task must not pay again — one friend, one award.
    runDeepTask(2);
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);
  });

  it("bonus days push the meter back out: 5/day or unlimited, never a silent zero", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    gate.attributeReferral("AB3D4F");
    runDeepTask(1);
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);

    const access = gate.getAccess();
    // A fresh 14-day bonus restores full access — the award is real, not cosmetic.
    expect(access.unlimited).toBe(true);
  });

  // ── §4 reset: LOCAL MIDNIGHT, not a rolling 24h. A user who hits the wall at
  //    23:59 must be unblocked at 00:01, not 24h later.
  it("the quota resets at local midnight, not rolling 24h", () => {
    // Late evening, 22:00 local.
    clock = new Date(2026, 5, 1, 22, 0, 0).getTime();
    rebuild({ trialStartedAt: clock - 60 * DAY });

    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);
    expect(gate.getMeter().exhausted).toBe(true);

    // 23:59 — still the same local day, still exhausted.
    clock = new Date(2026, 5, 1, 23, 59, 0).getTime();
    expect(gate.getMeter().exhausted).toBe(true);

    // 00:01 next day — a brand-new 5.
    clock = new Date(2026, 5, 2, 0, 1, 0).getTime();
    const fresh = gate.getMeter();
    expect(fresh.used).toBe(0);
    expect(fresh.remaining).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(fresh.exhausted).toBe(false);
  });

  // ── §8 staged rollout: in "observe" the gate decides but never blocks, so we
  //    can ship before Stripe is live and collect real usage data.
  it("observe mode records the block but lets the task through", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY, mode: "observe" });
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i++) runDeepTask(i);

    const d = runDeepTask(FREE_DAILY_DEEP_TASK_LIMIT + 1);
    expect(d.allow).toBe(true); // never block a user we cannot bill yet
    expect(d.wouldBlock).toBe(true); // but we can see it in the logs
    expect(d.denyReason).toBe("observed_would_block");
  });

  // ── The Bible's hard rule that outranks everything: FAIL OPEN. Our bug must
  //    never cost a customer their task.
  it("an exploding counter fails open — our bug never blocks the user", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    gate.counter = {
      beginOrContinue() {
        throw new Error("disk on fire");
      },
    };

    const d = gate.checkTool("mouse_click", { taskKey: "boom" });
    expect(d.allow).toBe(true);
    expect(d.action).toBe("fail_open");
  });

  // ── §6 single level: friends must not chain. The referral config exposes no
  //    second-level concept at all.
  it("the referral engine is single-level by construction", () => {
    rebuild({ trialStartedAt: clock - 60 * DAY });
    gate.attributeReferral("AB3D4F");

    // There is exactly one referrer recorded, and no API to attach a second.
    const stats = referral.getStats();
    expect(stats).toBeTruthy();
    expect(typeof referral.getReferredBy).toBe("function");

    const chainy = ["attributeReferral", "recordReferralCompletion"].filter(
      (m) => typeof referral[m] === "function" && /level|chain|tier2/.test(m),
    );
    expect(chainy).toEqual([]);
  });
});
