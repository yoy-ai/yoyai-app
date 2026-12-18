import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { ReferralManager } = require("../../account/referral-manager.js");
const { FREE_DAILY_DEEP_TASK_LIMIT, FULL_TRIAL_DAYS } = require("../../account/entitlements.js");

const meterUi = require("../../renderer/js/entitlement-meter.js");

const DAY = 24 * 60 * 60 * 1000;

/**
 * W138 — THE METER/WALL CONTRACT (Launch Bible §4/§5, principle §9.1 "NEVER silent").
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * W88/W90 pin the renderer meter against HAND-ROLLED fixtures
 * ({ visible: true, used: 3, limit: 5 }), and W129 pins its localisation the
 * same way. W115 walks a real user to the wall but only asserts GATE-side
 * fields (gate.getMeter().used / .exhausted).
 *
 * Which means the seam itself — the moment the gate's REAL payload object is
 * handed to the renderer's parser — was never exercised by any test.
 *
 * That seam is the single highest-risk silent failure in the product:
 *   normaliseMeter() reads TOP-LEVEL raw.used / raw.limit. If the gate ever
 *   renamed `used` -> `usedCount`, or re-nested it under `status:{used,limit}`
 *   (which checkTool's deny payload already does), then normaliseMeter returns
 *   { visible: false } and the persistent "today 3/5" pill plus the wall both
 *   vanish. W88/W129 would still pass (they never see a real payload) and W115
 *   would still pass (it never calls the renderer). The product would go mute
 *   and every existing test would stay green.
 *
 * Bible §5: "ABSOLUTELY FORBIDDEN: error messages, refusals, silently
 * stopping. A mute product = user thinks it's broken = 1-star review."
 *
 * This suite closes that gap: it feeds the gate's REAL output into the REAL
 * renderer parser, and it includes a mutation guard proving the test fails
 * if the field names ever drift.
 *
 * Display/entitlement logic only — no network, no credentials.
 */

describe("W138 — real gate payloads survive the renderer meter", () => {
  let dir;
  let storePath;
  let referralPath;
  let clock;
  let counter;
  let referral;
  let gate;

  /** Build a gate whose 14-day honeymoon is already over (5/day applies). */
  const rebuildPastTrial = () => {
    for (const p of [storePath, referralPath]) {
      try {
        fs.rmSync(p, { force: true });
      } catch (_) {
        /* first run */
      }
    }
    counter = new DeepTaskCounter({
      storePath,
      dailyLimit: FREE_DAILY_DEEP_TASK_LIMIT,
      clock: () => clock,
    });
    // Trial began (FULL_TRIAL_DAYS + 1) days ago => honeymoon has ended.
    counter.ensureTrialStarted(clock - (FULL_TRIAL_DAYS + 1) * DAY);
    referral = new ReferralManager({ storePath: referralPath, clock: () => clock });
    gate = new EntitlementGate({
      counter,
      referral,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
    });
    return gate;
  };

  const runDeepTask = (n) => {
    const key = `task-${n}`;
    gate.beginUserTurn(key);
    return gate.checkTool("mouse_click", { taskKey: key });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w138-"));
    storePath = path.join(dir, "ledger.json");
    referralPath = path.join(dir, "referral-state.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    rebuildPastTrial();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  // ── THE PIN: every field the renderer depends on must exist, top-level, on
  //    the gate's real payload. This is the assertion that would have caught
  //    any rename/re-nest drift.
  it("the gate's real getMeter() carries every field normaliseMeter() reads", () => {
    const real = gate.getMeter();
    // The exact three the parser cannot work without. If any is missing,
    // normaliseMeter() returns { visible: false } => mute product.
    expect(real).toHaveProperty("used");
    expect(real).toHaveProperty("limit");
    expect(real).toHaveProperty("visible");
    // Supporting fields the meter/tooltip/cap panel also consume.
    expect(real).toHaveProperty("capNotice");
    expect(real).toHaveProperty("mode");
    expect(typeof real.used).toBe("number");
    expect(typeof real.limit).toBe("number");
    expect(typeof real.visible).toBe("boolean");
  });

  // ── Bible §4: "Show 'today 3/5' persistently."
  it("mid-quota (3/5): the real payload paints a visible 3/5 meter", () => {
    runDeepTask(1);
    runDeepTask(2);
    runDeepTask(3);

    const m = meterUi.normaliseMeter(gate.getMeter());
    expect(m.visible).toBe(true);
    expect(m.used).toBe(3);
    expect(m.limit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(m.remaining).toBe(2);
    expect(m.exhausted).toBe(false);
    expect(m.state).toBe("ok");
    expect(meterUi.formatMeterText(gate.getMeter())).toContain("3/5");
  });

  // ── Bible §4: the last one is a warning, not a silent cliff.
  it("last one (4/5): the real payload reaches the warn state", () => {
    for (let i = 1; i <= 4; i += 1) runDeepTask(i);

    const m = meterUi.normaliseMeter(gate.getMeter());
    expect(m.visible).toBe(true);
    expect(m.used).toBe(4);
    expect(m.remaining).toBe(1);
    expect(m.warn).toBe(true);
    expect(m.state).toBe("warn");
  });

  // ── Bible §4/§5: exhausted must be LOUD, never a vanished quota.
  it("exhausted (5/5): the real payload reaches the exhausted state", () => {
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i += 1) runDeepTask(i);

    const m = meterUi.normaliseMeter(gate.getMeter());
    expect(m.visible).toBe(true);
    expect(m.used).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(m.remaining).toBe(0);
    expect(m.exhausted).toBe(true);
    expect(m.state).toBe("exhausted");
    expect(meterUi.formatMeterText(gate.getMeter())).toContain("5/5");
  });

  // ── Bible §3: during the 14-day honeymoon nothing is limited, so the meter
  //    must stay quiet rather than nag a user who has no wall to hit.
  it("inside the honeymoon the meter stays hidden (no nagging)", () => {
    // Fresh gate with the trial starting now => unlimited access.
    try {
      fs.rmSync(storePath, { force: true });
    } catch (_) {
      /* ignore */
    }
    counter = new DeepTaskCounter({
      storePath,
      dailyLimit: FREE_DAILY_DEEP_TASK_LIMIT,
      clock: () => clock,
    });
    counter.ensureTrialStarted(clock);
    referral = new ReferralManager({ storePath: referralPath, clock: () => clock });
    gate = new EntitlementGate({
      counter,
      referral,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
    });

    expect(gate.getAccess().unlimited).toBe(true);
    const m = meterUi.normaliseMeter(gate.getMeter());
    expect(m.visible).toBe(false);
    expect(m.state).toBe("hidden");
    expect(meterUi.formatMeterText(gate.getMeter())).toBe("");
  });

  // ── Bible §5: THE WALL. A real deny must reach the renderer as three
  //    choices, with prose. Never an error, never silence.
  it("a real deny produces a speakable wall with all three choices", () => {
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i += 1) runDeepTask(i);

    // The 6th distinct goal is the one that hits the wall.
    const blocked = runDeepTask(FREE_DAILY_DEEP_TASK_LIMIT + 1);
    expect(blocked.allow).toBe(false);
    expect(blocked.denyReason).toBe("free_deep_task_quota_exhausted");
    expect(blocked.notice).toBeTruthy();

    // Feed the gate's REAL notice into the renderer's REAL parser.
    const wall = meterUi.normaliseWallNotice(blocked.notice);
    expect(wall.type).toBe("deep_task_wall");
    expect(wall.used).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    expect(wall.limit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    // The three options, in the canonical order the dispatcher expects.
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
    expect(wall.options).toHaveLength(3);
    // Bible §5 — NEVER silent: there must be prose to relay.
    expect(typeof wall.message).toBe("string");
    expect(wall.message.length).toBeGreaterThan(0);
    expect(blocked.notice.mustRespond).toBe(true);
  });

  // ── The wall's option ids are the ONLY vocabulary the UI dispatches on.
  //    Drift here = a dead click at the exact moment the user is blocked.
  it("the wall's option ids match the renderer's dispatch vocabulary", () => {
    for (let i = 1; i <= FREE_DAILY_DEEP_TASK_LIMIT; i += 1) runDeepTask(i);
    const blocked = runDeepTask(FREE_DAILY_DEEP_TASK_LIMIT + 1);

    const wall = meterUi.normaliseWallNotice(blocked.notice);
    const allowed = new Set(meterUi.WALL_ACTIONS);
    for (const id of wall.actions) {
      expect(allowed.has(id)).toBe(true);
    }
    // No dead clicks: every option carries a label to render.
    for (const opt of wall.options) {
      expect(typeof opt.label).toBe("string");
      expect(opt.label.length).toBeGreaterThan(0);
    }
  });

  // ── MUTATION GUARD. Proves this suite actually protects the seam: rename
  //    `used` the way a careless refactor would, and the meter must go mute.
  //    If this ever passes as "visible", the pin above has stopped working.
  it("mutation guard: renaming used -> usedCount would silence the meter", () => {
    runDeepTask(1);
    const real = gate.getMeter();

    const mutated = { ...real, usedCount: real.used };
    delete mutated.used;

    const m = meterUi.normaliseMeter(mutated);
    expect(m.visible).toBe(false);
    expect(m.state).toBe("hidden");
    expect(meterUi.formatMeterText(mutated)).toBe("");
  });
});
