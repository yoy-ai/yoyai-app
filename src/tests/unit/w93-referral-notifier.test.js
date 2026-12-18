import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const notifierMod = require("../../account/referral-notifier.js");
const gateMod = require("../../account/entitlement-gate.js");

const { ReferralNotifier, buildAwardCopy, formatCredit, CTA_ACTIONS, EMAIL_ENV, TELEGRAM_ENV, MAX_OUTBOX } =
  notifierMod;

const { EntitlementGate } = gateMod;

/**
 * W93 — WORKSTREAM 8: NOTIFICATIONS ("YOY notifies A personally").
 *
 * Launch Bible §6 ends the referral flow with a promise nobody had built:
 *
 *   "B completes FIRST Deep Task → award fires → both +14 days →
 *    YOY notifies A personally"
 *
 * W86/W92 decide whether to pay and in what currency. This suite pins the
 * delivery layer, and specifically the four properties that make it safe:
 *
 *   1. DISPLAY ONLY — no pricing is invented here. Days come from the payout
 *      layer, money comes from settlement.creditCents. A Pro award is never
 *      turned back into days.
 *   2. NEVER SILENT (§9.1) — a refusal still speaks: held-for-review, yearly
 *      cap, and pending-retry all produce honest copy, never a celebration.
 *   3. LOCAL-FIRST — the in-app card is on disk before any network channel is
 *      tried, so a dead credential can never swallow an earned reward.
 *   4. NO DEAD CLICKS — every CTA id is one of the wall's own three actions.
 */

const NOW = Date.UTC(2026, 9, 20, 6, 0, 0);

let tmpDir;
let storePath;
/** Sole owner of "credentials configured" for channel tests: one spelling, both sites try it. */
const EMAIL_CREDS = { [EMAIL_ENV.key]: "k", [EMAIL_ENV.from]: "yoy@yoyai.io" };

function newNotifier(opts = {}) {
  return new ReferralNotifier({
    storePath,
    clock: () => NOW,
    randomFn: () => Buffer.from("a1b2c3d4e5f60708", "hex"),
    env: opts.env || {},
    transports: opts.transports || {},
  });
}

/** Shape returned by referralManager.recordFriendCompletion(). */
function awardedDays(over = {}) {
  return { awarded: true, days: 14, milestone: null, totalAwards: 1, friendCode: "ABC234", ...over };
}

/** Shape returned by ReferralPayout.settle() on the Free path. */
function settledDays(over = {}) {
  return {
    settled: true,
    kind: "days",
    days: 14,
    creditCents: 0,
    currency: "",
    totalBonusDays: null,
    notice: "+14 days",
    ...over,
  };
}

/** Shape returned by ReferralPayout.settle() on the Pro path. */
function settledCredit(over = {}) {
  return {
    settled: true,
    kind: "credit",
    days: 0,
    creditCents: 2900,
    currency: "AUD",
    notice: "$29 credit",
    ...over,
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w93-"));
  storePath = path.join(tmpDir, "referral-notifications.json");
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    // Best effort still has to speak: a leaked tmp tree must be visible, not vanish.
    console.error("[w93-referral-notifier] tmp teardown failed for " + tmpDir + ": " + e.message);
  }
});

// ------------------------------------------------------------------ 1. copy

describe("W93 buildAwardCopy — display only, never invents the reward", () => {
  it("Free award reports the days the payout layer actually paid", () => {
    const card = buildAwardCopy({ completion: awardedDays(), settlement: settledDays() });
    expect(card.kind).toBe("award_days");
    expect(card.tone).toBe("celebrate");
    expect(card.title).toContain("14");
    // Two-sided promise must be visible: both sides got the days (Bible §6).
    expect(card.body).toContain("你同佢");
    expect(card.ctaAction).toBe("refer");
  });

  it("Pro award is money, never days (Bible §6: credit, never subscription)", () => {
    const card = buildAwardCopy({
      completion: awardedDays({ days: 0 }),
      settlement: settledCredit(),
    });
    expect(card.kind).toBe("award_credit");
    expect(card.title).toContain("$29");
    // The regression this guards: a Pro award silently shown as "+0 日".
    expect(card.body).not.toContain("0 日");
    expect(card.body).toContain("Stripe");
  });

  it("amount is taken from the payout layer verbatim, never hard-coded", () => {
    const card = buildAwardCopy({
      completion: awardedDays(),
      settlement: settledCredit({ creditCents: 2950 }),
    });
    expect(card.title).toContain("$29.50");
  });

  it("formats unknown currencies honestly instead of guessing a symbol", () => {
    expect(formatCredit(2900, "AUD")).toBe("$29");
    expect(formatCredit(2950, "AUD")).toBe("$29.50");
    expect(formatCredit(2900, "JPY")).toBe("JPY 29");
    expect(formatCredit(undefined, "AUD")).toBe("$0");
  });

  it("celebrates a milestone in the same card (no second notification)", () => {
    const card = buildAwardCopy({
      completion: awardedDays({
        totalAwards: 3,
        milestone: { count: 3, label: "多 1 個月 Pro", days: 30, bonus: true },
      }),
      settlement: settledDays({ days: 44 }),
    });
    expect(card.title).toContain("3");
    expect(card.body).toContain("多 1 個月 Pro");
    expect(card.body).toContain("44");
  });
});

// -------------------------------------------------------------- 2. never silent

describe("W93 buildAwardCopy — the wall NEVER goes silent (Bible §9.1)", () => {
  it("a held-for-review award explains itself and does not celebrate", () => {
    const card = buildAwardCopy({
      completion: { awarded: false, reason: "manual_review", friendCode: "ABC234" },
      settlement: { settled: false, reason: "manual_review", notice: "held" },
    });
    expect(card.tone).not.toBe("celebrate");
    expect(card.kind).toBe("held_for_review");
    expect(card.body).toContain("審核");
    // The promise must survive the refusal — the user must not think it vanished.
    expect(card.body).toContain("唔會消失");
  });

  it("hitting the yearly cap still produces a real message", () => {
    const card = buildAwardCopy({
      completion: { awarded: false, reason: "yearly_cap" },
      settlement: { settled: false, reason: "yearly_cap" },
    });
    expect(card.kind).toBe("yearly_cap");
    expect(card.body).toContain("6");
    expect(card.ctaAction).toBe("trial"); // next best real step, not a dead end
  });

  it("an unknown failure still yields copy, never an empty card", () => {
    const card = buildAwardCopy({ completion: {}, settlement: {} });
    expect(card.title.length).toBeGreaterThan(0);
    expect(card.body.length).toBeGreaterThan(0);
    expect(card.tone).not.toBe("celebrate");
  });

  it("an already-awarded award is skipped, not re-announced", () => {
    const card = buildAwardCopy({
      completion: awardedDays(),
      settlement: { settled: false, reason: "already_settled" },
    });
    expect(card.skip).toBe(true);
  });
});

// ------------------------------------------------------------ 3. CTA vocabulary

describe("W93 — every CTA is a real wall action (no dead clicks)", () => {
  it("the vocabulary is the wall's own three ids", () => {
    expect(CTA_ACTIONS).toEqual(["teach", "trial", "refer"]);
  });

  it("every card this module can emit uses a live action", () => {
    const cards = [
      buildAwardCopy({ completion: awardedDays(), settlement: settledDays() }),
      buildAwardCopy({ completion: awardedDays(), settlement: settledCredit() }),
      buildAwardCopy({ completion: {}, settlement: { settled: false, reason: "manual_review" } }),
      buildAwardCopy({ completion: {}, settlement: { settled: false, reason: "yearly_cap" } }),
      buildAwardCopy({ completion: {}, settlement: {} }),
    ];
    for (const card of cards) {
      expect(CTA_ACTIONS).toContain(card.ctaAction);
    }
  });
});

// ------------------------------------------------------------- 4. local-first

describe("W93 notifyAward — persisted before any network channel", () => {
  it("writes the in-app card even with zero credentials configured", async () => {
    const n = newNotifier();
    const res = await n.notifyAward(awardedDays(), settledDays());

    expect(res.notified).toBe(true);
    expect(res.channels.in_app).toBe("ok");
    expect(fs.existsSync(storePath)).toBe(true);

    const rows = n.list();
    expect(rows).toHaveLength(1);
    expect(rows[0].seen).toBe(false);
    expect(rows[0].placement).toBe("award");
  });

  it("a throwing transport cannot lose the reward", async () => {
    const n = newNotifier({
      env: EMAIL_CREDS,
      transports: {
        email: () => {
          throw new Error("smtp down");
        },
      },
    });
    const res = await n.notifyAward(awardedDays(), settledDays());

    expect(res.notified).toBe(true);
    expect(res.channels.in_app).toBe("ok");
    expect(res.channels.email).toBe("failed");
    // Still exactly one readable card.
    expect(n.list()).toHaveLength(1);
  });

  it("delivers on email only when the env interface is populated", async () => {
    const sent = [];
    const n = newNotifier({
      env: EMAIL_CREDS,
      transports: { email: (card) => sent.push(card.id) },
    });
    const res = await n.notifyAward(awardedDays(), settledDays());

    expect(res.channels.email).toBe("ok");
    expect(sent).toHaveLength(1);
  });

  it("missing credentials degrade to a documented TODO, not a crash", async () => {
    const n = newNotifier({ transports: { email: () => {}, telegram: () => {} } });
    const res = await n.notifyAward(awardedDays(), settledDays());

    expect(res.channels.email).toBe("pending_transport");
    expect(res.channels.telegram).toBe("pending_transport");

    const todos = n.pendingCredentialTodos().join("\n");
    expect(todos).toContain(EMAIL_ENV.key);
    expect(todos).toContain(TELEGRAM_ENV.token);
  });
});

// ----------------------------------------------------------------- 5. dedupe

describe("W93 notifyAward — an award is announced exactly once", () => {
  it("replaying the same award does not stack banners", async () => {
    const n = newNotifier();
    expect((await n.notifyAward(awardedDays(), settledDays())).notified).toBe(true);

    const again = await n.notifyAward(awardedDays(), settledDays());
    expect(again.notified).toBe(false);
    expect(again.reason).toBe("duplicate");
    expect(n.list()).toHaveLength(1);
  });

  it("a genuinely new award (2nd friend) still notifies", async () => {
    const n = newNotifier();
    await n.notifyAward(awardedDays(), settledDays());
    const second = await n.notifyAward(awardedDays({ friendCode: "XYZ789", totalAwards: 2 }), settledDays());
    expect(second.notified).toBe(true);
    expect(n.list()).toHaveLength(2);
  });

  it("the same friend cannot be announced twice for the same award count", async () => {
    const n = newNotifier();
    await n.notifyAward(awardedDays(), settledDays());
    const dup = await n.notifyAward(awardedDays(), settledDays({ days: 14 }));
    expect(dup.notified).toBe(false);
  });
});

// ------------------------------------------------------------- 6. read model

describe("W93 read model — newest first, seen state, bounded outbox", () => {
  it("lists newest first and clears the badge on markSeen", async () => {
    const n = newNotifier();
    await n.notifyAward(awardedDays(), settledDays());
    await n.notifyAward(awardedDays({ friendCode: "XYZ789", totalAwards: 2 }), settledDays());

    const rows = n.list();
    expect(rows[0].friendCode).toBe("XYZ789");
    expect(n.unseenCount()).toBe(2);

    expect(n.markSeen(rows[0].id)).toBe(1);
    expect(n.unseenCount()).toBe(1);
    expect(n.list({ unseenOnly: true })).toHaveLength(1);

    n.markAllSeen();
    expect(n.unseenCount()).toBe(0);
  });

  it("keeps only the newest MAX_OUTBOX cards", async () => {
    const n = newNotifier();
    for (let i = 0; i < MAX_OUTBOX + 5; i += 1) {
      await n.notifyAward(
        awardedDays({ friendCode: `F${String(i).padStart(5, "0")}`, totalAwards: i + 1 }),
        settledDays(),
      );
    }
    const rows = n.list();
    expect(rows).toHaveLength(MAX_OUTBOX);
    // Newest survived, oldest trimmed.
    expect(rows[0].friendCode).toBe(`F${String(MAX_OUTBOX + 4).padStart(5, "0")}`);
  });

  it("survives a corrupt outbox file", () => {
    fs.writeFileSync(storePath, "{not json", "utf8");
    const n = newNotifier();
    expect(n.list()).toEqual([]);
    expect(n.unseenCount()).toBe(0);
  });

  it("stats expose the channel plan for the settings UI", () => {
    const n = newNotifier();
    const stats = n.getStats();
    expect(stats.channels.ready).toContain("in_app");
    expect(stats.channels.pending).toContain("email");
  });
});

// --------------------------------------------------------- 7. gate integration

describe("W93 entitlement gate — award and notification are decoupled", () => {
  /** Minimal counter contract; never touches the real ledger. */
  function fakeCounter() {
    return {
      beginOrContinue() {},
      addBonusDays: () => 14,
    };
  }

  /** Single owner for the gate wiring — `notifier` is the only thing that varies. */
  function newGate(notifier) {
    return new EntitlementGate({
      counter: fakeCounter(),
      mode: "observe",
      clock: () => NOW,
      notifier,
      referral: null,
      payout: null,
    });
  }

  it("settling an award attaches the delivered card to the settlement", async () => {
    const notifier = newNotifier();
    const gate = newGate(notifier);

    const settlement = await gate.settleReferralAward(awardedDays(), { plan: "free" });

    expect(settlement.settled).toBe(true);
    expect(settlement.notification).toBeTruthy();
    expect(settlement.notification.notified).toBe(true);
    expect(notifier.list()).toHaveLength(1);

    // The panel reads the same store.
    expect(gate.listReferralNotifications()).toHaveLength(1);
    expect(gate.markReferralNotificationsSeen()).toBe(1);
  });

  it("a broken notifier never blocks the money", async () => {
    const gate = newGate({
      notifyAward: () => {
        throw new Error("notifier exploded");
      },
    });

    const settlement = await gate.settleReferralAward(awardedDays(), { plan: "free" });

    // Reward stands; only the announcement is missing.
    expect(settlement.settled).toBe(true);
    expect(settlement.notification).toBeNull();
  });

  it("notifier: null disables the layer entirely (referral stays optional)", async () => {
    const gate = newGate(null);

    const settlement = await gate.settleReferralAward(awardedDays(), { plan: "free" });
    expect(settlement.settled).toBe(true);
    expect(settlement.notification).toBeNull();
    expect(gate.listReferralNotifications()).toEqual([]);
  });
});
