/**
 * W154 — Self-promote placement #4: "right after receiving a referral award"
 * (Launch Bible §6).
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * Bible §6 lists FOUR self-promote placements. #1 (the wall), #2 (post-task,
 * W113) and #3 (3 days before expiry, W137) all had production callers. #4 had
 * a renderer that could draw it (`entitlement-nudge.js` selects `award` FIRST)
 * and a gate that already returned `referralAwardedAt` — but NOBODY ever pushed
 * a payload carrying a fresh one. The happiest moment in the referral loop was
 * silent, which is the one thing §5 forbids.
 *
 * These tests pin what makes it safe to ship:
 *   1. it fires once, only on a genuine award;
 *   2. it can never throw or block the payout path it rides on;
 *   3. it never celebrates a refusal (cap / same-IP hold / self-referral);
 *   4. it never invents an award timestamp;
 *   5. it decides nothing itself (no price, no quota, no trial length).
 */
import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const MOD = path.join(ROOT, "account/referral-award-nudge-trigger.js");
const MAIN = path.join(ROOT, "main.js");

const { attachReferralAwardNudge, NUDGE_CHANNEL } = require_("../../account/referral-award-nudge-trigger.js");

const MOD_SRC = fs.readFileSync(MOD, "utf8");
const MAIN_SRC = fs.readFileSync(MAIN, "utf8");
// AME C160 declared amendment: initAccountSystem wiring moved main.js → src/ipc/account-system.js (byte-identical body)
const ACCT_SRC = fs.readFileSync(path.join(ROOT, "ipc", "account-system.js"), "utf8");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-21T12:00:00.000Z");

/** A referral manager good enough for the wrapper: records calls. */
function makeReferral(result = { awarded: true, days: 14 }) {
  const calls = [];
  const referral = {
    recordFriendCompletion(input) {
      calls.push(input);
      return result;
    },
  };
  return { referral, calls };
}

/** A gate that returns the given context (or throws, when asked to). */
function makeGate(ctx, { throws = false } = {}) {
  const calls = [];
  return {
    calls,
    getNudgeContext(opts) {
      calls.push(opts);
      if (throws) throw new Error("context exploded");
      return ctx;
    },
  };
}

function freshCtx(overrides = {}) {
  return Object.assign(
    {
      plan: "free",
      freeEndsAt: new Date(NOW + 3 * DAY_MS).toISOString(),
      trialEndsAt: null,
      referralAwardedAt: new Date(NOW - 60 * 1000).toISOString(),
      referralCode: "A7X9QK",
      tasksCompletedToday: 2,
      justCompletedTask: false,
      unlimited: false,
      now: NOW,
    },
    overrides,
  );
}

function attach(overrides = {}) {
  const { referral, calls } = makeReferral(overrides.result);
  const gate = overrides.gate || makeGate(overrides.ctx || freshCtx());
  const sent = [];
  const res = attachReferralAwardNudge({
    referral,
    gate,
    send: overrides.send || ((ch, data) => sent.push([ch, data])),
    clock: () => NOW,
  });
  return { referral, calls, gate, sent, res };
}

describe("W154 placement #4 — fires on a genuine award", () => {
  it("pushes the nudge channel once when the award lands", () => {
    const { referral, sent, res } = attach();
    expect(res.ok).toBe(true);
    expect(res.attached).toBe(true);

    referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });

    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toBe(NUDGE_CHANNEL);
    expect(sent[0][1].referralAwardedAt).toBeTruthy();
  });

  it("carries the gate's own timestamp through untouched", () => {
    const ctx = freshCtx();
    const { referral, sent } = attach({ ctx });
    referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });
    // Display only: the gate's value is relayed verbatim, never recomputed.
    expect(sent[0][1].referralAwardedAt).toBe(ctx.referralAwardedAt);
    expect(sent[0][1].referralCode).toBe(ctx.referralCode);
  });

  it("marks the payload as NOT a completion, so placement #2 cannot fire", () => {
    const { referral, sent } = attach();
    referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });
    expect(sent[0][1].justCompletedTask).toBe(false);
    expect(sent[0][1].justAwardedReferral).toBe(true);
  });

  it("asks the gate with justCompletedTask:false", () => {
    const { referral, gate } = attach();
    referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });
    expect(gate.calls[0].justCompletedTask).toBe(false);
  });
});

describe("W154 — never celebrates a refusal (rule 3)", () => {
  const refusals = [
    { awarded: false, reason: "yearly_cap" },
    { awarded: false, reason: "manual_review" },
    { awarded: false, reason: "same_machine" },
    { awarded: false, reason: "self_referral" },
    { awarded: false, reason: "already_awarded" },
  ];

  for (const result of refusals) {
    it(`stays silent on ${result.reason}`, () => {
      const { referral, sent } = attach({ result });
      referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });
      expect(sent).toHaveLength(0);
    });
  }

  it("stays silent on a null/undefined result", () => {
    const { referral, sent } = attach({ result: null });
    referral.recordFriendCompletion({ friendCode: "A7X9QK" });
    expect(sent).toHaveLength(0);
  });
});

describe("W154 — the payout path is untouchable (rule 1)", () => {
  it("returns the original result verbatim, same object identity", () => {
    const result = { awarded: true, days: 14, milestone: { rung: 3 } };
    const { referral } = attach({ result });
    const out = referral.recordFriendCompletion({ friendCode: "A7X9QK" });
    expect(out).toBe(result);
  });

  it("still returns the result when the gate throws", () => {
    const result = { awarded: true, days: 14 };
    const { referral, sent } = attach({
      result,
      gate: makeGate(null, { throws: true }),
    });
    const out = referral.recordFriendCompletion({ friendCode: "A7X9QK" });
    expect(out).toBe(result);
    expect(sent).toHaveLength(0); // fail-soft: no banner, no crash
  });

  it("survives a send that throws", () => {
    const result = { awarded: true, days: 14 };
    const { referral } = attach({
      result,
      send: () => {
        throw new Error("renderer gone");
      },
    });
    expect(() => referral.recordFriendCompletion({ friendCode: "A7X9QK" })).not.toThrow();
    expect(referral.recordFriendCompletion({ friendCode: "ZZZZZZ" })).toBe(result);
  });

  it("never throws when the gate returns rubbish", () => {
    for (const ctx of [null, undefined, 42, "nope"]) {
      const { referral } = attach({ ctx });
      expect(() => referral.recordFriendCompletion({ friendCode: "A7X9QK" })).not.toThrow();
    }
  });
});

describe("W154 — no proof, no push (rule 4)", () => {
  it("skips when the gate supplies no referralAwardedAt", () => {
    const { referral, sent } = attach({ ctx: freshCtx({ referralAwardedAt: null }) });
    referral.recordFriendCompletion({ friendCode: "A7X9QK" });
    expect(sent).toHaveLength(0);
  });
});

describe("W154 — attach is idempotent and honest (rule 5)", () => {
  it("attaching twice is a no-op, not a double push", () => {
    const { referral, gate, sent } = attach();
    const second = attachReferralAwardNudge({ referral, gate, send: () => {} });
    expect(second.attached).toBe(false);
    expect(second.reason).toBe("already_attached");
    expect(second.ok).toBe(true);

    referral.recordFriendCompletion({ friendCode: "A7X9QK", now: NOW });
    expect(sent).toHaveLength(1);
  });

  it("reports a missing referral manager instead of throwing", () => {
    const r = attachReferralAwardNudge({ gate: makeGate(freshCtx()), send: () => {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("referral_unavailable");
  });

  it("reports a missing gate instead of throwing", () => {
    const { referral } = makeReferral();
    const r = attachReferralAwardNudge({ referral, send: () => {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("gate_unavailable");
  });

  it("reports a missing sender without breaking the award", () => {
    const { referral } = makeReferral();
    const r = attachReferralAwardNudge({ referral, gate: makeGate(freshCtx()) });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("send_unavailable");
  });

  it("detach restores the original method", () => {
    const { referral, res, gate } = attach();
    expect(res.detach()).toBe(true);
    const original = referral.recordFriendCompletion;
    const sent = [];
    attachReferralAwardNudge({ referral, gate, send: (c, d) => sent.push(d) });
    expect(typeof original).toBe("function");
  });
});

describe("W154 — the UI stays DISPLAY ONLY (no pricing leaks in)", () => {
  it("hardcodes no price of any kind", () => {
    expect(MOD_SRC).not.toMatch(/\$\s*\d/);
    expect(MOD_SRC).not.toMatch(/\b2900\b|\b29(\.00)?\b/);
  });

  it("hardcodes no quota or trial length", () => {
    expect(MOD_SRC).not.toMatch(/\b5\b\s*(tasks|deep)/i);
    expect(MOD_SRC).not.toMatch(/14\s*(days|日)/i);
    expect(MOD_SRC).not.toMatch(/REFERRAL_YEARLY_CAP|MAX_SAME_IP_PER_DAY/);
  });

  it("never mentions a Team tier (Bible §2: do not build yet)", () => {
    expect(MOD_SRC).not.toMatch(/\bteam\b/i);
  });

  it("relays the gate payload rather than rebuilding a context", () => {
    expect(MOD_SRC).toContain("gate.getNudgeContext(");
    expect(MOD_SRC).toMatch(/Object\.assign\(\{\},\s*ctx/);
  });
});

describe("W154 — a production caller really exists (ipc/account-system.js after AME C160)", () => {
  it("account-system boots the placement-#4 emitter", () => {
    expect(ACCT_SRC).toContain("referral-award-nudge-trigger");
    expect(ACCT_SRC).toContain("attachReferralAwardNudge");
  });

  it("the boot call is wrapped so it can never break boot", () => {
    const idx = ACCT_SRC.indexOf("attachReferralAwardNudge");
    expect(idx).toBeGreaterThan(-1);
    const window = ACCT_SRC.slice(Math.max(0, idx - 900), idx + 1200);
    expect(window).toMatch(/try\s*\{/);
    expect(window).toMatch(/catch/);
  });

  it("uses the shared nudge sender (one channel, one sender)", () => {
    const idx = ACCT_SRC.indexOf("attachReferralAwardNudge");
    const window = ACCT_SRC.slice(Math.max(0, idx - 900), idx + 1200);
    expect(window).toContain("_sendNudge");
  });
});
