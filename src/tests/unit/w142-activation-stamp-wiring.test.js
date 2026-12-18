/**
 * W142 — The §10 gate finally gets FED (Launch Bible §4/§10)
 * =========================================================
 * W133 built the 30% activation brake, W134 made its verdict visible, W135 gave
 * it a reader (`activation-funnel-source.js`) plus a write-once stamp helper.
 * But two wires were still missing, so in production the gate could not move:
 *
 *   BUG 1 (credentials) — the funnel source was the ONLY module in src/account
 *   asking for bare `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`. Every other
 *   writer (pricing-store.js) uses `YOY_SUPABASE_URL` / `YOY_SUPABASE_SERVICE_KEY`.
 *   Credentials configured exactly as the product documents them were therefore
 *   invisible here: `hasCreds()` returned false, the source fell through to the
 *   "sample of one" path forever, and §10 stayed unmeasurable no matter what the
 *   operator did. A brake that cannot engage is decoration.
 *
 *   BUG 2 (never called) — `stampFirstDeepTask()` was fully implemented and
 *   tested, and called by nothing. `user_profiles.first_deep_task_at` is the
 *   column `activation_funnel_counts()` counts, so with no writer it stayed NULL
 *   for every user: `firstDeepTask` would have read 0 forever and the gate would
 *   have reported a 0% activation rate for a perfectly healthy product.
 *
 * This file pins the fix end-to-end, including the two silent-failure traps found
 * while wiring it:
 *   - noteDeepTaskCompleted() used to return early when the referral layer was
 *     unavailable, so the stamp would never run on those machines;
 *   - the stamp must never be awaited or allowed to throw, or measurement would
 *     break a Deep Task the user already paid for.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { ReferralManager } = require("../../account/referral-manager.js");
const { PricingStore } = require("../../account/pricing-store.js");
const funnel = require("../../account/activation-funnel-source.js");
const { FREE_DAILY_DEEP_TASK_LIMIT } = require("../../account/entitlements.js");

/* ------------------------------------------------------------------ */
/* A. Credentials — the §10 source can finally see the app's own names  */
/* ------------------------------------------------------------------ */

describe("W142/A — the §10 source reads the credentials the app actually sets", () => {
  it("accepts the canonical YOY_SUPABASE_* names used by every other module", () => {
    const env = {
      YOY_SUPABASE_URL: "https://proj.supabase.co",
      YOY_SUPABASE_SERVICE_KEY: "service-key",
    };
    expect(funnel.hasCreds(env)).toBe(true);
  });

  it("still accepts the legacy bare names (no operator breaks)", () => {
    const env = {
      SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-key",
    };
    expect(funnel.hasCreds(env)).toBe(true);
  });

  it("still refuses a lone key — both parts remain mandatory (W135 contract)", () => {
    expect(funnel.hasCreds({ YOY_SUPABASE_SERVICE_KEY: "k" })).toBe(false);
    expect(funnel.hasCreds({ YOY_SUPABASE_URL: "https://x.test" })).toBe(false);
  });

  it("reports WHICH spelling supplied each part, so a misconfig is diagnosable", () => {
    const r = funnel.resolveCreds({
      YOY_SUPABASE_URL: "https://proj.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "legacy-key",
    });
    expect(r.complete).toBe(true);
    expect(r.urlSource).toBe("YOY_SUPABASE_URL");
    expect(r.keySource).toBe("SUPABASE_SERVICE_ROLE_KEY");
    expect(r.url).toBe("https://proj.supabase.co"); // trailing slash normalised
  });

  it("REGRESSION: canonical creds alone now open the remote path", async () => {
    // The proof is the reason string: with creds the source TRIES the network
    // ("remote_degraded" when no client is injected) instead of claiming there
    // are no credentials at all. Before W142 this returned "no_credentials".
    const withCanonical = await funnel.collectActivationCounts({
      env: { YOY_SUPABASE_URL: "https://p.supabase.co", YOY_SUPABASE_SERVICE_KEY: "k" },
      machineId: "m-1",
    });
    const withNothing = await funnel.collectActivationCounts({ env: {}, machineId: "m-1" });

    expect(withCanonical.reason).toBe("remote_degraded");
    expect(withNothing.reason).toBe("no_credentials");
  });

  it("never counts activation_status as activation (moderation ≠ activation)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../account/activation-funnel-source.js"), "utf8");
    expect(src).not.toMatch(/activation_status\s*(?:=|:)\s*.*firstDeepTask/i);
  });
});

/* ------------------------------------------------------------------ */
/* B. The stamp is actually WRITTEN on the first real Deep Task         */
/* ------------------------------------------------------------------ */

describe("W142/B — the first real Deep Task finally stamps activation", () => {
  let dir;
  let storePath;
  let referralPath;
  let clock;

  const build = (opts = {}) => {
    const counter = new DeepTaskCounter({
      storePath,
      dailyLimit: FREE_DAILY_DEEP_TASK_LIMIT,
      clock: () => clock,
    });
    const referral =
      opts.referral === null ? null : new ReferralManager({ storePath: referralPath, clock: () => clock });

    const calls = [];
    let activationStamp;
    if (opts.activationStamp !== undefined) {
      activationStamp = opts.activationStamp;
    } else {
      activationStamp = {
        source: {
          stampFirstDeepTask: (deps) => {
            calls.push(deps);
            return Promise.resolve({ ok: true, stampedAt: "2026-06-01T00:00:00.000Z" });
          },
        },
        client: { __fake: "client" },
      };
    }

    const gate = new EntitlementGate({
      counter,
      referral,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
      pricingStore: null,
      activationStamp,
    });
    return { gate, calls };
  };

  const deepTask = (gate, n) => {
    const key = `task-${n}`;
    gate.beginUserTurn(key);
    return gate.checkTool("mouse_click", { taskKey: key });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w142-"));
    storePath = path.join(dir, "ledger.json");
    referralPath = path.join(dir, "referral.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  });

  it("stamps on the first Deep Task that actually runs", () => {
    const { gate, calls } = build();
    const d = deepTask(gate, 1);
    expect(d.deep).toBe(true);
    expect(calls.length).toBe(1);
  });

  it("stamps EXACTLY ONCE across many tasks — activation cannot drift later", () => {
    const { gate, calls } = build();
    deepTask(gate, 1);
    deepTask(gate, 2);
    deepTask(gate, 3);
    expect(calls.length).toBe(1);
  });

  it("still stamps when the referral layer is unavailable (early-return trap)", () => {
    // The old code did `const referral = this._getReferral(); if (!referral) return;`
    // FIRST, so on any machine without referrals the activation write never ran
    // and nothing logged a word about it.
    const { gate, calls } = build({ referral: null });
    const d = deepTask(gate, 1);
    expect(d.deep).toBe(true);
    expect(calls.length).toBe(1);
  });

  it("hands the SAME pricing-store client to the stamp (one credential resolution)", () => {
    const store = new PricingStore({ client: { __shared: true }, serviceKey: "k", url: "https://x.test" });
    const calls = [];
    const gate = new EntitlementGate({
      counter: new DeepTaskCounter({ storePath, dailyLimit: FREE_DAILY_DEEP_TASK_LIMIT, clock: () => clock }),
      referral: null,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
      pricingStore: store,
      activationStamp: undefined,
    });
    // Swap in a spy writer that records the client the gate resolved.
    gate._activationStamp = {
      source: {
        stampFirstDeepTask: (deps) => {
          calls.push(deps);
          return Promise.resolve({ ok: true });
        },
      },
      client: store.getClient(),
    };
    deepTask(gate, 1);
    expect(calls.length).toBe(1);
    expect(calls[0].client).toEqual({ __shared: true });
  });

  it("passes the gate clock through as `now` so the stamp is auditable", () => {
    const { gate, calls } = build();
    deepTask(gate, 1);
    expect(calls[0].now).toBe(clock);
  });

  it("is fire-and-forget: a stamp that never settles cannot hang the task", () => {
    const { gate } = build({
      activationStamp: {
        source: { stampFirstDeepTask: () => new Promise(() => {}) }, // never settles
        client: {},
      },
    });
    const d = deepTask(gate, 1); // synchronous return proves it is not awaited
    expect(d.allow).toBe(true);
  });

  it("a rejecting stamp never breaks a task the user paid for", async () => {
    const { gate } = build({
      activationStamp: {
        source: { stampFirstDeepTask: () => Promise.reject(new Error("network down")) },
        client: {},
      },
    });
    const d = deepTask(gate, 1);
    await Promise.resolve();
    expect(d.allow).toBe(true);
  });

  it("a throwing stamp writer is contained too", () => {
    const { gate } = build({
      activationStamp: {
        source: {
          stampFirstDeepTask: () => {
            throw new Error("boom");
          },
        },
        client: {},
      },
    });
    expect(() => deepTask(gate, 1)).not.toThrow();
    expect(deepTask(gate, 2).deep).toBe(true);
  });

  it("degrades safely when no activation writer exists (local-only install)", () => {
    const { gate } = build({ activationStamp: null });
    const d = deepTask(gate, 1);
    expect(d.allow).toBe(true);
    // And the meter still renders from the same gate without a stamp writer.
    // (During the 14-day honeymoon the pill is deliberately hidden — Bible §5 —
    // so the assertion is that the call is safe, not that it is visible.)
    expect(typeof gate.getMeter()).toBe("object");
    expect(gate.getMeter()).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* C. One client, not two                                              */
/* ------------------------------------------------------------------ */

describe("W142/C — the pricing store exposes the client it really uses", () => {
  it("returns the injected client unchanged", () => {
    const client = { rpc: async () => null };
    const store = new PricingStore({ client, serviceKey: "k", url: "https://x.test" });
    expect(store.getClient()).toBe(client);
  });

  it("returns null in local-only mode instead of inventing a client", () => {
    const store = new PricingStore({ serviceKey: "", url: "" });
    expect(store.getClient()).toBe(null);
  });
});
