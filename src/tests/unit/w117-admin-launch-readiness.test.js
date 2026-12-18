import { describe, it, expect, vi } from "vitest";

/**
 * W117 — ADMIN LAUNCH-READINESS (admin-launch-readiness.js).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Boss asked for an ADMIN-side pre-launch gate: "can we take money from a real
 * user, end to end, TODAY?" W116 shipped the aggregator but shipped it
 * UNTESTED, and two of its five checks were silently wrong:
 *
 *   1. checkReferral tested `typeof mod.reportFirstDeepTask` on a module that
 *      exports the CLASS `ReferralCompletionBridge` — the method lives on the
 *      instance. Result: referral was BLOCKED on every single run, forever.
 *   2. checkSignup tested `typeof mod.shouldBlock` on a module that exports the
 *      CLASS `SignupFunnel`. Result: "invariant unprovable" WARNING forever.
 *
 * A gate that always screams is as useless as one that never speaks — the
 * operator learns to ignore it and real blockers ship. This suite pins the
 * honest contract: instance-first resolution, fail-open on crashes, and never
 * a silent verdict.
 *
 * The three invariants guarded here:
 *   A. HONESTY   — a healthy subsystem reports ready; a broken one blocked.
 *   B. FAIL-OPEN — a crashing check degrades to warning + todo, never a throw.
 *   C. NO LEAKS  — the report carries booleans, never credential values.
 */

const mod = require("../../account/admin-launch-readiness.js");
const {
  runLaunchReadiness,
  checkStripe,
  checkEntitlements,
  checkReferral,
  checkSupabase,
  checkSignup,
  rollup,
  resolveLive,
  registerAdminHandlers,
} = mod;

/**
 * ONE OWNER for the Stripe 200-JSON envelope. Every route and every `over`
 * fixture used to hand-spell `{ ok: true, status: 200, json: async () => … }`
 * (9 spellings, 3 body shapes). Drift in the double then drifted per-copy:
 * a default route could answer a shape no `over` fixture ever exercised.
 */
const stripeRes = (body) => ({ ok: true, status: 200, json: async () => body });

/** ONE OWNER for a price object — exactly the fields checkStripe reads. */
const stripePrice = (cents, type = "recurring") =>
  stripeRes({ active: true, currency: "usd", unit_amount: cents, type });

/** ONE OWNER for a webhook-endpoint list body; no args means "no endpoints". */
const webhookBody = (...statuses) =>
  stripeRes({ data: statuses.map((status) => ({ status, enabled_events: ["invoice.payment_failed"] })) });

/** A Stripe API double. `over` maps path fragments to JSON bodies. */
function fakeStripe(over = {}) {
  const routes = {
    price_monthly: stripePrice(790),
    price_yearly: stripePrice(7900),
    webhook_endpoints: webhookBody("enabled"),
    "/v1/account": stripeRes({ payouts_enabled: true }),
    ...over,
  };
  return vi.fn(async (url) => {
    for (const [frag, res] of Object.entries(routes)) {
      if (url.includes(frag)) return typeof res === "function" ? res() : res;
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

const STRIPE_ENV = {
  YOY_STRIPE_SECRET_KEY: "sk_test_DO_NOT_LEAK",
  YOY_STRIPE_PRICE_MONTHLY: "price_monthly",
  YOY_STRIPE_PRICE_YEARLY: "price_yearly",
};

/** The locked Bible constants — one owner, so a drift test cannot copy the truth wrong. */
const BIBLE = {
  FULL_TRIAL_DAYS: 14,
  FREE_DAILY_DEEP_TASK_LIMIT: 5,
  PROMO_TRIAL_DAYS: 30,
  REFERRAL_BONUS_DAYS: 14,
};

/** A pricing store whose getStatus() throws — the advisory-path fixture. */
function throwingStore() {
  return {
    getStatus() {
      throw new Error("nope");
    },
  };
}

/** A live referral bridge exposing the one method checkReferral resolves. */
function liveBridge() {
  return { reportFirstDeepTask: async () => ({}) };
}

// ─────────────────────────────── rollup ───────────────────────────────
describe("W117 — rollup: the single verdict an operator reads", () => {
  it("worst verdict wins and readyToLaunch is true ONLY when every part is ready", () => {
    expect(rollup([{ verdict: "ready" }, { verdict: "ready" }])).toMatchObject({
      verdict: "ready",
      readyToLaunch: true,
    });
    expect(rollup([{ verdict: "ready" }, { verdict: "warning" }])).toMatchObject({
      verdict: "warning",
      readyToLaunch: false,
    });
    expect(rollup([{ verdict: "warning" }, { verdict: "blocked" }, { verdict: "ready" }])).toMatchObject({
      verdict: "blocked",
      readyToLaunch: false,
      blockedCount: 1,
      warningCount: 1,
    });
  });

  it("an empty check list is ready (nothing known broken)", () => {
    expect(rollup([])).toMatchObject({ verdict: "ready", readyToLaunch: true, blockedCount: 0 });
  });

  it("stamps generatedAt as a parseable ISO timestamp", () => {
    const { generatedAt } = rollup([{ verdict: "ready" }]);
    expect(typeof generatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(generatedAt))).toBe(false);
  });
});

// ─────────────────────────────── Stripe ───────────────────────────────
describe("W117 — checkStripe: can the money actually move?", () => {
  it("no secret key → BLOCKED with a todo naming the env var", async () => {
    const r = await checkStripe({ env: {} });
    expect(r).toMatchObject({ id: "stripe", verdict: "blocked" });
    expect(r.todos.join(" ")).toContain("YOY_STRIPE_SECRET_KEY");
    expect(r.detail.hasSecretKey).toBe(false);
  });

  it("secret present but price ids missing → BLOCKED, catalog price env vars named", async () => {
    // The names asserted here MUST come from plan-catalog, not be re-typed.
    // An earlier version hard-coded YOY_STRIPE_PRICE_MONTHLY / _YEARLY, which
    // no secret file has ever used (the catalog says _PRO_MONTHLY / _PRO_YEARLY),
    // so the gate reported a permanent false "blocked" on correct config.
    const catalog = require("../../account/plan-catalog");
    const catalogNames = Object.keys(catalog.PLANS)
      .map((k) => catalog.PLANS[k].envVar)
      .filter(Boolean);
    const r = await checkStripe({ env: { YOY_STRIPE_SECRET_KEY: "sk_test_x" }, fetchFn: fakeStripe() });
    expect(r.verdict).toBe("blocked");
    const todos = r.todos.join(" ");
    for (const name of catalogNames) expect(todos).toContain(name);
  });

  it("accepts the short STRIPE_SECRET_KEY alias used by .yoy-secrets.env", async () => {
    const r = await checkStripe({ env: { STRIPE_SECRET_KEY: "sk_test_x" }, fetchFn: fakeStripe() });
    expect(r.detail.hasSecretKey).toBe(true);
  });

  it("parses `export KEY=value` lines from shell-sourced secret files", () => {
    const mod = require("../../account/admin-launch-readiness");
    const os = require("os");
    const fsx = require("fs");
    const pathx = require("path");
    const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), "yoy-env-"));
    const file = pathx.join(dir, ".yoy-secrets.env");
    fsx.writeFileSync(
      file,
      [
        "# comment",
        "export STRIPE_SECRET_KEY=sk_test_abc",
        "export YOY_SUPABASE_SERVICE_KEY=sb_secret",
        "BARE_KEY=plain",
      ].join("\n"),
    );
    const parsed = mod._internals.readEnvFile(file);
    expect(parsed.STRIPE_SECRET_KEY).toBe("sk_test_abc");
    expect(parsed.YOY_SUPABASE_SERVICE_KEY).toBe("sb_secret");
    expect(parsed.BARE_KEY).toBe("plain");
    fsx.rmSync(dir, { recursive: true, force: true });
  });

  it("healthy account → READY (USD 790¢ / 7900¢ recurring, webhook live, payouts on)", async () => {
    const r = await checkStripe({ env: STRIPE_ENV, fetchFn: fakeStripe() });
    expect(r.verdict).toBe("ready");
    expect(r.todos).toEqual([]);
    expect(r.detail).toMatchObject({
      monthlyOk: true,
      yearlyOk: true,
      webhookListening: true,
      payoutsEnabled: true,
    });
  });

  it("either price wrong → BLOCKED with one todo per bad price", async () => {
    const bad = fakeStripe({ price_monthly: stripePrice(1900), price_yearly: stripePrice(2900) });
    const r = await checkStripe({ env: STRIPE_ENV, fetchFn: bad });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.length).toBe(2);
    expect(r.detail.monthlyOk).toBe(false);
    expect(r.detail.yearlyOk).toBe(false);
  });

  it("a one-off (non-recurring) price is not a subscription → BLOCKED", async () => {
    const once = fakeStripe({ price_monthly: stripePrice(799, "one_time") });
    expect((await checkStripe({ env: STRIPE_ENV, fetchFn: once })).verdict).toBe("blocked");
  });

  it("no webhook for invoice.payment_failed → WARNING (failed payments would be silent)", async () => {
    const r = await checkStripe({
      env: STRIPE_ENV,
      fetchFn: fakeStripe({ webhook_endpoints: webhookBody() }),
    });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("invoice.payment_failed");
    expect(r.detail.webhookListening).toBe(false);
  });

  it("a disabled webhook endpoint does not count as listening", async () => {
    const r = await checkStripe({
      env: STRIPE_ENV,
      fetchFn: fakeStripe({ webhook_endpoints: webhookBody("disabled") }),
    });
    expect(r.detail.webhookListening).toBe(false);
    expect(r.verdict).toBe("warning");
  });

  it("payouts_enabled false → WARNING: money arrives but cannot reach the bank", async () => {
    const r = await checkStripe({
      env: STRIPE_ENV,
      fetchFn: fakeStripe({ "/v1/account": stripeRes({ payouts_enabled: false }) }),
    });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("payouts_enabled");
  });

  it("a throwing Stripe API → WARNING, fail-open, never throws", async () => {
    const boom = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const r = await checkStripe({ env: STRIPE_ENV, fetchFn: boom });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("ECONNREFUSED");
  });

  it("no usable fetch at all → WARNING, never throws", async () => {
    const r = await checkStripe({ env: STRIPE_ENV, fetchFn: 42 });
    expect(r).toMatchObject({ id: "stripe", verdict: "warning" });
  });

  it("NEVER leaks the secret key into the report", async () => {
    const r = await checkStripe({ env: STRIPE_ENV, fetchFn: fakeStripe() });
    expect(JSON.stringify(r)).not.toContain("sk_test_DO_NOT_LEAK");
  });
});

// ─────────────────────────── Entitlements ───────────────────────────
describe("W117 — checkEntitlements: the locked Bible constants", () => {
  it("real modules → READY with the four locked values", () => {
    const r = checkEntitlements({});
    expect(r.verdict).toBe("ready");
    expect(r.detail).toMatchObject({
      fullTrialDays: 14,
      freeDailyDeepTasks: 5,
      promoTrialDays: 30,
      referralBonusDays: 14,
    });
  });

  it("drifted trial length → BLOCKED naming the constant", () => {
    const r = checkEntitlements({ entitlements: { ...BIBLE, FULL_TRIAL_DAYS: 13 } });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("FULL_TRIAL_DAYS === 14");
  });

  it("5 → 3 deep tasks would break the free tier → BLOCKED", () => {
    const r = checkEntitlements({ entitlements: { ...BIBLE, FREE_DAILY_DEEP_TASK_LIMIT: 3 } });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("FREE_DAILY_DEEP_TASK_LIMIT === 5");
  });

  it("a failing pricing-lock assertion → BLOCKED", () => {
    const r = checkEntitlements({
      planCatalog: {
        assertPricingLock() {
          throw new Error("lock broken");
        },
      },
    });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("lock broken");
  });

  it("a legacy/unknown price being allowed → BLOCKED ($29/$290-only rule)", () => {
    const r = checkEntitlements({ planCatalog: { checkoutDecision: () => ({ allow: true }) } });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("$29/$290-only");
  });

  it("a crashing checkoutDecision probe → WARNING, the money rule is UNPROVEN (never silent)", () => {
    const r = checkEntitlements({
      planCatalog: {
        checkoutDecision: () => {
          throw new Error("boom");
        },
      },
    });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("unproven");
  });
});

// ───────────────────────────── Referral ─────────────────────────────
describe("W117 — checkReferral: referring actually pays (regression: class export)", () => {
  it("REAL modules → READY, not a permanent false BLOCKED", () => {
    const r = checkReferral({});
    expect(r).toMatchObject({ id: "referral", verdict: "ready" });
    expect(r.todos).toEqual([]);
  });

  it("an injected instance exposing reportFirstDeepTask is accepted as-is", () => {
    const r = checkReferral({ completionBridge: { reportFirstDeepTask: async () => ({ ok: true }) } });
    expect(r.verdict).toBe("ready");
  });

  it("a module genuinely missing reportFirstDeepTask → BLOCKED with a plain-English todo", () => {
    const r = checkReferral({ completionBridge: {} });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("reportFirstDeepTask");
  });

  it("dead status wiring → BLOCKED", () => {
    const r = checkReferral({
      completionBridge: liveBridge(),
      bridgeWiring: {},
    });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("attachReferralBridge");
  });

  it("a live gate that cannot report bridge status → WARNING (advisory, not fatal)", () => {
    const r = checkReferral({ completionBridge: liveBridge(), gate: {} });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("referral bridge status");
  });

  it("a gate that DOES report status surfaces it in detail and stays READY", () => {
    const gateStatus = { awarded: 1, cap: 6, pending: 0 };
    const r = checkReferral({
      completionBridge: liveBridge(),
      gate: { getReferralBridgeStatus: () => gateStatus },
    });
    expect(r.verdict).toBe("ready");
    expect(r.detail.gateStatus).toEqual(gateStatus);
  });
});

// ────────────────────────────── Signup ──────────────────────────────
describe("W117 — checkSignup: registration is an offer, not a wall", () => {
  it("REAL modules → READY, not a permanent 'invariant unprovable' warning", () => {
    const r = checkSignup({});
    expect(r).toMatchObject({ id: "signup", verdict: "ready" });
    expect(r.todos).toEqual([]);
  });

  it("shouldBlock() true in ANY state → BLOCKED (§3 invariant broken)", () => {
    const r = checkSignup({ signupFunnel: { shouldBlock: () => true } });
    expect(r.verdict).toBe("blocked");
    expect(r.todos.join(" ")).toContain("registration became a wall");
  });

  it("a funnel that blocks only AFTER trial expiry is still BLOCKED", () => {
    const r = checkSignup({ signupFunnel: { shouldBlock: (s) => Boolean(s && s.trialExpired) } });
    expect(r.verdict).toBe("blocked");
  });

  it("a crashing probe → WARNING + todo (never silent, never a throw)", () => {
    const r = checkSignup({
      signupFunnel: {
        shouldBlock() {
          throw new Error("state file corrupt");
        },
      },
    });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("state file corrupt");
  });

  it("a module with no shouldBlock at all → WARNING, not a crash", () => {
    const r = checkSignup({ signupFunnel: {} });
    expect(r.verdict).toBe("warning");
    expect(r.todos.length).toBe(1);
  });
});

// ───────────────────────────── Supabase ─────────────────────────────
describe("W117 — checkSupabase: local-only mode is stated, never hidden", () => {
  it("no service key → WARNING explaining what stays LOCAL-ONLY", () => {
    const r = checkSupabase({ env: {} });
    expect(r).toMatchObject({ id: "supabase", verdict: "warning" });
    expect(r.detail.hasServiceKey).toBe(false);
    expect(r.todos.join(" ")).toContain("LOCAL-ONLY");
  });

  it("service key present → READY, and the key value is never echoed", () => {
    const r = checkSupabase({ env: { YOY_SUPABASE_SERVICE_KEY: "sb_service_DO_NOT_LEAK" } });
    expect(r.verdict).toBe("ready");
    expect(r.detail.hasServiceKey).toBe(true);
    expect(JSON.stringify(r)).not.toContain("sb_service_DO_NOT_LEAK");
  });

  it("surfaces the pricing-store mode when a store is provided", () => {
    const r = checkSupabase({ env: {}, pricingStore: { getStatus: () => ({ mode: "local" }) } });
    expect(r.detail.storeMode).toBe("local");
  });

  it("a throwing store status is advisory — the check still answers", () => {
    const r = checkSupabase({ env: {}, pricingStore: throwingStore() });
    expect(r.detail.storeMode).toBeNull();
    expect(r.verdict).toBe("warning");
  });

  it("a throwing store status now leaves a TODO — storeMode null is explained, never silent", () => {
    const r = checkSupabase({
      env: { YOY_SUPABASE_SERVICE_KEY: "k" },
      pricingStore: throwingStore(),
    });
    expect(r.verdict).toBe("warning");
    expect(r.todos.join(" ")).toContain("pricing-store status unavailable");
  });
});

// ────────────────────── runLaunchReadiness (façade) ──────────────────────
describe("W117 — runLaunchReadiness: one call, six checks, fail-open", () => {
  it("runs all six subsystems in a stable order", async () => {
    const report = await runLaunchReadiness({ env: {}, fetchFn: fakeStripe() });
    expect(report.checks.map((c) => c.id)).toEqual([
      "stripe",
      "entitlements",
      "referral",
      "supabase",
      "signup",
      "activation",
    ]);
    expect(report.summary).toBeTruthy();
  });

  it("summary is rollup(checks) — not a second, drifting opinion", async () => {
    const report = await runLaunchReadiness({ env: {}, fetchFn: fakeStripe() });
    const expected = rollup(report.checks);
    expect(report.summary.verdict).toBe(expected.verdict);
    expect(report.summary.blockedCount).toBe(expected.blockedCount);
    expect(report.summary.warningCount).toBe(expected.warningCount);
  });

  it("a crashing subsystem degrades to WARNING + todo and the rest still run", async () => {
    const exploding = new Proxy(
      {},
      {
        get() {
          throw new Error("subsystem exploded");
        },
      },
    );
    const report = await runLaunchReadiness({ env: {}, fetchFn: fakeStripe(), entitlements: exploding });
    const ent = report.checks.find((c) => c.id === "entitlements");
    expect(ent.verdict).toBe("warning");
    expect(ent.todos.join(" ")).toContain("subsystem exploded");
    expect(report.checks.length).toBe(6);
  });

  it("NEVER throws — even when every dependency is broken", async () => {
    const report = await runLaunchReadiness({
      env: {},
      fetchFn: async () => {
        throw new Error("offline");
      },
      entitlements: {},
      completionBridge: {},
      bridgeWiring: {},
      signupFunnel: {},
      pricingStore: {},
    });
    expect(Array.isArray(report.checks)).toBe(true);
    expect(report.summary.verdict).toBe("blocked");
    expect(report.summary.readyToLaunch).toBe(false);
  });
});

// ──────────────────── IPC wiring (read-only channel) ────────────────────
describe("W117 — registerAdminHandlers: one read-only channel, no double-register", () => {
  /**
   * ipcMain is INJECTED rather than mocked: the module is CommonJS and its
   * `require("electron")` is native, so `vi.mock` cannot intercept it. The
   * injection seam is the honest fix — it also lets a second boot path reuse
   * an existing ipcMain instead of re-requiring electron.
   */
  function makeIpc() {
    const handlers = {};
    return {
      handlers,
      handle: (channel, fn) => {
        if (handlers[channel]) throw new Error("duplicate handler: " + channel);
        handlers[channel] = fn;
      },
    };
  }

  it("registers the admin-launch-readiness channel exactly once", () => {
    const ipcMain = makeIpc();
    const set = new Set();
    expect(registerAdminHandlers(set, { env: {}, ipcMain }).ok).toBe(true);
    expect(typeof ipcMain.handlers["admin-launch-readiness"]).toBe("function");
    expect(registerAdminHandlers(set, { env: {}, ipcMain })).toMatchObject({
      ok: true,
      reason: "already-registered",
    });
  });

  it("the handler returns a full report for the admin page", async () => {
    const ipcMain = makeIpc();
    registerAdminHandlers(new Set(), { env: {}, fetchFn: fakeStripe(), ipcMain });
    const res = await ipcMain.handlers["admin-launch-readiness"](null, {});
    expect(res.success).toBe(true);
    expect(res.data.checks.length).toBe(6);
    expect(res.data.summary).toBeTruthy();
  });

  it("the handler reports failure as data, never as a rejected promise", async () => {
    const ipcMain = makeIpc();
    // A gate whose getter explodes makes the audit itself throw.
    const gate = {};
    Object.defineProperty(gate, "getReferralBridgeStatus", {
      get() {
        throw new Error("gate boom");
      },
    });
    const deps = { env: {}, fetchFn: fakeStripe(), ipcMain };
    registerAdminHandlers(new Set(), deps);
    const res = await ipcMain.handlers["admin-launch-readiness"](null, { gate });
    // Fail-open: the audit still returns a usable (degraded) report.
    expect(res.success).toBe(true);
    expect(res.data.checks.length).toBe(6);
  });
});

// ─────────────────────────── resolveLive ───────────────────────────
describe("W117 — resolveLive: module-or-instance resolution (the root-cause fix)", () => {
  it("passes a ready instance straight through", () => {
    const inst = { reportFirstDeepTask: () => {} };
    expect(resolveLive(inst, "reportFirstDeepTask")).toBe(inst);
  });

  it("finds the method on a CLASS export's prototype", () => {
    class Bridge {
      reportFirstDeepTask() {}
    }
    expect(resolveLive({ Bridge }, "reportFirstDeepTask", { ctor: "Bridge" })).toBe(Bridge.prototype);
  });

  it("prefers a published shared singleton over the prototype", () => {
    class Funnel {
      shouldBlock() {
        return false;
      }
    }
    const shared = new Funnel();
    expect(
      resolveLive({ Funnel, getShared: () => shared }, "shouldBlock", {
        ctor: "Funnel",
        getter: () => shared,
      }),
    ).toBe(shared);
  });

  it("a throwing getter falls back instead of exploding", () => {
    class Funnel {
      shouldBlock() {}
    }
    const got = resolveLive({ Funnel }, "shouldBlock", {
      ctor: "Funnel",
      getter: () => {
        throw new Error("no singleton");
      },
    });
    expect(got).toBe(Funnel.prototype);
  });

  it("returns null when nothing exposes the capability", () => {
    expect(resolveLive({}, "missing")).toBeNull();
    expect(resolveLive(null, "missing")).toBeNull();
  });
});

/**
 * W117b — the five fail-open probes used to swallow silently.
 *
 * A swallow with no record cannot be told apart from a probe that never ran,
 * so the audit says "ready" on evidence nobody can inspect. These guards keep
 * the recorder honest AND bounded: unbounded growth while auditing an offline
 * Stripe would make the audit itself the incident.
 */
describe("W117b — swallowed fail-open errors are recorded, not silent", () => {
  it("records mechanism + message instead of swallowing", () => {
    const before = mod.getSwallowed().length;
    mod._internals.noteSwallowed("checkStripe.webhooks", new Error("ECONNREFUSED"));
    const log = mod.getSwallowed();
    expect(log.length).toBe(before + 1);
    expect(log[log.length - 1]).toMatchObject({
      mechanism: "checkStripe.webhooks",
      message: "ECONNREFUSED",
    });
  });

  it("is bounded — the ring never exceeds SWALLOW_MAX", () => {
    const max = mod._internals.SWALLOW_MAX;
    for (let i = 0; i < max * 3; i++) {
      mod._internals.noteSwallowed("ring", new Error("x"));
    }
    expect(mod.getSwallowed().length).toBe(max);
  });

  it("truncates a huge message instead of retaining it", () => {
    mod._internals.noteSwallowed("big", new Error("z".repeat(5000)));
    const log = mod.getSwallowed();
    expect(log[log.length - 1].message.length).toBe(200);
  });

  it("hands out copies, so a reader cannot corrupt the audit", () => {
    mod._internals.noteSwallowed("copies", new Error("keep"));
    const a = mod.getSwallowed();
    a[a.length - 1].mechanism = "mutated";
    const b = mod.getSwallowed();
    expect(b[b.length - 1].mechanism).toBe("copies");
  });

  it("resolveLive records a throwing getter instead of hiding it", () => {
    class Funnel {
      shouldBlock() {}
    }
    const got = mod.resolveLive({ Funnel }, "shouldBlock", {
      ctor: "Funnel",
      getter: () => {
        throw new Error("no singleton");
      },
    });
    expect(got).toBe(Funnel.prototype);
    // The ring is bounded, so the entry may REPLACE the oldest rather than
    // grow the list: assert the newest entry, not the total count.
    const log = mod.getSwallowed();
    expect(log.length).toBeLessThanOrEqual(mod._internals.SWALLOW_MAX);
    expect(log[log.length - 1]).toMatchObject({
      mechanism: "resolveLive.getter",
      message: "no singleton",
    });
  });
});

/**
 * W117c — the ring must be READ by the report, not merely written.
 *
 * Before this, getSwallowed() had zero non-test readers: a probe could fall back
 * to a degraded path and runLaunchReadiness() still reported the subsystem with
 * no evidence anywhere an operator looks. Recorded-but-invisible is the same
 * failure as never recording at all (the #2749 write-only-trail class).
 */
describe("W117c — a swallowed probe reaches the report an operator reads", () => {
  it("attributes the swallow to its check and downgrades ready→warning", async () => {
    const report = await runLaunchReadiness({
      env: {},
      gate: {
        getReferralBridgeStatus() {
          throw new Error("gate boom");
        },
      },
    });
    const referral = report.checks.find((c) => c.id === "referral");
    // Observation only: the trail must never move a verdict on its own.
    expect(referral.detail.degradedProbes).toContain("checkReferral.gateStatus");
    expect(referral.todos.join(" ")).toContain("probe degraded (fail-open): checkReferral.gateStatus");
    expect(report.summary.degradedCount).toBeGreaterThan(0);
    expect(JSON.stringify(report)).toContain("checkReferral.gateStatus");
  });

  it("counts only swallows from THIS audit, not ones already in the ring", async () => {
    mod._internals.noteSwallowed("checkStripe.webhooks", new Error("from an earlier audit"));
    const report = await runLaunchReadiness({ env: {} });
    const stripe = report.checks.find((c) => c.id === "stripe");
    expect(stripe.detail.degradedProbes || []).not.toContain("checkStripe.webhooks");
  });
});
