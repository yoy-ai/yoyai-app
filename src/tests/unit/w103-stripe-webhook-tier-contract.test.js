/**
 * W103 — Stripe webhook tier contract (Launch Bible §2, §5, §7)
 *
 * WHY THIS TEST EXISTS
 *   The webhook is the ONLY path that turns money into access when the app is
 *   closed. Its price→tier map was a hardcoded list of eight LEGACY price IDs,
 *   so the moment the real $29/$290 prices were created it would have resolved
 *   a just-paid price to "free": money in, no access, silently. It also derived
 *   tier from price alone, so a cancelled subscription kept Pro forever.
 *
 *   These tests pin the fix: one tier vocabulary {"pro","free"}, live prices
 *   read from the same env vars as plan-catalog.js, cancellation downgrades,
 *   and the edge function has no second copy of the price table.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  TIER_PRO,
  TIER_FREE,
  LIVE_PRICE_ENVS,
  LEGACY_PRICE_TIERS,
  DEAD_STATUSES,
  buildPriceTiers,
  tierFromPrice,
  tierForSubscription,
  isDeadStatus,
} from "../../../supabase/functions/stripe-webhook/tier-map.js";

const require_ = createRequire(import.meta.url);
const planCatalog = require_("../../account/plan-catalog.js");

const WEBHOOK_SRC = fs.readFileSync(path.join(process.cwd(), "supabase/functions/stripe-webhook/index.ts"), "utf8");

const MONTHLY = "price_LIVE29MONTHLY";
const YEARLY = "price_LIVE290YEARLY";
const liveEnv = (name) => ({ YOY_STRIPE_PRICE_PRO_MONTHLY: MONTHLY, YOY_STRIPE_PRICE_PRO_YEARLY: YEARLY })[name];
const LEGACY_PRO = "price_1T8AXEPlKfMJLamLsJhmJ9QN";

describe("W103 tier vocabulary — Bible §2 locks ONE paid tier", () => {
  it("only ever writes 'pro' or 'free'", () => {
    const values = new Set([
      ...Object.values(LEGACY_PRICE_TIERS),
      ...Object.values(LIVE_PRICE_ENVS),
      TIER_PRO,
      TIER_FREE,
    ]);
    expect([...values].sort()).toEqual(["free", "pro"]);
  });

  it("retired Ultimate / Family prices are honoured at 'pro', never re-tiered", () => {
    for (const [priceId, tier] of Object.entries(LEGACY_PRICE_TIERS)) {
      expect(tier, `${priceId} must stay pro`).toBe(TIER_PRO);
    }
  });

  it("never resurrects the forbidden Team tier", () => {
    const blob = JSON.stringify(LEGACY_PRICE_TIERS) + JSON.stringify(LIVE_PRICE_ENVS);
    expect(blob).not.toMatch(/team|ultimate|family/i);
  });
});

describe("W103 live prices come from env, not a frozen list", () => {
  it("resolves the $29/$290 prices that plan-catalog would sell", () => {
    const tiers = buildPriceTiers(liveEnv);
    expect(tierFromPrice(MONTHLY, tiers)).toBe(TIER_PRO);
    expect(tierFromPrice(YEARLY, tiers)).toBe(TIER_PRO);
  });

  it("uses the exact env var names plan-catalog.js uses", () => {
    const catalogEnvVars = planCatalog
      .sellablePlans({})
      .map((p) => p.envVar)
      .filter(Boolean);
    for (const name of catalogEnvVars) {
      expect(Object.keys(LIVE_PRICE_ENVS)).toContain(name);
    }
  });

  it("still grants access to every legacy price plan-catalog knows about", () => {
    const tiers = buildPriceTiers(liveEnv);
    for (const priceId of Object.keys(planCatalog.LEGACY_PRICE_IDS)) {
      expect(LEGACY_PRICE_TIERS[priceId], `${priceId} missing`).toBe(TIER_PRO);
      expect(tierFromPrice(priceId, tiers)).toBe(TIER_PRO);
      expect(planCatalog.tierForPriceId(priceId)).toBe(TIER_PRO);
    }
  });

  it("an unset env var cannot silently promote or demote anyone", () => {
    const tiers = buildPriceTiers(() => "");
    expect(tierFromPrice(LEGACY_PRO, tiers)).toBe(TIER_PRO);
    expect(tierFromPrice(MONTHLY, tiers)).toBe(TIER_FREE);
  });
});

describe("W103 unknown price is an incident, never a silent default", () => {
  it("resolves unknown to free AND reports it", () => {
    const seen = [];
    expect(tierFromPrice("price_never_seen", buildPriceTiers(liveEnv), (id) => seen.push(id))).toBe(TIER_FREE);
    expect(seen).toEqual(["price_never_seen"]);
  });

  it("ignores whitespace-only env values instead of mapping '' to pro", () => {
    const tiers = buildPriceTiers(() => "   ");
    expect(Object.keys(tiers)).not.toContain("");
  });
});

describe("W103 cancellation actually downgrades — the revenue leak", () => {
  it("cancelled / unpaid / expired subscriptions drop to free", () => {
    for (const status of DEAD_STATUSES) {
      expect(isDeadStatus(status)).toBe(true);
      expect(tierForSubscription(status, LEGACY_PRO, buildPriceTiers(liveEnv))).toBe(TIER_FREE);
    }
  });

  it("a card that lapses cannot keep Pro", () => {
    expect(tierForSubscription("unpaid", MONTHLY, buildPriceTiers(liveEnv))).toBe(TIER_FREE);
  });

  it("active, trialing and past_due subscriptions keep Pro", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(tierForSubscription(status, MONTHLY, buildPriceTiers(liveEnv))).toBe(TIER_PRO);
    }
  });

  it("cancel_at_period_end is not a cancellation until the period ends", () => {
    // status stays "active" while cancel_at_period_end=true → access continues.
    expect(tierForSubscription("active", MONTHLY, buildPriceTiers(liveEnv))).toBe(TIER_PRO);
  });
});

describe("W103 the edge function has no second price table", () => {
  it("imports the shared tier map instead of redefining tiers", () => {
    expect(WEBHOOK_SRC).toContain('from "./tier-map.js"');
    expect(WEBHOOK_SRC).toContain("tierForSubscription");
  });

  it("contains zero hardcoded Stripe price IDs", () => {
    expect(WEBHOOK_SRC).not.toMatch(/price_1T8/);
  });

  it("writes only tier values the contract allows", () => {
    expect(WEBHOOK_SRC).not.toMatch(/tier:\s*["'](ultimate|team|family)/i);
  });
});

describe("W103 webhook delivery guarantees — Bible §5 / §7", () => {
  it("verifies the Stripe signature before trusting the body", () => {
    expect(WEBHOOK_SRC).toContain("constructEventAsync");
    expect(WEBHOOK_SRC).toContain("STRIPE_WEBHOOK_SECRET");
    expect(WEBHOOK_SRC).toMatch(/status:\s*400/);
  });

  it("dedupes retries through the stripe_events ledger", () => {
    expect(WEBHOOK_SRC).toContain("stripe_events");
    expect(WEBHOOK_SRC).toContain("alreadyProcessed");
    expect(WEBHOOK_SRC).toContain("duplicate");
  });

  it("never answers 200 to a failed sync (that tells Stripe to stop retrying)", () => {
    // The failure branch must record + return 500 so the paid tier is applied.
    const catchBlock = WEBHOOK_SRC.slice(WEBHOOK_SRC.indexOf("} catch (err) {"));
    expect(catchBlock).toMatch(/status:\s*500/);
    expect(catchBlock).toContain('outcome: "error"');
    expect(catchBlock).not.toMatch(/so Stripe does not retry/);
  });

  it("shouts when a paying customer cannot be attached to a user", () => {
    expect(WEBHOOK_SRC).toMatch(/ORPHAN PAYMENT/);
  });
});

/**
 * Added 2026-10-27 (autonomous loop, item C follow-up).
 * W103 covered edge→app and the env-var NAMES, but not the two directions that
 * let drift happen quietly: an id the EDGE map has but the app does not (edge
 * grants Pro, app shows Free), and disagreement on odd input shapes. A throwaway
 * probe over 27 cases found zero drift on 2026-10-27; these pin that result.
 */
describe("W103 the two price tables cannot drift apart", () => {
  it("holds the SAME legacy id set — neither side may carry an extra id", () => {
    expect(Object.keys(LEGACY_PRICE_TIERS).sort()).toEqual(Object.keys(planCatalog.LEGACY_PRICE_IDS).sort());
  });

  it("resolves every legacy id identically in both implementations", () => {
    for (const priceId of Object.keys(planCatalog.LEGACY_PRICE_IDS)) {
      expect(tierFromPrice(priceId), `edge disagreed on ${priceId}`).toBe(planCatalog.tierForPriceId(priceId));
    }
  });

  it("gives the same answer when the SAME live env is fed to both sides", () => {
    const env = { YOY_STRIPE_PRICE_PRO_MONTHLY: MONTHLY, YOY_STRIPE_PRICE_PRO_YEARLY: YEARLY };
    const tiers = buildPriceTiers((name) => env[name]);
    for (const priceId of [MONTHLY, YEARLY]) {
      expect(tierFromPrice(priceId, tiers)).toBe(TIER_PRO);
      expect(planCatalog.tierForPriceId(priceId, env)).toBe(TIER_PRO);
    }
  });

  it("fails closed identically on unknown and plan-id-shaped input", () => {
    for (const bad of ["price_made_up", "", null, undefined, "pro", "PRO", "monthly"]) {
      expect(tierFromPrice(bad), `edge ${String(bad)}`).toBe(TIER_FREE);
      expect(planCatalog.tierForPriceId(bad), `app ${String(bad)}`).toBe("free");
    }
  });
});
