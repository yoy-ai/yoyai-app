import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";

// BillingManager requires electron (shell.openExternal). Mock it hermetic.
vi.mock("electron", () => ({
  shell: { openExternal: vi.fn() },
}));

const { BillingManager } = require("../../account/billing-manager.js");

const MIGRATION = path.join(__dirname, "../../../migrations/2026-10-31_012_subscription_trial_ends_at.sql");

function makeAccount(overrides = {}) {
  return {
    isLoggedIn: true,
    client: {
      user: { id: "user-1", email: "boss@yoyai.io" },
      query: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
      insert: vi.fn(async () => ({})),
    },
    profile: { stripe_customer_id: "cus_123" },
    subscription: null,
    updateProfile: vi.fn(async () => ({})),
    loadSubscription: vi.fn(async () => ({})),
    getTier: () => "free",
    ...overrides,
  };
}

/**
 * W157 — subscription.trial_ends_at (subscription funnel v2, Boss 2026-10-31).
 *
 * The 30-day card-on-file Stripe trial had no canonical end timestamp in OUR
 * database: subscriptions.trial_end only exists when a Stripe object is live
 * and synced. Migration 012 adds trial_ends_at; syncSubscription mirrors the
 * Stripe trial deadline into it; getStatus exposes it as trialEndsAt so the
 * renderer can count down without re-asking Stripe.
 */
describe("W157 — migration 012 schema", () => {
  it("adds subscriptions.trial_ends_at additively and idempotently", () => {
    const sql = fs.readFileSync(MIGRATION, "utf8");
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz/);
    // Additive only — never drops, never renames.
    expect(sql).not.toMatch(/DROP COLUMN|DROP TABLE|RENAME/);
    // Backfill mirrors the existing Stripe column.
    expect(sql).toMatch(/SET trial_ends_at = s\.trial_end/);
  });
});

describe("W157 — syncSubscription writes the canonical trial deadline", () => {
  it("mirrors Stripe trial_end into trial_ends_at (trialing sub)", async () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    // syncSubscription() early-returns when no customer is bound; mirror
    // initialize()'s outcome for a profile that already has a Stripe customer.
    bm.customerId = "cus_123";
    const trialEndSec = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    bm.stripe.listSubscriptions = vi.fn(async () => ({
      data: [
        {
          id: "sub_1",
          status: "trialing",
          cancel_at_period_end: false,
          current_period_start: Math.floor(Date.now() / 1000),
          current_period_end: trialEndSec,
          trial_end: trialEndSec,
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      ],
    }));

    await bm.syncSubscription();

    const insert = bm.account.client.insert.mock.calls.find(([table]) => table === "subscriptions");
    expect(insert).toBeTruthy();
    const row = insert[1];
    expect(row.trial_ends_at).toBe(new Date(trialEndSec * 1000).toISOString());
    expect(row.trial_end).toBe(row.trial_ends_at); // mirror, same source
  });

  it("writes trial_ends_at: null when the subscription has no trial", async () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    bm.customerId = "cus_123";
    bm.stripe.listSubscriptions = vi.fn(async () => ({
      data: [
        {
          id: "sub_2",
          status: "active",
          cancel_at_period_end: false,
          current_period_start: Math.floor(Date.now() / 1000),
          current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
          trial_end: null,
          items: { data: [{ price: { id: "price_pro_monthly" } }] },
        },
      ],
    }));

    await bm.syncSubscription();
    const insert = bm.account.client.insert.mock.calls.find(([table]) => table === "subscriptions");
    expect(insert[1].trial_ends_at).toBeNull();
  });
});

describe("W157 — getStatus exposes trialEndsAt", () => {
  it("prefers the mirrored trial_ends_at column", () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    bm.account.subscription = {
      status: "trialing",
      trial_ends_at: "2026-11-30T00:00:00.000Z",
      trial_end: "2026-11-30T00:00:00.000Z",
      current_period_end: "2026-12-15T00:00:00.000Z",
      cancel_at_period_end: false,
    };
    expect(bm.getStatus().trialEndsAt).toBe("2026-11-30T00:00:00.000Z");
  });

  it("falls back to trial_end then null — never invents a deadline", () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    bm.account.subscription = { status: "active", trial_end: "2026-11-01T00:00:00.000Z" };
    expect(bm.getStatus().trialEndsAt).toBe("2026-11-01T00:00:00.000Z");
    bm.account.subscription = { status: "active" };
    expect(bm.getStatus().trialEndsAt).toBeNull();
    bm.account.subscription = null;
    expect(bm.getStatus().trialEndsAt).toBeNull();
  });
});
