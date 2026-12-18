import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { ReferralManager } = require("../../account/referral-manager.js");

const NOW = 1792480000000;
const SERVICE_KEY_ENV = "YOY_SUPABASE_SERVICE_KEY";

/** Counter stub so the gate never touches the real deep-task ledger. */
function makeCounter() {
  return {
    beginOrContinue: () => ({
      allowed: true,
      charged: false,
      action: "free",
      reason: "test",
      status: { used: 0, limit: 5 },
      unit: null,
    }),
    getStatus: () => ({ used: 0, limit: 5 }),
    addBonusDays: () => true,
  };
}

/** Fake PricingStore: records adapter usage, never touches network or disk. */
function makeFakeStore(opts = {}) {
  const pushAward = vi.fn(opts.pushAward || (() => Promise.resolve({ ok: true })));
  const pullAwards = vi.fn(() => Promise.resolve({ ok: true, awards: [] }));
  const store = {
    isEnabled: () => opts.enabled !== false,
    getStatus: opts.getStatus || (() => ({ enabled: opts.enabled !== false, todo: opts.todo || [] })),
    pushAward,
    pullAwards,
    toSyncAdapter: opts.toSyncAdapter || (() => ({ pushAward, pullAwards })),
  };
  return store;
}

function newGate(extra = {}) {
  return new EntitlementGate({
    counter: makeCounter(),
    clock: () => NOW,
    mode: "observe",
    ...extra,
  });
}

beforeEach(() => {
  delete process.env[SERVICE_KEY_ENV];
});

// ---------------------------------------------------------------- gate plumbing
describe("W100 gate plumbing", () => {
  it("getPricingStatus reports local-only when no service key is set", () => {
    const gate = newGate();
    const status = gate.getPricingStatus();
    expect(status.enabled).toBe(false);
    expect(Array.isArray(status.todo)).toBe(true);
    expect(status.todo.join(" ")).toContain(SERVICE_KEY_ENV);
  });

  it("_getPricingStore is lazy and memoised", () => {
    const gate = newGate();
    const a = gate._getPricingStore();
    const b = gate._getPricingStore();
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });

  it("honours an injected pricingStore", () => {
    const store = makeFakeStore();
    const gate = newGate({ pricingStore: store });
    expect(gate._getPricingStore()).toBe(store);
  });

  it("getPricingStatus delegates to the injected store", () => {
    const store = makeFakeStore({ enabled: true, todo: [] });
    const gate = newGate({ pricingStore: store });
    expect(gate.getPricingStatus()).toEqual({ enabled: true, todo: [] });
  });

  it("getPricingStatus never throws when the store explodes", () => {
    const store = makeFakeStore({
      getStatus: () => {
        throw new Error("boom:status");
      },
    });
    const gate = newGate({ pricingStore: store });
    const status = gate.getPricingStatus();
    expect(status.enabled).toBe(false);
    expect(status.todo.join(" ")).toContain("boom:status");
  });

  it("treats an explicit null pricingStore as unavailable", () => {
    const gate = newGate({ pricingStore: null });
    expect(gate._getPricingStore()).toBe(null);
    expect(gate.getPricingStatus().enabled).toBe(false);
  });

  it("attaches the sync adapter to the lazily built ReferralManager", () => {
    const store = makeFakeStore();
    const adapter = store.toSyncAdapter();
    store.toSyncAdapter = () => adapter;
    const gate = newGate({ pricingStore: store });
    // same_machine returns before any _save(), so the real ledger is untouched.
    const res = gate.recordReferralCompletion({
      friendCode: "ZZZZZZ",
      friendMachineId: "m-1",
      selfMachineId: "m-1",
    });
    expect(res.awarded).toBe(false);
    expect(res.reason).toBe("same_machine");
    expect(gate._referral).toBeTruthy();
    expect(gate._referral.sync).toBe(adapter);
  });

  it("adapter methods stay callable after being taken off the store", () => {
    const store = makeFakeStore();
    const gate = newGate({ pricingStore: store });
    gate.recordReferralCompletion({
      friendCode: "ZZZZZZ",
      friendMachineId: "m-1",
      selfMachineId: "m-1",
    });
    expect(typeof gate._referral.sync.pushAward).toBe("function");
    expect(typeof gate._referral.sync.pullAwards).toBe("function");
  });

  it("no push happens when the award is rejected", () => {
    const store = makeFakeStore();
    const gate = newGate({ pricingStore: store });
    gate.recordReferralCompletion({
      friendCode: "ZZZZZZ",
      friendMachineId: "m-1",
      selfMachineId: "m-1",
    });
    expect(store.pushAward).not.toHaveBeenCalled();
  });

  it("survives a store whose toSyncAdapter throws", () => {
    const store = makeFakeStore({
      toSyncAdapter: () => {
        throw new Error("boom:adapter");
      },
    });
    const gate = newGate({ pricingStore: store });
    const res = gate.recordReferralCompletion({
      friendCode: "ZZZZZZ",
      friendMachineId: "m-1",
      selfMachineId: "m-1",
    });
    expect(res.awarded).toBe(false);
    expect(res.reason).toBe("same_machine");
    expect(gate._referral).toBeTruthy();
    expect(gate._referral.sync).toBe(null);
  });

  it("treats a non-function toSyncAdapter as no adapter", () => {
    const gate = newGate({ pricingStore: { getStatus: () => ({ enabled: false }) } });
    gate.recordReferralCompletion({
      friendCode: "ZZZZZZ",
      friendMachineId: "m-1",
      selfMachineId: "m-1",
    });
    expect(gate._referral.sync).toBe(null);
  });

  it("keeps getAccess fail-open when the mirror is broken", () => {
    const gate = newGate({
      pricingStore: makeFakeStore({
        getStatus: () => {
          throw new Error("x");
        },
      }),
    });
    const access = gate.getAccess({ now: NOW });
    expect(access).toBeTruthy();
    expect(typeof access.tier).toBe("string");
  });
});

// ------------------------------------------------- push behaviour (local truth)
describe("W100 sync push via ReferralManager", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w100-"));
  });
  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_e) {
      /* best-effort cleanup */
    }
  });

  function makeManager(sync) {
    return new ReferralManager({
      storePath: path.join(dir, "referral.json"),
      clock: () => NOW,
      sync,
    });
  }

  function otherCode(rm) {
    const mine = rm.getCode();
    for (const c of ["AAAAAA", "BBBBBB", "CCCCCC", "DDDDDD", "EEEEEE"]) {
      if (c !== mine) return c;
    }
    return "ZZZZZZ";
  }

  it("pushes the award to the cloud mirror exactly once", async () => {
    const pushAward = vi.fn(() => Promise.resolve({ ok: true }));
    const rm = makeManager({ pushAward, pullAwards: () => Promise.resolve({}) });
    const res = rm.recordFriendCompletion({ friendCode: otherCode(rm) });
    expect(res.awarded).toBe(true);
    await Promise.resolve();
    expect(pushAward).toHaveBeenCalledTimes(1);
  });

  it("push payload carries friendCode, awardedAt and positive days", async () => {
    const pushAward = vi.fn(() => Promise.resolve({ ok: true }));
    const rm = makeManager({ pushAward, pullAwards: () => Promise.resolve({}) });
    const code = otherCode(rm);
    rm.recordFriendCompletion({ friendCode: code });
    await Promise.resolve();
    const payload = pushAward.mock.calls[0][0];
    expect(payload.friendCode).toBe(code);
    expect(payload.awardedAt).toBeTruthy();
    expect(typeof payload.days).toBe("number");
    expect(payload.days).toBeGreaterThan(0);
  });

  it("a rejecting push never fails the award (fire-and-forget)", async () => {
    const pushAward = vi.fn(() => Promise.reject(new Error("offline")));
    const rm = makeManager({ pushAward, pullAwards: () => Promise.resolve({}) });
    const res = rm.recordFriendCompletion({ friendCode: otherCode(rm) });
    expect(res.awarded).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(pushAward).toHaveBeenCalledTimes(1);
  });

  it("a synchronously throwing push never fails the award", async () => {
    const pushAward = vi.fn(() => {
      throw new Error("boom:sync");
    });
    const rm = makeManager({ pushAward, pullAwards: () => Promise.resolve({}) });
    const res = rm.recordFriendCompletion({ friendCode: otherCode(rm) });
    expect(res.awarded).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(pushAward).toHaveBeenCalledTimes(1);
  });

  it("a duplicate award does not push twice", async () => {
    const pushAward = vi.fn(() => Promise.resolve({ ok: true }));
    const rm = makeManager({ pushAward, pullAwards: () => Promise.resolve({}) });
    const code = otherCode(rm);
    expect(rm.recordFriendCompletion({ friendCode: code }).awarded).toBe(true);
    expect(rm.recordFriendCompletion({ friendCode: code }).reason).toBe("already_awarded");
    await Promise.resolve();
    expect(pushAward).toHaveBeenCalledTimes(1);
  });

  it("works with no sync adapter at all (local stays source of truth)", () => {
    const rm = makeManager(null);
    const res = rm.recordFriendCompletion({ friendCode: otherCode(rm) });
    expect(res.awarded).toBe(true);
    expect(rm.sync).toBe(null);
  });
});
