import { mkTmpDir } from "../helpers/tmp-dir.js";
("use strict");

/**
 * W132 — the manual-review hold finally reaches the cloud.
 *
 * THE DEFECT THIS SUITE PINS DOWN:
 *   `recordFriendCompletion()` parks a held attribution in the LOCAL
 *   `state.blocked` array (reason "same_ip_review" / "yearly_cap").
 *   W131 gave that array a list API, a resolver, IPC, preload and a UI — so a
 *   human could work the queue... but only ON THE MACHINE THAT CREATED IT.
 *
 *   Nothing ever wrote a `referrals` row with status='blocked'. Migration 008
 *   defines `status` (CHECK includes 'blocked') and `block_reason`, and both
 *   columns were dead. Consequences:
 *     - ops can never see a held award remotely → the "manual review" the
 *       notifier promises ("你嘅獎賞唔會消失") has no queue behind it;
 *     - reinstall the app and the pending hold evaporates → the promised
 *       14 days is silently lost. That is the silence Bible §9.1 forbids and
 *       the independence rule §9.6 protects.
 *
 * These tests hold the fix from both ends:
 *   A. PricingStore mirrors holds + verdicts (privacy-safe: raw IP never leaves)
 *   B. ReferralManager actually calls the mirror at both hold sites + both verdicts
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { PricingStore } = require(path.join(ROOT, "src/account/pricing-store.js"));
const { ReferralManager, MAX_SAME_IP_PER_DAY } = require(path.join(ROOT, "src/account/referral-manager.js"));
const { REFERRAL_YEARLY_CAP, REFERRAL_BONUS_DAYS } = require(path.join(ROOT, "src/account/entitlements.js"));

const FIXED = Date.UTC(2026, 9, 21, 0, 0, 0);
const REF = "A7X9BC"; // valid under CODE_RE (no I, L, O, 0, 1)
const MACHINE = "machine-friend-0001";

const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Deterministic, CODE_RE-valid code generator. */
function code(n) {
  let s = "";
  let v = n;
  for (let i = 0; i < 6; i += 1) {
    s = ALPHA[v % ALPHA.length] + s;
    v = Math.floor(v / ALPHA.length);
  }
  return s;
}

const tmpDir = () => mkTmpDir("yoy-w132-");

function fakeClient() {
  const calls = [];
  return {
    calls,
    upsert(table, row) {
      calls.push({ table, row });
      return { ok: true };
    },
  };
}

function makeStore(opts = {}) {
  const client = fakeClient();
  const store = new PricingStore({
    url: "https://example.supabase.co",
    serviceKey: "svc-role-key",
    client,
    clock: () => FIXED,
    ...opts,
  });
  return { store, client };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ============================================================ A. PricingStore

describe("W132/A — PricingStore.pushReviewHold mirrors a held award", () => {
  it("upserts a blocked row keyed by referrer + friend machine", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewHold({
      referrerCode: REF,
      referredMachineId: MACHINE,
      reason: "same_ip_review",
      at: "2026-10-21T00:00:00.000Z",
    });

    expect(res.ok).toBe(true);
    expect(client.calls).toHaveLength(1);
    const { table, row } = client.calls[0];
    expect(table).toBe("referrals");
    expect(row.referrer_code).toBe(REF);
    expect(row.referred_machine_id).toBe(MACHINE);
    expect(row.status).toBe("blocked");
    expect(row.block_reason).toBe("same_ip_review");
    expect(row.attributed_at).toBe("2026-10-21T00:00:00.000Z");
    expect(typeof row.updated_at).toBe("string");
  });

  it("NEVER ships the raw IP to the cloud (privacy contract)", async () => {
    const { store, client } = makeStore();
    await store.pushReviewHold({
      referrerCode: REF,
      referredMachineId: MACHINE,
      reason: "same_ip_review",
      ip: "203.0.113.9",
    });
    const row = client.calls[0].row;
    expect(row.ip_hash).toBeUndefined();
    expect(Object.keys(row).some((k) => /ip/i.test(k))).toBe(false);
    expect(JSON.stringify(row)).not.toContain("203.0.113.9");
  });

  it("honours the status CHECK vocabulary (blocked is allowed)", async () => {
    const { store, client } = makeStore();
    await store.pushReviewHold({ referrerCode: REF, referredMachineId: MACHINE, reason: "yearly_cap" });
    expect(["pending", "awarded", "blocked", "expired"]).toContain(client.calls[0].row.status);
  });

  it("collapses an unknown reason instead of leaking it", async () => {
    const { store, client } = makeStore();
    await store.pushReviewHold({
      referrerCode: REF,
      referredMachineId: MACHINE,
      reason: "some<br>injected reason",
    });
    expect(client.calls[0].row.block_reason).toBe("manual_review");
  });

  it("skips honestly when the referrer code is invalid", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewHold({ referrerCode: "bad-code", referredMachineId: MACHINE });
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("bad_referrer_code");
    expect(client.calls).toHaveLength(0);
  });

  it("skips honestly when there is no friend machine id (column is NOT NULL)", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewHold({ referrerCode: REF });
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("no_referred_machine_id");
    expect(client.calls).toHaveLength(0);
  });

  it("is local-only and never throws when Supabase is unconfigured", async () => {
    const { store, client } = makeStore({ serviceKey: "" });
    const res = await store.pushReviewHold({ referrerCode: REF, referredMachineId: MACHINE });
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("local_only");
    expect(client.calls).toHaveLength(0);
  });
});

describe("W132/A — PricingStore.pushReviewResolution records the human verdict", () => {
  it("approve → status awarded with the days actually paid", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewResolution({
      referrerCode: REF,
      referredMachineId: MACHINE,
      decision: "approve",
      days: 14,
      at: FIXED,
    });
    expect(res.ok).toBe(true);
    const row = client.calls[0].row;
    expect(row.status).toBe("awarded");
    expect(row.block_reason).toBeNull();
    expect(row.referrer_days).toBe(14);
    expect(row.referee_days).toBe(14);
    expect(row.awarded_at).toBe(new Date(FIXED).toISOString());
  });

  it("approve clamps days to the integer column (no NaN cast 400)", async () => {
    const { store, client } = makeStore();
    await store.pushReviewResolution({
      referrerCode: REF,
      referredMachineId: MACHINE,
      decision: "approve",
      days: Number.NaN,
    });
    const row = client.calls[0].row;
    expect(Number.isInteger(row.referrer_days)).toBe(true);
    expect(row.referrer_days).toBe(0);
  });

  it("deny → stays blocked, reason denied_by_review, and pays nothing", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewResolution({
      referrerCode: REF,
      referredMachineId: MACHINE,
      decision: "deny",
      days: 14,
    });
    expect(res.ok).toBe(true);
    const row = client.calls[0].row;
    expect(row.status).toBe("blocked");
    expect(row.block_reason).toBe("denied_by_review");
    expect(row.referrer_days).toBeUndefined();
    expect(row.awarded_at).toBeUndefined();
  });

  it("refuses an unrecognised decision", async () => {
    const { store, client } = makeStore();
    const res = await store.pushReviewResolution({
      referrerCode: REF,
      referredMachineId: MACHINE,
      decision: "maybe",
    });
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("bad_decision");
    expect(client.calls).toHaveLength(0);
  });

  it("fails open: a cloud error never propagates", async () => {
    const client = {
      upsert() {
        throw new Error("network down");
      },
    };
    const store = new PricingStore({
      url: "https://example.supabase.co",
      serviceKey: "k",
      client,
      clock: () => FIXED,
    });
    await expect(store.pushReviewHold({ referrerCode: REF, referredMachineId: MACHINE })).resolves.toMatchObject({
      ok: false,
    });
  });
});

describe("W132/A — toSyncAdapter exposes the review channels", () => {
  it("proves the wiring cannot silently no-op", () => {
    const { store } = makeStore();
    const adapter = store.toSyncAdapter();
    expect(typeof adapter.pushReviewHold).toBe("function");
    expect(typeof adapter.pushReviewResolution).toBe("function");
    // the pre-existing contract is untouched
    expect(typeof adapter.pushAward).toBe("function");
    expect(typeof adapter.pullAwards).toBe("function");
  });
});

// ======================================================= B. ReferralManager

/** mgr + recording sync adapter. */
function makeManager() {
  const seen = { holds: [], resolutions: [] };
  const mgr = new ReferralManager({
    dir: tmpDir(),
    clock: () => FIXED,
    sync: {
      pushAward: () => ({ ok: true }),
      pushReviewHold: (p) => {
        seen.holds.push(p);
        return { ok: true };
      },
      pushReviewResolution: (p) => {
        seen.resolutions.push(p);
        return { ok: true };
      },
    },
  });
  return { mgr, seen };
}

describe("W132/B — a held award is mirrored, not just parked locally", () => {
  it("same-IP hold pushes referrer code + friend machine + reason", async () => {
    const { mgr, seen } = makeManager();
    const own = mgr._load().code;
    const ip = "198.51.100.7";

    // burn the allowed same-IP awards for the day
    for (let i = 1; i <= MAX_SAME_IP_PER_DAY; i += 1) {
      mgr.recordFriendCompletion({ friendCode: code(i), ip, friendMachineId: "m" + i, now: FIXED });
    }
    const held = mgr.recordFriendCompletion({
      friendCode: code(99),
      ip,
      friendMachineId: MACHINE,
      now: FIXED,
    });
    expect(held).toMatchObject({ awarded: false, reason: "manual_review" });
    await tick();

    expect(seen.holds).toHaveLength(1);
    expect(seen.holds[0].referrerCode).toBe(own);
    expect(seen.holds[0].referredMachineId).toBe(MACHINE);
    expect(seen.holds[0].reason).toBe("same_ip_review");
    // privacy: the manager must not hand the IP to the mirror either
    expect(seen.holds[0].ip).toBeUndefined();
  });

  it("yearly-cap hold is mirrored too", async () => {
    const { mgr, seen } = makeManager();
    const own = mgr._load().code;
    let n = 200;
    // distinct IPs so we hit the cap, not the IP rule
    for (let i = 0; i < REFERRAL_YEARLY_CAP; i += 1) {
      const r = mgr.recordFriendCompletion({
        friendCode: code((n += 1)),
        ip: "10.0.0." + (i + 1),
        friendMachineId: "cap-" + i,
        now: FIXED,
      });
      expect(r.awarded).toBe(true);
    }
    const held = mgr.recordFriendCompletion({
      friendCode: code(777),
      ip: "10.9.9.9",
      friendMachineId: MACHINE,
      now: FIXED,
    });
    expect(held).toMatchObject({ awarded: false, reason: "yearly_cap" });
    await tick();

    const capHold = seen.holds.find((h) => h.reason === "yearly_cap");
    expect(capHold).toBeTruthy();
    expect(capHold.referrerCode).toBe(own);
    expect(capHold.referredMachineId).toBe(MACHINE);
  });

  it("keeps holding locally even when the mirror rejects (fail-open)", async () => {
    const mgr = new ReferralManager({
      dir: tmpDir(),
      clock: () => FIXED,
      sync: {
        pushAward: () => ({ ok: true }),
        pushReviewHold: () => {
          throw new Error("supabase down");
        },
        pushReviewResolution: () => {
          throw new Error("supabase down");
        },
      },
    });
    const ip = "198.51.100.8";
    for (let i = 1; i <= MAX_SAME_IP_PER_DAY; i += 1) {
      mgr.recordFriendCompletion({ friendCode: code(i), ip, friendMachineId: "m" + i, now: FIXED });
    }
    expect(() =>
      mgr.recordFriendCompletion({ friendCode: code(99), ip, friendMachineId: MACHINE, now: FIXED }),
    ).not.toThrow();
    await tick();
    expect(mgr.listBlocked()).toHaveLength(1);
  });

  it("does not throw when the injected sync lacks the review methods", async () => {
    const mgr = new ReferralManager({
      dir: tmpDir(),
      clock: () => FIXED,
      sync: { pushAward: () => ({ ok: true }) },
    });
    const ip = "198.51.100.9";
    for (let i = 1; i <= MAX_SAME_IP_PER_DAY; i += 1) {
      mgr.recordFriendCompletion({ friendCode: code(i), ip, friendMachineId: "m" + i, now: FIXED });
    }
    expect(() =>
      mgr.recordFriendCompletion({ friendCode: code(99), ip, friendMachineId: MACHINE, now: FIXED }),
    ).not.toThrow();
    await tick();
    expect(mgr.listBlocked()).toHaveLength(1);
  });
});

describe("W132/B — the human verdict is mirrored", () => {
  /** Put one same-IP hold in place; returns its listed row. */
  function seedHold(mgr) {
    const ip = "198.51.100.10";
    for (let i = 1; i <= MAX_SAME_IP_PER_DAY; i += 1) {
      mgr.recordFriendCompletion({ friendCode: code(i), ip, friendMachineId: "m" + i, now: FIXED });
    }
    mgr.recordFriendCompletion({
      friendCode: code(99),
      ip,
      friendMachineId: MACHINE,
      now: FIXED,
    });
    return mgr.listBlocked()[0];
  }

  it("approve mirrors the days that were actually paid", async () => {
    const { mgr, seen } = makeManager();
    const row = seedHold(mgr);
    const res = mgr.resolveBlocked({
      id: row.id,
      decision: "approve",
      friendMachineId: MACHINE,
      now: FIXED,
    });
    expect(res.resolved).toBe(true);
    expect(res.decision).toBe("approved");
    await tick();

    expect(seen.resolutions).toHaveLength(1);
    expect(seen.resolutions[0].decision).toBe("approve");
    expect(seen.resolutions[0].referredMachineId).toBe(MACHINE);
    expect(seen.resolutions[0].days).toBe(res.days);
    expect(seen.resolutions[0].days).toBeGreaterThan(0);
  });

  it("deny mirrors a deny and pays nothing", async () => {
    const { mgr, seen } = makeManager();
    const row = seedHold(mgr);
    const res = mgr.resolveBlocked({ id: row.id, decision: "deny", now: FIXED });
    expect(res).toMatchObject({ resolved: true, decision: "denied", awarded: false });
    await tick();

    expect(seen.resolutions).toHaveLength(1);
    expect(seen.resolutions[0].decision).toBe("deny");
    expect(seen.resolutions[0].days).toBe(0);
  });

  it("a double-resolve never pushes a second verdict", async () => {
    const { mgr, seen } = makeManager();
    const row = seedHold(mgr);
    mgr.resolveBlocked({ id: row.id, decision: "deny", now: FIXED });
    const again = mgr.resolveBlocked({ id: row.id, decision: "deny", now: FIXED });
    expect(again.resolved).toBe(false);
    expect(again.reason).toBe("already_resolved");
    await tick();
    expect(seen.resolutions).toHaveLength(1);
  });
});

describe("W132/B — locked Bible rules are untouched", () => {
  it("a reviewed award pays EXACTLY what a normal award pays (one payout path)", async () => {
    // Control: three normal awards. The 3rd crosses a milestone tier, so the
    // payout legitimately exceeds the 14-day base.
    const control = new ReferralManager({ dir: tmpDir(), clock: () => FIXED });
    let n = 500;
    let normalDays = 0;
    for (let i = 0; i < 3; i += 1) {
      const r = control.recordFriendCompletion({
        friendCode: code((n += 1)),
        ip: "10.1.0." + (i + 1),
        friendMachineId: "ctl-" + i,
        now: FIXED,
      });
      expect(r.awarded).toBe(true);
      normalDays = r.days;
    }

    // Same shape, but the 3rd is held by the IP rule and released by a human.
    const { mgr } = makeManager();
    const ip = "198.51.100.11";
    for (let i = 1; i <= MAX_SAME_IP_PER_DAY; i += 1) {
      const r = mgr.recordFriendCompletion({
        friendCode: code(i),
        ip,
        friendMachineId: "m" + i,
        now: FIXED,
      });
      expect(r.awarded).toBe(true);
    }
    mgr.recordFriendCompletion({ friendCode: code(99), ip, friendMachineId: MACHINE, now: FIXED });

    const row = mgr.listBlocked()[0];
    const res = mgr.resolveBlocked({
      id: row.id,
      decision: "approve",
      friendMachineId: MACHINE,
      now: FIXED,
    });

    expect(res.resolved).toBe(true);
    // THE INVARIANT: human review changes WHO decides, never HOW MUCH is paid.
    expect(res.days).toBe(normalDays);
    expect(res.days).toBeGreaterThanOrEqual(REFERRAL_BONUS_DAYS);
  });

  it("the base bonus is still 14 days per side", () => {
    expect(REFERRAL_BONUS_DAYS).toBe(14);
  });
});
