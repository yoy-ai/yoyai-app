import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const notifierMod = require("../../account/referral-notifier.js");
const gateMod = require("../../account/entitlement-gate.js");
const { REFERRAL_BONUS_DAYS } = require("../../account/entitlements.js");

const { ReferralNotifier, buildWelcomeCopy, buildAwardCopy, CTA_ACTIONS } = notifierMod;
const { EntitlementGate } = gateMod;

/**
 * W144 — THE FRIEND IS FINALLY TOLD (Launch Bible §6 / §9.1).
 *
 * §6 pays BOTH sides of a referral:
 *
 *     "B completes FIRST Deep Task -> award fires -> both +14 days"
 *
 * W93/W130 built the delivery layer for the REFERRER only. `notifyAward()` is
 * the sole human-facing path, and it is addressed to A. The friend's own
 * +14 days were applied by `claimWelcomeBonus()` and then logged — nothing
 * more. So the single most valuable moment in the whole funnel happened in
 * silence: a brand-new user finished their very first Deep Task, silently got
 * two extra weeks, and had no idea. No reinforcement, no reason to refer.
 *
 * This suite pins the properties that make the fix safe:
 *
 *   1. DISPLAY ONLY — days come from the claim the manager actually paid. A
 *      7-day or 30-day claim must print 7 or 30, never a hard-coded 14.
 *   2. NEVER SILENT, NEVER NOISY — an award produces exactly one card; a
 *      non-award (`not_referred`, `already_claimed`) produces none.
 *   3. LOCAL-FIRST — the card is on disk BEFORE any network channel is tried,
 *      and it is already there when the paid-task path returns, because the
 *      gate fires this without awaiting and must not lose the reward.
 *   4. INDEPENDENT OF BILLING (§9.6) — a dead SMTP, a throwing transport or an
 *      unwritable outbox can never throw into the task path or roll back days.
 */

const NOW = Date.UTC(2026, 9, 21, 0, 0, 0);

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w144-"));
  return { dir, storePath: path.join(dir, "referral-notifications.json") };
}

function readOutbox(storePath) {
  return JSON.parse(fs.readFileSync(storePath, "utf8"));
}

// Single owner for "a notifier wired to this suite's clock and store". Four call
// sites hand-spelled `new ReferralNotifier({ storePath, clock: () => NOW, ... })`
// — the rig plus three injection tests — so adding a port, or moving the clock,
// meant editing four call sites and silently missing three of them.
function makeNotifier({ storePath, env = {}, transports } = {}) {
  const opts = { storePath, clock: () => NOW, env };
  // Only pass the adapter when the test really injects one: an explicit
  // `transports: undefined` would mean "no adapters", which is a different claim.
  if (transports) opts.transports = transports;
  return new ReferralNotifier(opts);
}

// The one shape of "email credentials are configured". Hand-spelled at 2 sites.
const EMAIL_ENV = { YOY_EMAIL_API_KEY: "k", YOY_EMAIL_FROM: "from@example.com" };

// The one shape of "the friend's claim paid out". Twelve call sites hand-wrote
// awarded/days/referrerCode, so a change to the claim contract (say a `settled`
// flag) would have been applied to one and missed by eleven.
function paidClaim(referrerCode, days = 14) {
  return { awarded: true, days, referrerCode };
}

// Single owner for the per-test store rig. Both describes below hand-copied the
// same mkdtemp + notifier wiring + rmSync cleanup, so a fix to one never reached
// the other. Cleanup stays best-effort but is no longer silent: one bounded line
// keeps a leaked temp dir visible without turning a passing suite red.
function makeRig() {
  const { dir, storePath } = tmpStore();
  return { dir, storePath, notifier: makeNotifier({ storePath }) };
}

function dropRig(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    const why = e && e.message ? String(e.message).slice(0, 120) : "unknown";
    console.warn(`[w144] temp store not removed: ${dir} (${why})`);
  }
}

// ---------------------------------------------------------------- copy builder

describe("buildWelcomeCopy — display only", () => {
  it("celebrates the friend's real paid days", () => {
    const card = buildWelcomeCopy({
      claim: paidClaim("REF123"),
    });

    expect(card.skip).toBeUndefined();
    expect(card.kind).toBe("welcome_bonus");
    expect(card.tone).toBe("celebrate");
    expect(card.placement).toBe("welcome");
    expect(card.ctaAction).toBe("refer");
    expect(card.referrerCode).toBe("REF123");
    expect(card.title).toContain("14");
    expect(card.body).toContain("14");
  });

  it("prints the number that was actually paid, never a hard-coded 14", () => {
    const card = buildWelcomeCopy({
      claim: paidClaim("REF123", 30),
    });

    expect(card.title).toContain("30");
    expect(card.body).toContain("30");
    expect(card.title).not.toContain("14");
  });

  it("falls back to the shared constant only when the claim omits days", () => {
    const card = buildWelcomeCopy({ claim: { awarded: true, referrerCode: "REF123" } });
    expect(card.title).toContain(String(REFERRAL_BONUS_DAYS));
  });

  it("stays silent when nothing was awarded", () => {
    for (const reason of ["not_referred", "already_claimed", "invalid_friend_code"]) {
      const card = buildWelcomeCopy({ claim: { awarded: false, days: 0, reason } });
      expect(card.skip).toBe(true);
      expect(card.reason).toBe(reason);
    }
  });

  it("tolerates a missing claim without throwing", () => {
    const card = buildWelcomeCopy({});
    expect(card.skip).toBe(true);
    expect(card.reason).toBe("not_awarded");
  });

  it("only ever emits wall-vocabulary CTA ids", () => {
    const card = buildWelcomeCopy({ claim: { awarded: true, days: 14 } });
    expect(CTA_ACTIONS).toContain(card.ctaAction);
  });
});

// --------------------------------------------------------------- notification

describe("notifyWelcomeBonus — local first, never silent", () => {
  let dir;
  let storePath;
  let notifier;

  beforeEach(() => {
    ({ dir, storePath, notifier } = makeRig());
  });

  afterEach(() => {
    dropRig(dir);
  });

  it("persists the card and reports the in-app channel as delivered", async () => {
    const res = await notifier.notifyWelcomeBonus(paidClaim("FRIEND1"));

    expect(res.notified).toBe(true);
    expect(res.kind).toBe("welcome_bonus");
    expect(res.channels.in_app).toBe("ok");
    // No credentials configured -> a designed "pending_transport" state, not a lost reward.
    expect(res.channels.email).toBe("pending_transport");
    expect(res.channels.telegram).toBe("pending_transport");

    const onDisk = readOutbox(storePath);
    expect(onDisk.notifications).toHaveLength(1);
    const card = onDisk.notifications[0];
    expect(card.kind).toBe("welcome_bonus");
    expect(card.seen).toBe(false);
    expect(card.referrerCode).toBe("FRIEND1");
    expect(card.meta.side).toBe("friend");
    expect(card.meta.days).toBe(14);
  });

  it("is deduped per referrer so a replay cannot stack banners", async () => {
    const first = await notifier.notifyWelcomeBonus(paidClaim("R1"));
    const second = await notifier.notifyWelcomeBonus(paidClaim("R1"));

    expect(first.notified).toBe(true);
    expect(second.notified).toBe(false);
    expect(second.reason).toBe("duplicate");
    expect(notifier.list()).toHaveLength(1);
  });

  it("keeps one card per distinct referrer", async () => {
    await notifier.notifyWelcomeBonus(paidClaim("R1"));
    await notifier.notifyWelcomeBonus(paidClaim("R2"));

    expect(notifier.list()).toHaveLength(2);
  });

  it("survives a throwing transport and still keeps the earned card", async () => {
    const n = makeNotifier({
      storePath,
      env: EMAIL_ENV,
      transports: {
        email: async () => {
          throw new Error("smtp down");
        },
      },
    });

    const res = await n.notifyWelcomeBonus(paidClaim("R3"));

    expect(res.notified).toBe(true);
    expect(res.channels.email).toBe("failed");
    expect(n.list()).toHaveLength(1);
  });

  it("delivers over email when credentials and an adapter exist", async () => {
    const sent = [];
    const n = makeNotifier({
      storePath,
      env: EMAIL_ENV,
      transports: {
        email: async (card) => {
          sent.push(card);
        },
      },
    });

    const res = await n.notifyWelcomeBonus(paidClaim("R4"));

    expect(res.channels.email).toBe("ok");
    expect(sent).toHaveLength(1);
    // The adapter carries the already-finished copy — it invents nothing.
    expect(sent[0].title).toContain("14");
  });

  it("never throws when the outbox cannot be written", async () => {
    // Parent path is a FILE, so mkdirSync for the outbox must fail.
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    const bad = makeNotifier({
      storePath: path.join(blocker, "nested", "referral-notifications.json"),
      env: {},
    });

    const res = await bad.notifyWelcomeBonus(paidClaim("R5"));

    // Delivery state is reported honestly; nothing is thrown into the award path.
    expect(res.notified).toBe(true);
  });

  it("says nothing at all when nothing was awarded", async () => {
    const res = await notifier.notifyWelcomeBonus({
      awarded: false,
      days: 0,
      reason: "not_referred",
    });

    expect(res.notified).toBe(false);
    expect(res.reason).toBe("not_referred");
    expect(notifier.list()).toHaveLength(0);
  });

  it("lands in the same inbox read model and can be marked seen", async () => {
    const res = await notifier.notifyWelcomeBonus(paidClaim("R6"));

    expect(notifier.unseenCount()).toBe(1);
    expect(notifier.markSeen(res.id)).toBe(1);
    expect(notifier.unseenCount()).toBe(0);
  });
});

// ------------------------------------------------------------------ gate wiring

describe("EntitlementGate wiring — the friend is told the moment the bonus is paid", () => {
  let dir;
  let storePath;
  let notifier;

  beforeEach(() => {
    ({ dir, storePath, notifier } = makeRig());
  });

  afterEach(() => {
    dropRig(dir);
  });

  function makeGate({ claim, referral, notif }) {
    return new EntitlementGate({
      clock: () => NOW,
      counter: { beginOrContinue: () => ({}) },
      referral: referral === undefined ? { claimWelcomeBonus: () => claim } : referral,
      notifier: notif === undefined ? notifier : notif,
      pricingStore: null,
      activationStamp: null,
    });
  }

  it("persists the welcome card synchronously, without changing the sync contract", () => {
    const claim = paidClaim("R7");
    const gate = makeGate({ claim });

    const result = gate.noteDeepTaskCompleted({ now: NOW });

    // Callers (tool-executor) still get the claim directly — no await required.
    expect(result).toEqual(claim);
    expect(typeof result.then).toBe("undefined");

    // And the reward is ALREADY on disk when that call returns. This is the
    // local-first guarantee: a closed app or dead network cannot swallow it.
    const onDisk = readOutbox(storePath);
    expect(onDisk.notifications).toHaveLength(1);
    expect(onDisk.notifications[0].kind).toBe("welcome_bonus");
    expect(onDisk.notifications[0].referrerCode).toBe("R7");
  });

  it("writes no card when the bonus was not awarded", () => {
    const gate = makeGate({
      claim: { awarded: false, days: 0, referrerCode: null, reason: "not_referred" },
    });

    gate.noteDeepTaskCompleted({ now: NOW });

    expect(fs.existsSync(storePath)).toBe(false);
  });

  it("never throws when notifications are disabled", () => {
    const claim = paidClaim("R8");
    const gate = makeGate({ claim, notif: null });

    expect(() => gate.noteDeepTaskCompleted({ now: NOW })).not.toThrow();
    expect(gate.noteDeepTaskCompleted({ now: NOW })).not.toBeUndefined();
  });

  it("keeps the paid-task path alive when the referral layer explodes", () => {
    const gate = makeGate({
      referral: {
        claimWelcomeBonus: () => {
          throw new Error("ledger corrupt");
        },
      },
    });

    expect(() => gate.noteDeepTaskCompleted({ now: NOW })).not.toThrow();
    expect(gate.noteDeepTaskCompleted({ now: NOW })).toBeNull();
  });

  it("leaves the referrer-side card exactly as it was", () => {
    const gate = makeGate({ claim: { awarded: false, reason: "not_referred" } });

    expect(typeof gate._notifyReferralAward).toBe("function");

    const awardCard = buildAwardCopy({
      completion: { friendCode: "F1", totalAwards: 1 },
      settlement: { settled: true, kind: "days", days: 14 },
    });
    expect(awardCard.kind).toBe("award_days");
    expect(awardCard.placement).toBe("award");
  });
});
