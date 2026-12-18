"use strict";

/**
 * W143 — Referral milestone RE-GRANT queue (Launch Bible v1.0 §6 / §9.1).
 *
 * The defect this suite pins down:
 *   W125 gave every milestone rung a durable receipt with three honest states
 *   (pending / delivered / undelivered). That was the truth layer — it stopped
 *   the panel claiming "已發放" for a payout that never landed.
 *
 *   But a receipt that says "undelivered" and is never looked at again is still
 *   a broken promise with better bookkeeping. Nothing in the codebase ever
 *   re-tried an undelivered rung. W125's own log named the gap:
 *     "Next: route undelivered/orphan rungs into a real re-grant retry."
 *
 *   W143 is that retry path. The danger it must not introduce is DOUBLE-PAYING:
 *   `ReferralPayout._creditFallback()` deliberately hands over DAYS when the
 *   Stripe credit path is down and flags `needsReconcile`, so "undelivered" does
 *   not always mean "nothing landed". Re-running settle() there would pay twice.
 *
 * So these tests hold two lines at once:
 *   (a) an award owed to the user can never quietly evaporate, and
 *   (b) we never pay a stranger twice.
 *
 * Every assertion below is a money rule, not a formatting rule.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const retry = require("../../account/referral-milestone-retry.js");

const {
  MilestoneRegrantQueue,
  classifyReceipt,
  copy,
  MAX_ATTEMPTS,
  BASE_DELAY_MS,
  FILE_NAME,
  BUCKET_RETRYABLE,
  BUCKET_NEEDS_HUMAN,
  BUCKET_BLOCKED,
  BUCKET_EXHAUSTED,
  BUCKET_TERMINAL,
  TODO_CREDS,
  TODO_NO_SINK,
  getSharedQueue,
  resetSharedQueue,
} = retry;

const ALL_BUCKETS = [BUCKET_RETRYABLE, BUCKET_NEEDS_HUMAN, BUCKET_BLOCKED, BUCKET_EXHAUSTED, BUCKET_TERMINAL];

const NOW = 1760000000000;

let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w143-"));
  resetSharedQueue();
});

afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    // bounded, so a leaked temp tree is visible instead of silent
    console.error("[w143] temp dir teardown failed:", String((e && e.message) || e).slice(0, 200));
  }
  resetSharedQueue();
});

// ------------------------------------------------------------------ fixtures

/** Minimal stand-in for MilestoneClaimLedger: claims in, writes observed. */
function fakeLedger(claims) {
  const recorded = [];
  return {
    getState: () => ({ claims }),
    recordDelivery: (input) => {
      recorded.push(input);
      return true;
    },
    recorded,
  };
}

function undelivered(count, reason) {
  return { count, status: "undelivered", reason };
}

function makeQueue(opts = {}) {
  return new MilestoneRegrantQueue({ dir, clock: () => NOW, ...opts });
}

/** The standard rung this suite argues about: one award owed, provably empty reason. */
function owedLedger() {
  return fakeLedger([undelivered(1, "lifetime_no_grant_sink")]);
}

/**
 * The single flapping-Stripe sink: counts attempts, always throws "down".
 * The backoff/exhaustion tests assert on that count, so it gets one owner.
 */
function flappingStripe() {
  const flap = {
    calls: 0,
    sink: async () => {
      flap.calls += 1;
      throw new Error("down");
    },
  };
  return flap;
}

// ------------------------------------------------------------- the money rule

// [u284 seam-1] entitlement-gate.js split -> entitlement-gate-referral.js.
// Read the WHOLE split family so a token moved to ANY part still trips this guard.
const __gateFamilySrc = (hostPath) => {
  const _p = require("path");
  const _fs = require("fs");
  const dir = _p.dirname(hostPath);
  return _fs
    .readdirSync(dir)
    .filter((f) => /^entitlement-gate.*\.js$/.test(f))
    .sort()
    .map((f) => _fs.readFileSync(_p.join(dir, f), "utf8"))
    .join("\n");
};

describe("classifyReceipt — only PROOF that nothing was paid may be replayed", () => {
  it("treats a delivered receipt as terminal", () => {
    const v = classifyReceipt({ count: 1, status: "delivered" });
    expect(v.bucket).toBe(BUCKET_TERMINAL);
    expect(v.retryable).toBe(false);
    expect(v.text).toBeTruthy();
  });

  it("never races a settle that has not reported yet", () => {
    const v = classifyReceipt({ count: 1, status: "pending" });
    expect(v.bucket).toBe(BUCKET_NEEDS_HUMAN);
    expect(v.retryable).toBe(false);
    expect(v.text).toBeTruthy();
  });

  it("sends a missing receipt to a human", () => {
    for (const bad of [null, undefined, "nope", 42]) {
      expect(classifyReceipt(bad).bucket).toBe(BUCKET_NEEDS_HUMAN);
      expect(classifyReceipt(bad).retryable).toBe(false);
    }
  });

  it("never replays a pre-ledger orphan", () => {
    expect(classifyReceipt({ count: 1, status: "undelivered", orphan: true }).bucket).toBe(BUCKET_NEEDS_HUMAN);
    expect(classifyReceipt({ count: 1, status: "undelivered", reason: "claimed_without_receipt" }).bucket).toBe(
      BUCKET_NEEDS_HUMAN,
    );
  });

  it("never replays anything that may ALREADY have landed (fallback / reconcile / partial)", () => {
    for (const reason of ["credit_fallback:stripe_down", "needs_reconcile", "partially_granted"]) {
      const v = classifyReceipt({ count: 1, status: "undelivered", reason });
      expect(v.bucket).toBe(BUCKET_NEEDS_HUMAN);
      expect(v.retryable).toBe(false);
      expect(v.text).toBeTruthy();
    }
  });

  it("auto-retries ONLY a provably-empty reason", () => {
    const v = classifyReceipt({
      count: 1,
      status: "undelivered",
      reason: "lifetime_no_grant_sink",
    });
    expect(v.bucket).toBe(BUCKET_RETRYABLE);
    expect(v.retryable).toBe(true);
    expect(v.text).toBeTruthy();
  });

  it("defaults an unknown reason to a human, not to money", () => {
    const v = classifyReceipt({ count: 1, status: "undelivered", reason: "something_new" });
    expect(v.bucket).toBe(BUCKET_NEEDS_HUMAN);
    expect(v.retryable).toBe(false);
  });

  it("caps attempts and escalates instead of hammering", () => {
    const v = classifyReceipt({
      count: 1,
      status: "undelivered",
      reason: "lifetime_no_grant_sink",
      retryAttempts: MAX_ATTEMPTS,
    });
    expect(v.bucket).toBe(BUCKET_EXHAUSTED);
    expect(v.retryable).toBe(false);
  });

  it("honours a custom maxAttempts", () => {
    const v = classifyReceipt(
      { count: 1, status: "undelivered", reason: "lifetime_no_grant_sink", retryAttempts: 2 },
      { maxAttempts: 2 },
    );
    expect(v.bucket).toBe(BUCKET_EXHAUSTED);
  });
});

// ------------------------------------------------------------------ the plan

describe("plan — says BLOCKED out loud instead of pretending it retried", () => {
  it("blocks a safe rung when no regrant sink is wired", () => {
    const q = makeQueue({ ledger: owedLedger() });
    const p = q.plan();
    expect(p.counts.blocked).toBe(1);
    expect(p.counts.retryable).toBe(0);
    expect(p.due.length).toBe(0);
    expect(p.todos).toContain(TODO_NO_SINK);
    expect(p.buckets[BUCKET_BLOCKED][0].text).toBe(copy().blocked);
    expect(p.buckets[BUCKET_BLOCKED][0].text.trim()).not.toBe("");
  });

  it("is due as soon as a sink is wired", () => {
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: async () => ({}),
    });
    const p = q.plan();
    expect(p.counts.retryable).toBe(1);
    expect(p.due.length).toBe(1);
    expect(p.todos).not.toContain(TODO_NO_SINK);
  });

  it("carries a spoken TODO for escalated rungs", () => {
    const q = makeQueue({ ledger: fakeLedger([undelivered(1, "credit_fallback:x")]) });
    const p = q.plan();
    expect(p.counts.needsHuman).toBe(1);
    expect(p.todos).toContain(TODO_CREDS);
  });

  it("ignores claims without a usable count but still counts them", () => {
    const q = makeQueue({
      ledger: fakeLedger([
        { status: "undelivered", reason: "lifetime_no_grant_sink" },
        undelivered(2, "lifetime_no_grant_sink"),
      ]),
    });
    const p = q.plan();
    expect(p.counts.total).toBe(2);
    expect(p.counts.blocked).toBe(1);
  });

  it("has no side effects — planning twice changes nothing", () => {
    const ledger = owedLedger();
    const q = makeQueue({ ledger, regrant: async () => ({ settled: true, kind: "credit" }) });
    q.plan();
    q.plan();
    expect(ledger.recorded.length).toBe(0);
    expect(q.getState().entries).toEqual({});
  });
});

// ------------------------------------------------------------------ attempt()

describe("attempt — never double-pays, never burns an attempt for nothing", () => {
  it("does NOT burn an attempt when there is no sink", async () => {
    const q = makeQueue({ ledger: owedLedger() });
    const r = await q.attempt(1, { now: NOW });
    expect(r.action).toBe("blocked");
    expect(r.todo).toBe(TODO_NO_SINK);
    expect(q.getState().entries).toEqual({});
  });

  it("never calls the sink for a partially-landed award", async () => {
    let calls = 0;
    const q = makeQueue({
      ledger: fakeLedger([undelivered(1, "credit_fallback:stripe_down")]),
      regrant: async () => {
        calls++;
        return { settled: true, kind: "credit" };
      },
    });
    const r = await q.attempt(1, { now: NOW });
    expect(r.action).toBe("escalate");
    expect(calls).toBe(0);
  });

  it("pays exactly once and reports delivered", async () => {
    let calls = 0;
    const ledger = owedLedger();
    const q = makeQueue({
      ledger,
      regrant: async (a) => {
        calls++;
        expect(a.count).toBe(1);
        return { settled: true, kind: "credit" };
      },
    });
    const r = await q.attempt(1, { now: NOW });
    expect(calls).toBe(1);
    expect(r.action).toBe("delivered");
    expect(r.ok).toBe(true);
    expect(ledger.recorded.length).toBe(1);
    expect(ledger.recorded[0].count).toBe(1);
  });

  it("records a thrown sink as undelivered and keeps the rung alive", async () => {
    const ledger = owedLedger();
    const q = makeQueue({
      ledger,
      regrant: async () => {
        throw new Error("stripe 500");
      },
    });
    const r = await q.attempt(1, { now: NOW });
    expect(r.action).toBe("failed");
    expect(r.reason).toContain("regrant_threw");
    expect(q.getState().entries["1"].attempts).toBe(1);
    expect(ledger.recorded.length).toBe(1);
  });

  it("backs off exponentially instead of hammering a flapping Stripe", async () => {
    const flap = flappingStripe();
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: flap.sink,
    });
    await q.attempt(1, { now: NOW });
    const second = await q.attempt(1, { now: NOW });
    expect(second.action).toBe("deferred");
    expect(second.nextAttemptAt).toBe(NOW + BASE_DELAY_MS);
    expect(flap.calls).toBe(1);
  });

  it("force bypasses the backoff gate", async () => {
    const flap = flappingStripe();
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: flap.sink,
    });
    await q.attempt(1, { now: NOW });
    await q.attempt(1, { now: NOW, force: true });
    expect(flap.calls).toBe(2);
  });

  it("stops at the attempt cap and escalates", async () => {
    const flap = flappingStripe();
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: flap.sink,
      maxAttempts: 1,
    });
    await q.attempt(1, { now: NOW });
    const second = await q.attempt(1, { now: NOW, force: true });
    expect(second.action).toBe("exhausted");
    expect(flap.calls).toBe(1);
  });

  it("is terminal for an already-delivered rung", async () => {
    let calls = 0;
    const q = makeQueue({
      ledger: fakeLedger([{ count: 1, status: "delivered" }]),
      regrant: async () => {
        calls++;
        return {};
      },
    });
    const r = await q.attempt(1, { now: NOW });
    expect(r.action).toBe("skip");
    expect(r.reason).toBe("already_delivered");
    expect(calls).toBe(0);
  });

  it("treats already_settled as a skip, not a win", async () => {
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: async () => ({ settled: false, reason: "already_settled" }),
    });
    const r = await q.attempt(1, { now: NOW });
    expect(r.action).toBe("skip");
    expect(r.reason).toBe("already_settled");
  });

  it("rejects a nonsense count without throwing", async () => {
    const q = makeQueue({ ledger: fakeLedger([]) });
    const r = await q.attempt("abc", { now: NOW });
    expect(r.action).toBe("skip");
    expect(r.reason).toBe("invalid_count");
    expect(r.text.trim()).not.toBe("");
  });
});

// ------------------------------------------------------------------- drain()

describe("drain — bounded, and it reports honestly what it did", () => {
  it("retries every due rung and counts truthfully", async () => {
    const ledger = fakeLedger([undelivered(1, "lifetime_no_grant_sink"), undelivered(2, "lifetime_no_grant_sink")]);
    const q = makeQueue({ ledger, regrant: async () => ({ settled: true, kind: "credit" }) });
    const out = await q.drain({ now: NOW });
    expect(out.tried).toBe(2);
    expect(out.delivered).toBe(2);
    expect(out.failed).toBe(0);
    expect(out.results.length).toBe(2);
    expect(out.remaining).toBe(0);
  });

  it("respects the limit and reports what is left", async () => {
    const ledger = fakeLedger([1, 2, 3, 4, 5].map((n) => undelivered(n, "lifetime_no_grant_sink")));
    const q = makeQueue({ ledger, regrant: async () => ({ settled: true, kind: "credit" }) });
    const out = await q.drain({ now: NOW, limit: 2 });
    expect(out.tried).toBe(2);
    expect(out.remaining).toBe(3);
  });

  it("does nothing when everything is blocked", async () => {
    const q = makeQueue({ ledger: owedLedger() });
    const out = await q.drain({ now: NOW });
    expect(out.tried).toBe(0);
    expect(out.todos).toContain(TODO_NO_SINK);
  });
});

// ------------------------------------------------------------- never silent

describe("never silent (Bible §9.1)", () => {
  it("has no empty string anywhere in the copy table", () => {
    for (const [key, value] of Object.entries(copy())) {
      expect(typeof value, `${key} must be a string`).toBe("string");
      expect(value.trim().length, `${key} must speak`).toBeGreaterThan(0);
    }
  });

  it("describe() always speaks and always lands in a real bucket", () => {
    const q = makeQueue({});
    const inputs = [
      null,
      undefined,
      {},
      { count: 1, status: "delivered" },
      { count: 1, status: "pending" },
      { count: 1, status: "undelivered", reason: "lifetime_no_grant_sink" },
      { count: 1, status: "undelivered", reason: "weird_reason" },
      { count: 1, status: "undelivered", orphan: true },
    ];
    for (const input of inputs) {
      const d = q.describe(input);
      expect(typeof d.text).toBe("string");
      expect(d.text.trim().length).toBeGreaterThan(0);
      expect(ALL_BUCKETS).toContain(d.bucket);
    }
  });
});

// ---------------------------------------------------------------- fail soft

describe("fail soft — a broken disk or ledger never drops an award", () => {
  it("survives a corrupt state file and keeps the rung", () => {
    const seed = makeQueue({});
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(seed.file, "{{{ not json at all", "utf8");

    const fresh = makeQueue({ ledger: owedLedger() });
    expect(() => fresh.plan()).not.toThrow();
    expect(fresh.plan().counts.total).toBe(1);
    expect(fresh.plan().counts.blocked).toBe(1);
  });

  it("survives a ledger that throws", () => {
    const q = makeQueue({
      ledger: {
        getState: () => {
          throw new Error("boom");
        },
      },
    });
    expect(() => q.plan()).not.toThrow();
    expect(q.plan().counts.total).toBe(0);
  });

  it("survives a missing ledger entirely", () => {
    const q = makeQueue({});
    expect(q.plan().counts.total).toBe(0);
    expect(q.plan().todos).toEqual([]);
  });

  it("getState reports the persisted bookkeeping", async () => {
    const q = makeQueue({
      ledger: owedLedger(),
      regrant: async () => {
        throw new Error("x");
      },
    });
    await q.attempt(1, { now: NOW });
    const s = q.getState();
    expect(s.version).toBe(1);
    expect(s.file).toContain(FILE_NAME);
    expect(s.entries["1"].attempts).toBe(1);
    expect(s.counts.total).toBe(1);
  });
});

// ----------------------------------------------------------------- singleton

describe("shared queue singleton", () => {
  it("late-binds the ledger and the sink", () => {
    const a = getSharedQueue({ dir });
    const ledger = fakeLedger([]);
    const b = getSharedQueue({ dir, ledger, regrant: async () => ({}) });
    expect(b).toBe(a);
    expect(b.ledger).toBe(ledger);
    expect(typeof b.regrant).toBe("function");
  });

  it("resetSharedQueue gives a clean instance", () => {
    const a = getSharedQueue({ dir });
    resetSharedQueue();
    const b = getSharedQueue({ dir });
    expect(b).not.toBe(a);
  });
});

// ------------------------------------------- gate seam (reachable, read-only)

describe("EntitlementGate seam — visible, but no money can move", () => {
  const { EntitlementGate } = require("../../account/entitlement-gate.js");
  const ROOT = path.resolve(__dirname, "../../..");
  const GATE = path.join(ROOT, "src/account/entitlement-gate.js");

  it("the gate requires the queue and exposes the accessor", () => {
    const src = __gateFamilySrc(GATE);
    expect(src).toContain("referral-milestone-retry.js");
    expect(src).toContain("getReferralMilestoneRegrantPlan");
    expect(typeof EntitlementGate.prototype.getReferralMilestoneRegrantPlan).toBe("function");
  });

  it("constructs the queue with NO regrant sink (no money path)", () => {
    const src = __gateFamilySrc(GATE);
    const start = src.indexOf("new MilestoneRegrantQueue({");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, src.indexOf("})", start));
    expect(block).not.toContain("regrant:");
  });

  it("reports an undelivered rung as spoken and blocked, never silent", () => {
    const ctx = {
      _getMilestoneClaims: () => ({
        getState: () => ({ claims: [undelivered(1, "lifetime_no_grant_sink")] }),
      }),
      _clock: () => NOW,
    };
    const out = EntitlementGate.prototype.getReferralMilestoneRegrantPlan.call(ctx, { dir });
    expect(out.success).toBe(true);
    expect(out.counts.blocked).toBe(1);
    expect(out.counts.retryable).toBe(0);
    expect(out.todos.length).toBeGreaterThan(0);
    expect(out.spoken.length).toBeGreaterThan(0);
    for (const line of out.spoken) expect(line.trim().length).toBeGreaterThan(0);
  });

  it("fails soft and still speaks when the ledger explodes", () => {
    const ctx = {
      _getMilestoneClaims: () => {
        throw new Error("ledger on fire");
      },
      _clock: () => NOW,
    };
    const out = EntitlementGate.prototype.getReferralMilestoneRegrantPlan.call(ctx, { dir });
    expect(out.success).toBe(false);
    expect(out.spoken.length).toBeGreaterThan(0);
    expect(out.spoken[0].trim().length).toBeGreaterThan(0);
  });
});
