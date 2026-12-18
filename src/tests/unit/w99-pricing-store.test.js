import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { PricingStore, CODE_RE, SERVICE_KEY_ENV } = require("../../account/pricing-store.js");
const { ReferralManager } = require("../../account/referral-manager.js");
const { REFERRAL_BONUS_DAYS } = require("../../account/entitlements.js");

const KEY = "service-role-test-key";

/**
 * Records every REST call and lets a test decide what a SELECT returns (or
 * throw). Mirrors the subset of SupabaseClient that PricingStore uses.
 */
function makeFakeClient(opts = {}) {
  const calls = { upsert: [], insert: [], update: [], query: [] };
  let throwOn = opts.throwOn || null;

  const maybeThrow = (method) => {
    if (throwOn && (throwOn === true || throwOn === method)) {
      throw new Error(`boom:${method}`);
    }
  };

  return {
    calls,
    setThrow(v) {
      throwOn = v;
    },
    async upsert(table, data) {
      maybeThrow("upsert");
      calls.upsert.push({ table, data });
      return [data];
    },
    async insert(table, data) {
      maybeThrow("insert");
      calls.insert.push({ table, data });
      return [data];
    },
    async update(table, data, filter) {
      maybeThrow("update");
      calls.update.push({ table, data, filter });
      return [data];
    },
    async query(table, queryOpts) {
      maybeThrow("query");
      calls.query.push({ table, opts: queryOpts });
      return typeof opts.queryResult === "function" ? opts.queryResult(table, queryOpts) : opts.queryResult || [];
    },
  };
}

/**
 * Single owner for the "fake client wired into a PricingStore" setup that
 * 7 tests used to hand-copy. Returns both halves so assertions can still
 * inspect fake.calls.
 */
function makeStore(clientOpts = {}, storeOpts = {}) {
  const fake = makeFakeClient(clientOpts);
  return { fake, store: new PricingStore({ serviceKey: KEY, client: fake, ...storeOpts }) };
}

describe("pricing-store", () => {
  let envBackup;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env[SERVICE_KEY_ENV];
    delete process.env.YOY_SUPABASE_URL;
  });

  afterEach(() => {
    process.env = envBackup;
  });

  // ------------------------------------------------------------ local-only

  describe("local-only mode (no service key)", () => {
    it("is disabled and reports the missing service key", () => {
      const store = new PricingStore();
      expect(store.isEnabled()).toBe(false);

      const status = store.getStatus();
      expect(status.mode).toBe("local-only");
      expect(status.hasServiceKey).toBe(false);
      expect(status.todo.join(" ")).toContain(SERVICE_KEY_ENV);
    });

    it("never touches the network when the key is missing", async () => {
      const fake = makeFakeClient();
      // Client injected, key deliberately absent.
      const store = new PricingStore({ client: fake });

      const results = await Promise.all([
        store.ensureMachineTrial({ machineId: "m1" }),
        store.addBonusDays("m1", 14),
        store.claimReferralCode({ code: "A7X9QK", machineId: "m1" }),
        store.pushAward({ referrerCode: "A7X9QK", referredMachineId: "m2", days: 14 }),
        store.recordStripeEvent({ id: "evt_1", type: "invoice.paid" }),
      ]);

      for (const r of results) expect(r.ok).toBe(false);
      expect(fake.calls.upsert).toHaveLength(0);
      expect(fake.calls.insert).toHaveLength(0);
      expect(fake.calls.update).toHaveLength(0);
      expect(fake.calls.query).toHaveLength(0);
    });

    it("reads return null / [] instead of throwing", async () => {
      const store = new PricingStore();
      await expect(store.readMachineTrial("m1")).resolves.toBeNull();
      await expect(store.getReferralCode({ userId: "u1" })).resolves.toBeNull();
      await expect(store.pullAwards({ referrerCode: "A7X9QK" })).resolves.toEqual([]);
      await expect(store.countAwardsThisYear("A7X9QK")).resolves.toBeNull();
      await expect(store.hasStripeEvent("evt_1")).resolves.toBe(false);
    });

    it("enables cloud mode once the env var is present", () => {
      process.env[SERVICE_KEY_ENV] = KEY;
      const store = new PricingStore({ client: makeFakeClient() });
      expect(store.isEnabled()).toBe(true);
      expect(store.getStatus().mode).toBe("cloud");
      expect(store.getStatus().todo).toEqual([]);
    });
  });

  // -------------------------------------------------------- machine_trials

  describe("machine_trials", () => {
    let fake;
    let store;

    beforeEach(() => {
      fake = makeFakeClient();
      store = new PricingStore({ serviceKey: KEY, client: fake, clock: () => 1_700_000_000_000 });
    });

    it("upserts on machine_id and never rewrites the trial clock", async () => {
      const res = await store.ensureMachineTrial({ machineId: "abc123", appVersion: "1.0.0" });
      expect(res.ok).toBe(true);

      const { table, data } = fake.calls.upsert[0];
      expect(table).toBe("machine_trials");
      expect(data.machine_id).toBe("abc123");
      expect(data.app_version).toBe("1.0.0");
      // Reinstall must NOT restart the 14-day clock.
      expect(data).not.toHaveProperty("trial_started_at");
      expect(data).not.toHaveProperty("first_seen_at");
    });

    it("skips when there is no machine id", async () => {
      const res = await store.ensureMachineTrial({});
      expect(res).toMatchObject({ ok: false, skipped: true, reason: "no_machine_id" });
      expect(fake.calls.upsert).toHaveLength(0);
    });

    it("falls back to the store's default machine id", async () => {
      const bound = new PricingStore({ serviceKey: KEY, client: fake, machineId: "default-m" });
      await bound.ensureMachineTrial({});
      expect(fake.calls.upsert[0].data.machine_id).toBe("default-m");
    });

    it("increments bonus days on the existing row", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [{ machine_id: "m1", bonus_days: 14 }] });

      const res = await s.addBonusDays("m1", 14);
      expect(res.ok).toBe(true);
      expect(fake2.calls.update[0].data.bonus_days).toBe(28);
      expect(fake2.calls.update[0].filter).toContain("machine_id=eq.m1");
    });

    it("creates the row when bonus days arrive first", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [] });

      await s.addBonusDays("m1", 14);
      expect(fake2.calls.upsert[0].data).toMatchObject({ machine_id: "m1", bonus_days: 14 });
    });

    it("ignores nonsense day counts", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [] });

      for (const bad of [0, -5, NaN, Infinity, undefined]) {
        const res = await s.addBonusDays("m1", bad);
        expect(res.ok).toBe(false);
      }
      expect(fake2.calls.upsert).toHaveLength(0);
      expect(fake2.calls.update).toHaveLength(0);
    });

    it("reads a single machine row", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [{ machine_id: "m1", bonus_days: 7 }] });
      const row = await s.readMachineTrial("m1");
      expect(row.bonus_days).toBe(7);
      expect(fake2.calls.query[0].opts.filter).toContain("machine_id=eq.m1");
    });
  });

  // ------------------------------------------------------- referral_codes

  describe("referral_codes", () => {
    let fake;
    let store;

    beforeEach(() => {
      fake = makeFakeClient();
      store = new PricingStore({ serviceKey: KEY, client: fake });
    });

    it("matches the DB CHECK constraint", () => {
      // I, L, O are excluded because they read as 1, 1, 0.
      expect(CODE_RE.test("A7X9QK")).toBe(true);
      expect(CODE_RE.test("Z9Z9Z9")).toBe(true); // digits 2-9 are allowed
      expect(CODE_RE.test("A7X9Q1")).toBe(false); // 1 excluded, reads as I
      expect(CODE_RE.test("A7X9QI")).toBe(false);
      expect(CODE_RE.test("A7X9QL")).toBe(false);
      expect(CODE_RE.test("A7X9QO")).toBe(false);
      expect(CODE_RE.test("A7X9Q0")).toBe(false);
      expect(CODE_RE.test("A7X9Q")).toBe(false);
      expect(CODE_RE.test("A7X9QKK")).toBe(false);
    });

    it("normalises then upserts a valid code", async () => {
      await store.claimReferralCode({ code: "a7x9qk", machineId: "m1", userId: "u1" });
      expect(fake.calls.upsert[0]).toMatchObject({
        table: "referral_codes",
        data: { code: "A7X9QK", machine_id: "m1", user_id: "u1" },
      });
    });

    it("rejects a malformed code before any network call", async () => {
      for (const bad of ["ABC", "A7X9QO", "", null, "notacode"]) {
        const res = await store.claimReferralCode({ code: bad, machineId: "m1" });
        expect(res).toMatchObject({ ok: false, skipped: true, reason: "bad_code_shape" });
      }
      expect(fake.calls.upsert).toHaveLength(0);
    });

    it("looks a code up by user or machine and filters out revoked rows", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [{ code: "A7X9QK" }] });

      await s.getReferralCode({ userId: "u1" });
      expect(fake2.calls.query[0].opts.filter).toContain("user_id=eq.u1");
      expect(fake2.calls.query[0].opts.filter).toContain("revoked_at=is.null");

      await s.getReferralCode({ machineId: "m9" });
      expect(fake2.calls.query[1].opts.filter).toContain("machine_id=eq.m9");
    });

    it("returns null when neither identity is supplied", async () => {
      await expect(store.getReferralCode({})).resolves.toBeNull();
      expect(fake.calls.query).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------ referrals

  describe("referrals ledger", () => {
    let fake;
    let store;

    beforeEach(() => {
      fake = makeFakeClient();
      store = new PricingStore({ serviceKey: KEY, client: fake, clock: () => 1_700_000_000_000 });
    });

    it("writes an awarded row with both sides paid", async () => {
      const res = await store.pushAward({
        referrerCode: "a7x9qk",
        referredMachineId: "friend-machine",
        days: 14,
        awardedAt: 1_700_000_000_000,
        ipHash: "hash123",
      });

      expect(res.ok).toBe(true);
      const { table, data } = fake.calls.upsert[0];
      expect(table).toBe("referrals");
      expect(data).toMatchObject({
        referrer_code: "A7X9QK",
        referred_machine_id: "friend-machine",
        status: "awarded",
        referrer_days: 14,
        referee_days: 14,
      });
      expect(data.ip_hash).toBe("hash123"); // hashed by the caller, never raw
      expect(typeof data.awarded_at).toBe("string");
    });

    it("skips rather than writing a half row the unique index would poison", async () => {
      const res = await store.pushAward({ friendCode: "A7X9QK", days: 14 });
      expect(res).toMatchObject({ ok: false, skipped: true, reason: "no_referred_machine_id" });
      expect(fake.calls.upsert).toHaveLength(0);
    });

    it("rejects an unknown referrer code", async () => {
      const res = await store.pushAward({ referrerCode: "BAD", referredMachineId: "m2" });
      expect(res).toMatchObject({ ok: false, skipped: true, reason: "bad_referrer_code" });
      expect(fake.calls.upsert).toHaveLength(0);
    });

    it("accepts the exact payload referral-manager emits without throwing", async () => {
      // referral-manager calls: sync.pushAward({ friendCode, awardedAt, days })
      let threw = null;
      let res;
      try {
        res = await store.pushAward({ friendCode: "A7X9QK", awardedAt: Date.now(), days: 28 });
      } catch (e) {
        threw = e;
      }
      expect(threw).toBeNull();
      expect(res.ok).toBe(false); // skipped, documented in the reason
      expect(res.reason).toBe("no_referred_machine_id");
    });

    it("pulls the server ledger and returns [] when offline", async () => {
      const { fake: fake2, store: s } = makeStore({ queryResult: [{ id: "r1" }, { id: "r2" }] });

      const rows = await s.pullAwards({ referrerCode: "A7X9QK" });
      expect(rows).toHaveLength(2);
      expect(fake2.calls.query[0].opts.filter).toContain("referrer_code=eq.A7X9QK");

      const offline = new PricingStore({ serviceKey: KEY, client: makeFakeClient({ throwOn: "query" }) });
      await expect(offline.pullAwards({ referrerCode: "A7X9QK" })).resolves.toEqual([]);
    });

    it("counts only this year's awarded rows for the cap-6 limit", async () => {
      const now = Date.UTC(2026, 9, 20);
      const { fake: fake2, store: s } = makeStore(
        { queryResult: [{ id: "a" }, { id: "b" }, { id: "c" }] },
        { clock: () => now },
      );

      const count = await s.countAwardsThisYear("A7X9QK");
      expect(count).toBe(3);

      const filter = fake2.calls.query[0].opts.filter;
      expect(filter).toContain("status=eq.awarded");
      expect(filter).toContain("awarded_at=gte.2026-01-01T00:00:00.000Z");
    });

    it("returns null — never 0 — when the cloud cannot answer", async () => {
      // 0 would let a 7th award through; null forces the local fallback.
      const offline = new PricingStore({ serviceKey: KEY, client: makeFakeClient({ throwOn: "query" }) });
      await expect(offline.countAwardsThisYear("A7X9QK")).resolves.toBeNull();
      await expect(offline.countAwardsThisYear("BAD")).resolves.toBeNull();
    });
  });

  // --------------------------------------------------------- stripe_events

  describe("stripe_events idempotency", () => {
    it("records an event once", async () => {
      const fake = makeFakeClient({ queryResult: [] });
      const s = new PricingStore({ serviceKey: KEY, client: fake });

      const res = await s.recordStripeEvent({ id: "evt_1", type: "invoice.paid" });
      expect(res.ok).toBe(true);
      expect(fake.calls.insert[0].data).toMatchObject({
        id: "evt_1",
        type: "invoice.paid",
        outcome: "ok",
      });
    });

    it("refuses to pay twice when Stripe re-delivers the event", async () => {
      const fake = makeFakeClient({ queryResult: [{ id: "evt_1" }] });
      const s = new PricingStore({ serviceKey: KEY, client: fake });

      const res = await s.recordStripeEvent({ id: "evt_1", type: "invoice.paid" });
      expect(res).toMatchObject({ ok: true, duplicate: true });
      expect(fake.calls.insert).toHaveLength(0);
    });

    it("treats a PK conflict from a concurrent duplicate as success", async () => {
      const fake = makeFakeClient({ queryResult: [] });
      fake.insert = async () => {
        throw new Error("duplicate key value violates unique constraint");
      };
      const s = new PricingStore({ serviceKey: KEY, client: fake });

      const res = await s.recordStripeEvent({ id: "evt_1", type: "invoice.paid" });
      expect(res).toMatchObject({ ok: true, duplicate: true });
    });

    it("skips when there is no event id", async () => {
      const fake = makeFakeClient();
      const s = new PricingStore({ serviceKey: KEY, client: fake });
      await expect(s.recordStripeEvent({})).resolves.toMatchObject({ ok: false, skipped: true });
      expect(fake.calls.insert).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------- fail-open

  describe("fail-open contract (Bible §7, §9.6)", () => {
    it("never throws when the network dies mid-write", async () => {
      const fake = makeFakeClient({ throwOn: true });
      const s = new PricingStore({ serviceKey: KEY, client: fake });

      await expect(s.ensureMachineTrial({ machineId: "m1" })).resolves.toMatchObject({ ok: false });
      await expect(s.addBonusDays("m1", 14)).resolves.toMatchObject({ ok: false });
      await expect(s.pushAward({ referrerCode: "A7X9QK", referredMachineId: "m2" })).resolves.toMatchObject({
        ok: false,
      });
      await expect(s.recordStripeEvent({ id: "evt_1" })).resolves.toMatchObject({ ok: false });
      await expect(s.claimReferralCode({ code: "A7X9QK" })).resolves.toMatchObject({ ok: false });
    });

    it("keeps referrals paying days locally when the cloud mirror is broken", async () => {
      // The whole point: a dead Supabase must cost nothing but cross-device sync.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-pricing-store-"));
      try {
        const store = new PricingStore({ serviceKey: KEY, client: makeFakeClient({ throwOn: true }) });
        const mgr = new ReferralManager({ dir, sync: store.toSyncAdapter() });

        // Deterministic code generation.
        mgr._randomFn = () => Buffer.alloc(6, 7);
        const myCode = mgr.getCode();
        expect(myCode).toMatch(CODE_RE);

        // A real friend completing their FIRST deep task.
        const result = mgr.recordFriendCompletion({
          friendCode: "Z9Z9Z9",
          friendMachineId: "friend-1",
          ip: "1.2.3.4",
          now: Date.now(),
        });

        // The cloud mirror is dead, yet the local award still pays full days.
        expect(result.awarded).toBe(true);
        expect(result.days).toBe(REFERRAL_BONUS_DAYS);
        expect(mgr.getStats().totalAwards).toBe(1);

        // Give the detached, failing sync push a tick to settle.
        await new Promise((r) => setTimeout(r, 10));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  // -------------------------------------------------------------- adapters

  describe("toSyncAdapter", () => {
    it("exposes exactly the two hooks ReferralManager documents", async () => {
      const store = new PricingStore({ serviceKey: KEY, client: makeFakeClient() });
      const adapter = store.toSyncAdapter();
      expect(typeof adapter.pushAward).toBe("function");
      expect(typeof adapter.pullAwards).toBe("function");

      // Bound — safe to destructure without losing `this`.
      const { pushAward } = adapter;
      await expect(pushAward({ referrerCode: "BAD" })).resolves.toMatchObject({
        ok: false,
        skipped: true,
      });
    });
  });
});
