"use strict";
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.

/**
 * W145 — Pro entitlement heartbeat (Boss ruling, 21 Oct 2026).
 *
 * The ruling, verbatim:
 *   "pro version 一定要有有效嘅 subscription，如果唔係就會自動跌返落去 free
 *    version … app 一定要有機制，pro version 個 heartbeat 同 Stripe + Supabase，
 *    make sure 百分百冇漏洞冇錯誤，全自動"
 *
 * The defect this suite pins:
 *   `reconcileOnLaunch()` ran ONCE at boot and, when Stripe reported nothing
 *   active, only `return null`ed. Nothing ever revoked Pro. And because
 *   `getTier()` resolves `subscription?.tier || profile?.tier` — both written
 *   only when Pro is *granted* — a cancelled or card-failing subscriber kept
 *   Pro permanently. That is a permanent free lunch.
 *
 * Two money rules are held simultaneously below:
 *   (a) a user with no valid subscription MUST fall back to Free — no leak, and
 *   (b) a paying user must NEVER be downgraded on doubt — a network blip, a
 *       timeout or a missing key is "could not verify", not "not paying".
 *
 * (b) is the harder one to keep and the more expensive one to get wrong.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const hb = require("../../account/pro-heartbeat.js");

const { ProHeartbeat, DEFAULT_INTERVAL_MS, FREE_DAILY_DEEP_TASK_LIMIT } = hb;

const ROOT = path.resolve(__dirname, "../../..");

// ── fakes ──────────────────────────────────────────────────────────────────

/**
 * Mimics AccountManager closely enough to be honest:
 *   getTier() falls back to profile.tier exactly like the real one, and
 *   loadSubscription() only keeps active/trialing rows — which is precisely
 *   why the persisted profile.tier was the leak.
 */
function makeAccount(init = {}) {
  const acc = {
    isLoggedIn: init.isLoggedIn !== undefined ? init.isLoggedIn : true,
    subscription: "subscription" in init ? init.subscription : { tier: "pro", status: "active" },
    profile: init.profile !== undefined ? init.profile : { tier: "pro" },
    _throwOnUpdate: null,
    calls: { updateProfile: [], loadSubscription: 0 },

    getTier() {
      if (!this.isLoggedIn) return "free";
      const t = (this.subscription && this.subscription.tier) || (this.profile && this.profile.tier) || "free";
      return t === "beta" ? "pro" : t;
    },

    async updateProfile(updates) {
      if (this._throwOnUpdate) throw new Error(this._throwOnUpdate);
      this.calls.updateProfile.push(updates);
      this.profile = Object.assign({}, this.profile, updates);
      return true;
    },

    async loadSubscription() {
      this.calls.loadSubscription++;
      if (this.subscription && !["active", "trialing"].includes(this.subscription.status)) {
        this.subscription = null;
      }
      return this.subscription;
    },
  };
  return acc;
}

function makeBilling(behaviour) {
  const billing = {
    calls: 0,
    behaviour,
    async reconcileSubscription() {
      this.calls++;
      const b = this.behaviour;
      if (b instanceof Error) throw b;
      return typeof b === "function" ? b() : b;
    },
  };
  return billing;
}

function makeNotify() {
  const sent = [];
  const fn = async (payload) => {
    sent.push(payload);
  };
  fn.sent = sent;
  return fn;
}

function build({ account, behaviour, notify, requiredInactiveChecks } = {}) {
  const acc = account || makeAccount();
  const billing = makeBilling(
    behaviour === undefined ? { verdict: "inactive", reason: "no_live_subscription" } : behaviour,
  );
  const nt = notify || makeNotify();
  const heartbeat = new ProHeartbeat({
    account: acc,
    billing,
    notify: nt,
    logger: { info() {}, warn() {}, debug() {} },
    requiredInactiveChecks,
  });
  return { acc, billing, notify: nt, heartbeat };
}

/** Run n sequential ticks (ticks are single-flight, so never fire them at once). */
async function ticks(heartbeat, n) {
  let last = null;
  for (let i = 0; i < n; i++) last = await heartbeat.checkOnce();
  return last;
}

// ── the revoke path ────────────────────────────────────────────────────────

describe("W145 — no valid subscription must fall back to Free", () => {
  it("W145-01 revokes Pro on an authoritative inactive verdict", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    expect(acc.getTier()).toBe("pro");

    const res = await ticks(heartbeat, 2);

    expect(res.action).toBe("downgraded");
    expect(res.tier).toBe("free");
    expect(acc.getTier()).toBe("free");
  });

  it("W145-02 clears BOTH layers — the persisted profile.tier is the real leak", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    await ticks(heartbeat, 2);

    // Layer 1: in-memory subscription.
    expect(acc.subscription).toBeNull();
    // Layer 2: persisted profile tier — leaving this set was permanent Pro.
    expect(acc.profile.tier).toBe("free");
    expect(acc.calls.updateProfile).toContainEqual({ tier: "free" });
  });

  it("W145-03 an expired past_due subscription is revoked", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "inactive", reason: "past_due_expired" },
    });

    const res = await ticks(heartbeat, 2);

    expect(res.action).toBe("downgraded");
    expect(acc.getTier()).toBe("free");
  });

  it("W145-04 requires corroboration — one inactive verdict is not enough", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    const first = await heartbeat.checkOnce();

    expect(first.action).toBe("confirm_pending");
    expect(first.streak).toBe(1);
    expect(acc.getTier()).toBe("pro"); // untouched after a single reading
  });

  it("W145-05 an 'unknown' verdict resets the corroboration streak", async () => {
    let verdicts = [
      { verdict: "inactive", reason: "no_live_subscription" },
      { verdict: "unknown", reason: "stripe_error" },
      { verdict: "inactive", reason: "no_live_subscription" },
    ];
    const { acc, heartbeat } = build({
      behaviour: () => verdicts.shift() || { verdict: "unknown" },
    });

    await heartbeat.checkOnce(); // streak 1
    await heartbeat.checkOnce(); // unknown → streak reset
    const res = await heartbeat.checkOnce(); // streak 1 again

    expect(res.action).toBe("confirm_pending");
    expect(acc.getTier()).toBe("pro");
  });

  it("W145-06 an already-free user is left alone (no pointless write)", async () => {
    const acc = makeAccount({ subscription: null, profile: { tier: "free" } });
    const { heartbeat } = build({
      account: acc,
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    const res = await ticks(heartbeat, 2);

    expect(res.action).toBe("already_free");
    expect(acc.calls.updateProfile).toHaveLength(0);
  });
});

// ── the "never punish doubt" path ──────────────────────────────────────────

describe("W145 — a paying user must never be downgraded on doubt", () => {
  it("W145-07 a Stripe exception never downgrades", async () => {
    const { acc, heartbeat } = build({ behaviour: new Error("ETIMEDOUT") });

    const res = await ticks(heartbeat, 5);

    expect(res.verdict).toBe("unknown");
    expect(res.action).toBe("none");
    expect(acc.getTier()).toBe("pro");
    expect(acc.calls.updateProfile).toHaveLength(0);
  });

  it("W145-08 missing credentials never downgrade", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "unknown", reason: "no_stripe_key" },
    });

    const res = await ticks(heartbeat, 5);

    expect(res.verdict).toBe("unknown");
    expect(acc.getTier()).toBe("pro");
    expect(acc.calls.updateProfile).toHaveLength(0);
  });

  it("W145-09 a garbage verdict object never downgrades", async () => {
    const { acc, heartbeat } = build({ behaviour: () => null });

    const res = await ticks(heartbeat, 5);

    expect(res.verdict).toBe("unknown");
    expect(acc.getTier()).toBe("pro");
  });

  it("W145-10 past_due inside Stripe's retry window keeps Pro", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "grace", reason: "past_due_in_grace" },
    });

    const res = await ticks(heartbeat, 3);

    expect(res.action).toBe("grace_keep_pro");
    expect(acc.getTier()).toBe("pro");
    expect(acc.calls.updateProfile).toHaveLength(0);
  });

  it("W145-11 a signed-out app asks Stripe nothing and changes nothing", async () => {
    const acc = makeAccount({ isLoggedIn: false });
    const { heartbeat, billing } = build({
      account: acc,
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    const res = await heartbeat.checkOnce();

    expect(res.verdict).toBe("signed_out");
    expect(billing.calls).toBe(0);
  });

  it("W145-12 a failed write does not fake a downgrade", async () => {
    const acc = makeAccount();
    acc._throwOnUpdate = "offline";
    const { heartbeat } = build({
      account: acc,
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    const res = await ticks(heartbeat, 2);

    expect(res.action).toBe("downgrade_failed");
    // The user keeps what they had until the revoke can actually be written.
    expect(acc.getTier()).toBe("pro");
  });
});

// ── the heal path (leaks the other way) ────────────────────────────────────

describe("W145 — the heartbeat also heals a paid-but-not-applied tier", () => {
  it("W145-13 a live subscription promotes a locally-free tier back to Pro", async () => {
    const acc = makeAccount({ subscription: null, profile: { tier: "free" } });
    const { heartbeat } = build({
      account: acc,
      behaviour: { verdict: "active", tier: "pro", status: "active" },
    });

    const res = await heartbeat.checkOnce();

    expect(res.action).toBe("promoted");
    expect(acc.getTier()).toBe("pro");
  });

  it("W145-14 an already-Pro user is a no-op when Stripe says active", async () => {
    const { acc, heartbeat } = build({
      behaviour: { verdict: "active", tier: "pro", status: "trialing" },
    });

    const res = await heartbeat.checkOnce();

    expect(res.action).toBe("none");
    expect(acc.getTier()).toBe("pro");
    expect(acc.calls.updateProfile).toHaveLength(0);
  });

  it("W145-15 a trialing subscription is a valid Pro subscription", async () => {
    const acc = makeAccount({ subscription: null, profile: { tier: "free" } });
    const { heartbeat } = build({
      account: acc,
      behaviour: { verdict: "active", tier: "pro", status: "trialing" },
    });

    await heartbeat.checkOnce();

    expect(acc.getTier()).toBe("pro");
  });
});

// ── the user is told, exactly once ─────────────────────────────────────────

describe("W145 — the user must be told, and only once", () => {
  it("W145-16 notifies exactly once across repeated revokes", async () => {
    const { heartbeat, notify } = build({
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    await ticks(heartbeat, 2); // revoke + notify
    await ticks(heartbeat, 4); // subsequent ticks: already free

    expect(notify.sent).toHaveLength(1);
    expect(notify.sent[0].kind).toBe("pro_ended");
  });

  it("W145-17 the notice states the Free limit and what stays unlimited", async () => {
    const { heartbeat, notify } = build({
      behaviour: { verdict: "inactive", reason: "no_live_subscription" },
    });

    await ticks(heartbeat, 2);

    const body = notify.sent[0].body;
    expect(body).toContain(String(FREE_DAILY_DEEP_TASK_LIMIT));
    expect(notify.sent[0].dailyDeepTaskLimit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    // Boss's funnel: a user who hits the wall must be pointed at Pro.
    expect(body).toContain("Pro");
  });

  it("W145-18 a throwing notifier cannot reverse or block the revoke", async () => {
    const acc = makeAccount();
    const heartbeat = new ProHeartbeat({
      account: acc,
      billing: makeBilling({ verdict: "inactive", reason: "no_live_subscription" }),
      notify: async () => {
        throw new Error("renderer gone");
      },
      logger: { info() {}, warn() {}, debug() {} },
      requiredInactiveChecks: 2,
    });

    const res = await ticks(heartbeat, 2);

    expect(res.action).toBe("downgraded");
    expect(acc.getTier()).toBe("free");
  });
});

// ── liveness / mechanics ───────────────────────────────────────────────────

describe("W145 — heartbeat mechanics", () => {
  it("W145-19 ticks are single-flight (a slow Stripe call cannot stack)", async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const acc = makeAccount();
    const heartbeat = new ProHeartbeat({
      account: acc,
      billing: {
        calls: 0,
        async reconcileSubscription() {
          this.calls++;
          await gate;
          return { verdict: "active", tier: "pro" };
        },
      },
      logger: { info() {}, warn() {}, debug() {} },
    });

    const first = heartbeat.checkOnce();
    const second = await heartbeat.checkOnce(); // must not start a second call

    expect(second.action).toBe("busy");
    release();
    await first;
  });

  it("W145-20 start() runs an immediate check and stop() halts the timer", async () => {
    const { heartbeat, billing } = build({
      behaviour: { verdict: "active", tier: "pro", status: "active" },
    });

    heartbeat.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(billing.calls).toBeGreaterThanOrEqual(1);

    heartbeat.stop();
    expect(heartbeat._timer).toBeNull();
  });

  it("W145-21 the default interval and Free limit match Boss's ruling", () => {
    expect(DEFAULT_INTERVAL_MS).toBe(15 * 60 * 1000);
    expect(FREE_DAILY_DEEP_TASK_LIMIT).toBe(5);
    expect(hb.GRACE_DAYS).toBe(7);
  });
});

// ── wiring + authority contract (source guards) ────────────────────────────

describe("W145 — the mechanism is actually wired, not just built", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "src/main.js"), "utf8");
  const billingSrc = fs.readFileSync(path.join(ROOT, "src/account/billing-manager.js"), "utf8");
  // The wiring lives in its own module because main.js is byte-ratcheted by
  // the AME refactor stream (r75-G6 / r77-G8) — see pro-heartbeat-boot.js.
  const bootSrc = fs.readFileSync(path.join(ROOT, "src/account/pro-heartbeat-boot.js"), "utf8");
  // AME C160 declared amendment: initAccountSystem wiring moved main.js → ipc/account-system.js
  const acctSrc = fs.readFileSync(path.join(ROOT, "src/ipc/account-system.js"), "utf8");

  it("W145-22 the boot path starts the heartbeat (AME C160: call moved main.js → ipc/account-system.js)", () => {
    // AME C160: startProHeartbeat( boot call moved with initAccountSystem; main.js boots via adapter.
    expect(acctSrc).toContain("startProHeartbeat(");
    expect(bootSrc).toContain("heartbeat.start()");
  });

  it("W145-23 the revoke notice reaches the renderer", () => {
    expect(bootSrc).toContain("yoy:pro-ended");
  });

  it("W145-24 billing exposes an authoritative verdict, not just a mutation", () => {
    expect(billingSrc).toContain("async reconcileSubscription(");
    // An unverifiable Stripe read MUST come back as "unknown", never "inactive".
    expect(billingSrc).toContain('reason: "stripe_error"');
    expect(billingSrc).toContain('verdict: "unknown"');
  });

  it("W145-25 past_due is graced rather than revoked on the spot", () => {
    expect(billingSrc).toContain('status === "past_due"');
    expect(billingSrc).toContain('verdict: "grace"');
    expect(billingSrc).toContain("past_due_expired");
  });
});
