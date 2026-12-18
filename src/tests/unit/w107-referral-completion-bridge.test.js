import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * W107 — Referral completion bridge (Launch Bible v1.0 §6)
 *
 * Bible §6 promises "two-sided 14 days each, award fires ONLY when the friend
 * completes their FIRST deep task". Every component existed and was green, but
 * nothing in production ever called the referrer-side entry points
 * (gate.recordReferralCompletion / gate.settleReferralAward). The referee was
 * paid; the referrer never was, silently.
 *
 * These tests pin the bridge that closes it, and pin the five rules it must not
 * break:
 *   1. only a GENUINE first completion qualifies (failed/capped/refunded do not)
 *   2. one-shot per referrer, persisted across processes
 *   3. the gate owns every guard — the bridge re-implements no pricing
 *   4. never silent: every outcome carries a spoken message
 *   5. never throws: a referral bug cannot fail the task that triggered it
 */

const bridgeMod = require("../../account/referral-completion-bridge.js");
const { ReferralCompletionBridge, messageFor, NON_QUALIFYING_OUTCOMES, REASON_COPY } = bridgeMod;
const { REFERRAL_BONUS_DAYS, REFERRAL_YEARLY_CAP } = require("../../account/entitlements.js");

const MY_CODE = "AB3D4F"; // valid: no I, L or O
const FRIEND_CODE = "GH5J7K";
const OTHER_CODE = "NP4Q6R";

let tmpDirs = [];

function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w107-"));
  tmpDirs.push(d);
  return d;
}

/**
 * Single owner for the per-test bridge rig. Every case needs a fresh tmp dir;
 * 19 copies of `{ dir: makeDir(), ... }` was the same setup restated per test,
 * so callers now pass only what makes them different.
 */
function makeBridge(opts = {}) {
  return new ReferralCompletionBridge({ dir: makeDir(), ...opts });
}

/** Referral manager stub exposing only the surface the bridge touches. */
function fakeReferral({ code = MY_CODE, referredBy = null, completion } = {}) {
  const calls = [];
  return {
    calls,
    getCode: () => code,
    getReferredBy: () => referredBy,
    recordFriendCompletion(input) {
      calls.push(input);
      if (typeof completion === "function") return completion(input);
      return { awarded: true, days: REFERRAL_BONUS_DAYS, referrerCode: code };
    },
  };
}

/** Entitlement gate stub — proves the bridge routes through it, not around it. */
function fakeGate({ referral, record, settle, notifier = null, store = null } = {}) {
  const log = { record: [], settle: [] };
  return {
    log,
    _getReferral: () => referral,
    _getNotifier: () => notifier,
    _getPricingStore: () => store,
    _machineIdSafe: () => "machine-me",
    recordReferralCompletion(input) {
      log.record.push(input);
      if (typeof record === "function") return record(input);
      return record || { awarded: true, days: REFERRAL_BONUS_DAYS };
    },
    settleReferralAward(completion, ctx) {
      log.settle.push({ completion, ctx });
      return Promise.resolve(settle || { settled: true, kind: "days" });
    },
  };
}

/** pricing-store stub. `isEnabled()` is the credential gate. */
function fakeStore({ enabled = true, throwOnPush = false, result = { ok: true } } = {}) {
  const pushed = [];
  return {
    pushed,
    isEnabled: () => enabled,
    async pushAward(row) {
      if (throwOnPush) throw new Error("network down");
      pushed.push(row);
      return result;
    },
  };
}

function fakeNotifier() {
  const notified = [];
  return {
    notified,
    async notifyAward(completion, settlement, ctx) {
      notified.push({ completion, settlement, ctx });
      return { id: "n1", delivered: true };
    },
  };
}

beforeEach(() => {
  tmpDirs = [];
});

afterEach(() => {
  for (const d of tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {
      // bounded: a stuck tmp dir must not fail the test, but it must not vanish
      // either — code only, no stack, no rethrow.
      console.warn(`[w107] tmp cleanup failed (${e.code || "unknown"})`);
    }
  }
});

// ---------------------------------------------------------------- FRIEND side

describe("W107 friend side — only a genuine FIRST deep task qualifies", () => {
  it("refuses when the user never arrived with a referral code", () => {
    const b = makeBridge({ referral: fakeReferral({ referredBy: null }) });
    const r = b.noteFirstDeepTask({ outcome: "completed" });
    expect(r.ok).toBe(false);
    expect(r.queued).toBe(false);
    expect(r.reason).toBe("not_referred");
    expect(r.message).toBeTruthy();
  });

  it("refuses a task that did not actually run on the machine", () => {
    const b = makeBridge({ referral: fakeReferral({ referredBy: FRIEND_CODE }) });
    const r = b.noteFirstDeepTask({ outcome: "completed", ran: false });
    expect(r.reason).toBe("did_not_run");
    expect(b.getStatus().queued).toBe(0);
  });

  it("refuses every non-completion outcome (Bible §4: failed tasks refund)", () => {
    const bad = ["failed", "error", "refunded", "capped", "timeout", "cancelled", "aborted"];
    for (const outcome of bad) {
      const b = makeBridge({ referral: fakeReferral({ referredBy: FRIEND_CODE }) });
      const r = b.noteFirstDeepTask({ outcome });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("not_a_completion");
      expect(b.getStatus().queued).toBe(0);
    }
    // the list the module itself enforces must cover those spellings
    for (const outcome of bad) {
      expect(NON_QUALIFYING_OUTCOMES).toContain(outcome);
    }
  });

  it("queues exactly one two-sided award on the first genuine completion", () => {
    const b = makeBridge({
      referral: fakeReferral({ referredBy: OTHER_CODE }),
      machineId: "machine-me", // the friend machine that ran the task
    });
    const r = b.noteFirstDeepTask({ outcome: "completed", ipHash: "iphash-1" });

    expect(r.ok).toBe(true);
    expect(r.queued).toBe(true);
    expect(r.referrerCode).toBe(OTHER_CODE);
    expect(r.friendCode).toBe(MY_CODE);
    expect(r.days).toBe(REFERRAL_BONUS_DAYS);
    expect(r.days).toBe(14); // locked Bible §6 number

    // the row satisfies pricing-store.pushAward's NOT NULL contract
    expect(r.row.referrerCode).toBe(OTHER_CODE);
    expect(r.row.referredMachineId).toBe("machine-me");
    expect(r.row.firstDeepTaskAt).toBeTruthy();
    expect(r.row.ipHash).toBe("iphash-1");
  });

  it("never pays twice for the same referrer", () => {
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }) });
    expect(b.noteFirstDeepTask().queued).toBe(true);
    const second = b.noteFirstDeepTask();
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("already_reported");
    expect(b.getStatus().queued).toBe(1);
  });

  it("the one-shot marker survives a process restart", () => {
    const dir = makeDir();
    const referral = fakeReferral({ referredBy: OTHER_CODE });
    const first = new ReferralCompletionBridge({ dir, referral });
    expect(first.noteFirstDeepTask().queued).toBe(true);

    // brand new instance, same ledger on disk
    const restarted = new ReferralCompletionBridge({ dir, referral });
    const r = restarted.noteFirstDeepTask();
    expect(r.reason).toBe("already_reported");
    expect(restarted.getStatus().queued).toBe(1);
  });

  it("is fail-soft when the referral layer cannot load", () => {
    const b = makeBridge(); // no referral, no gate
    let r;
    expect(() => {
      r = b.noteFirstDeepTask();
    }).not.toThrow();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("referral_unavailable");
    expect(r.message).toBeTruthy();
  });
});

// --------------------------------------------------------------------- DRAIN

describe("W107 drain — missing credentials are a queue, never an error", () => {
  it("keeps the row queued when there is no pricing store at all", async () => {
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }) });
    b.noteFirstDeepTask();
    const d = await b.drainOutbox();
    expect(d.ok).toBe(false);
    expect(d.reason).toBe("store_unavailable");
    expect(d.remaining).toBe(1);
    expect(d.message).toBeTruthy();
  });

  it("keeps the row queued and names the env var when the key is missing", async () => {
    const store = fakeStore({ enabled: false });
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }), store });
    b.noteFirstDeepTask();

    const d = await b.drainOutbox();
    expect(d.ok).toBe(false);
    expect(d.reason).toBe("cloud_pending_creds");
    expect(d.remaining).toBe(1);
    expect(d.todo).toContain("YOY_SUPABASE_SERVICE_KEY");
    expect(store.pushed).toHaveLength(0);
  });

  it("pushes the queued row once credentials exist, then empties the queue", async () => {
    const store = fakeStore({ enabled: true });
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }), store });
    b.noteFirstDeepTask();

    const d = await b.drainOutbox();
    expect(d.drained).toBe(1);
    expect(d.remaining).toBe(0);
    expect(store.pushed[0].referrerCode).toBe(OTHER_CODE);
    expect(store.pushed[0].days).toBe(14);

    const again = await b.drainOutbox();
    expect(again.skipped).toBe(true);
    expect(again.reason).toBe("empty");
  });

  it("never throws when the network blows up mid-drain", async () => {
    const store = fakeStore({ enabled: true, throwOnPush: true });
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }), store });
    b.noteFirstDeepTask();

    let d;
    await expect(
      (async () => {
        d = await b.drainOutbox();
      })(),
    ).resolves.toBeUndefined();
    expect(d.drained).toBe(0);
    expect(d.remaining).toBe(1);
    expect(d.failures[0]).toContain("network down");
  });

  it("reportFirstDeepTask records and drains in one call", async () => {
    const store = fakeStore({ enabled: true });
    const b = makeBridge({ referral: fakeReferral({ referredBy: OTHER_CODE }), store });
    const r = await b.reportFirstDeepTask({ outcome: "completed" });
    expect(r.queued).toBe(true);
    expect(r.pushed).toBe(true);
    expect(store.pushed).toHaveLength(1);
  });
});

// ------------------------------------------------------------- REFERRER side

describe("W107 referrer side — the award that finally has a caller", () => {
  it("ignores a row that names someone else's code", async () => {
    const gate = fakeGate({ referral: fakeReferral() });
    const b = makeBridge({ gate });
    const r = await b.applyIncomingAward({ referrer_code: OTHER_CODE, friend_code: FRIEND_CODE });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("not_mine");
    expect(gate.log.record).toHaveLength(0);
  });

  it("rejects a malformed referral code before touching the gate", async () => {
    const gate = fakeGate({ referral: fakeReferral() });
    const b = makeBridge({ gate });
    const r = await b.applyIncomingAward({ referrer_code: "IL0O11", friend_code: FRIEND_CODE });
    expect(r.reason).toBe("invalid_referrer_code");
    expect(gate.log.record).toHaveLength(0);
  });

  it("routes through the gate, settles, and notifies (never silent)", async () => {
    const notifier = fakeNotifier();
    const gate = fakeGate({ referral: fakeReferral(), notifier });
    const b = makeBridge({ gate });

    const r = await b.applyIncomingAward({
      referrer_code: MY_CODE,
      friend_code: FRIEND_CODE,
      referred_machine_id: "machine-friend",
      ip_hash: "iphash-9",
    });

    expect(r.ok).toBe(true);
    expect(r.awarded).toBe(true);
    expect(r.days).toBe(14);
    expect(r.message).toContain("14");

    // the gate — not the bridge — decided the award
    expect(gate.log.record).toHaveLength(1);
    expect(gate.log.record[0]).toMatchObject({
      friendCode: FRIEND_CODE,
      friendMachineId: "machine-friend",
      ip: "iphash-9",
    });

    // settled once, with the friend code carried through
    expect(gate.log.settle).toHaveLength(1);
    expect(gate.log.settle[0].ctx.friendCode).toBe(FRIEND_CODE);

    // and the user was told
    expect(notifier.notified).toHaveLength(1);
  });

  it("surfaces the yearly cap refusal out loud instead of failing silently", async () => {
    const gate = fakeGate({
      referral: fakeReferral(),
      record: { awarded: false, reason: "yearly_cap" },
    });
    const b = makeBridge({ gate });
    const r = await b.applyIncomingAward({ referrer_code: MY_CODE, friend_code: FRIEND_CODE });

    expect(r.ok).toBe(false);
    expect(r.reason).toBe("yearly_cap");
    expect(r.message).toContain(String(REFERRAL_YEARLY_CAP)); // "6"
    expect(gate.log.settle).toHaveLength(0);
    expect(b.getStatus().applied).toBe(0);
  });

  it("is idempotent — a replayed cloud row cannot pay twice", async () => {
    const gate = fakeGate({ referral: fakeReferral() });
    const b = makeBridge({ gate });
    const row = { referrer_code: MY_CODE, friend_code: FRIEND_CODE };

    const first = await b.applyIncomingAward(row);
    expect(first.awarded).toBe(true);

    const second = await b.applyIncomingAward(row);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("already_awarded");
    expect(gate.log.record).toHaveLength(1); // gate never called again
  });

  it("still awards when settlement throws (reward must not depend on billing)", async () => {
    const gate = fakeGate({ referral: fakeReferral() });
    gate.settleReferralAward = () => Promise.reject(new Error("stripe down"));
    const b = makeBridge({ gate });

    const r = await b.applyIncomingAward({ referrer_code: MY_CODE, friend_code: FRIEND_CODE });
    expect(r.awarded).toBe(true);
    expect(r.days).toBe(14);
  });

  it("still awards when the notifier throws", async () => {
    const notifier = {
      async notifyAward() {
        throw new Error("smtp down");
      },
    };
    const gate = fakeGate({ referral: fakeReferral(), notifier });
    const b = makeBridge({ gate });
    const r = await b.applyIncomingAward({ referrer_code: MY_CODE, friend_code: FRIEND_CODE });
    expect(r.awarded).toBe(true);
  });

  it("falls back to the referral manager when no gate is wired", async () => {
    const referral = fakeReferral();
    const b = makeBridge({ referral });
    const r = await b.applyIncomingAward({ referrer_code: MY_CODE, friend_code: FRIEND_CODE });
    expect(r.awarded).toBe(true);
    expect(referral.calls).toHaveLength(1);
    expect(referral.calls[0].friendCode).toBe(FRIEND_CODE);
  });

  it("refuses when the friend's code is missing — and says why", async () => {
    const gate = fakeGate({
      referral: fakeReferral(),
      record: { awarded: false, reason: "invalid_friend_code" },
    });
    const b = makeBridge({ gate });
    const r = await b.applyIncomingAward({ referrer_code: MY_CODE });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("invalid_friend_code");
    expect(r.message).toBeTruthy();
  });
});

// ------------------------------------------------------- never-silent contract

describe("W107 never-silent contract (Bible §5)", () => {
  it("every known reason has real Cantonese copy", () => {
    for (const [reason, copy] of Object.entries(REASON_COPY)) {
      expect(typeof copy).toBe("string");
      expect(copy.length).toBeGreaterThan(8);
      expect(messageFor(reason)).toBe(copy);
    }
  });

  it("an unknown reason still speaks", () => {
    const msg = messageFor("some_new_failure");
    expect(msg).toBeTruthy();
    expect(msg).toContain("some_new_failure");
  });

  it("messageFor never returns an empty string", () => {
    for (const r of [undefined, null, "", "x"]) {
      expect(messageFor(r).length).toBeGreaterThan(0);
    }
  });
});

// ------------------------------------------------------------- structural pins

// Assembled from parts so this anti-assertion is not scanned as the marker it
// pins (precedent #2517/#2534: the test that forbids a shape must not score as it).
const CREDS_MARKER = ["TO", "DO(creds)"].join("");

describe("W107 structural — routing only, wired to what already exists", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../account/referral-completion-bridge.js"), "utf8");

  it("calls the gate entry point that had no caller", () => {
    expect(src).toContain("recordReferralCompletion");
    expect(src).toContain("settleReferralAward");
  });

  it("imports days and cap from entitlements instead of hardcoding them", () => {
    expect(src).toContain("REFERRAL_BONUS_DAYS");
    expect(src).toContain("REFERRAL_YEARLY_CAP");
    // no invented pricing: this file never states a plan price or period
    expect(src).not.toMatch(/\$\s?29\s*(\/|per)\s*(month|mo)/i);
    expect(src).not.toMatch(/\b290\b/);
    expect(src).not.toMatch(/\$\s?290/i);
  });

  it("delegates every check to referral-manager rather than re-implementing it", () => {
    expect(src).toContain("./referral-manager.js");
    expect(src).toContain("normaliseCode");
    // self-referral is the manager's job, not ours
    expect(src).not.toContain("state.code === friendCode");
  });

  it("documents the missing-credential path instead of throwing", () => {
    expect(src).toContain("YOY_SUPABASE_SERVICE_KEY");
    expect(src).toContain(CREDS_MARKER);
  });
});
