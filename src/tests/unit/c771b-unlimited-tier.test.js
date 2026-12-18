/**
 * [C771b] unlimited-tier normalization tests.
 *
 * BUG: HugoDay's config.json ships tier:"unlimited", but tierBudgets only
 * knew power_user. getBudgetByTier fell through to the pro_basic 500K
 * fallback — an unlimited user silently inherited a 500K monthly budget
 * (NaN %, phantom alerts, wrong downgrade advice the moment disk state
 * disagreed). Fix: unlimited = Infinity alias of power_user across
 * tierBudgets / getBudgetByTier / shouldDowngrade.
 *
 * Boss directive 2026-11-08: usage-layer only, system prompt untouched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const require = createRequire(import.meta.url);

const TokenBudgetManager = require("../../billing/token-budget-manager.js");

const tmpDir = () => mkTmpDir("c771b-tbm-");

describe("[C771b] unlimited tier normalization", () => {
  let dir;

  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tierBudgets contains unlimited: Infinity (constructor)", () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    expect(tbm.tierBudgets.unlimited).toBe(Infinity);
    expect(tbm.monthlyBudget).toBe(Infinity);
  });

  it("getBudgetByTier('unlimited') never falls into the 500K pro_basic fallback", () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    expect(tbm.getBudgetByTier("unlimited")).toBe(Infinity);
    expect(tbm.getBudgetByTier("unlimited")).not.toBe(500000);
  });

  it("shouldDowngrade: unlimited behaves like power_user — no downgrade", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    await tbm.load();
    await tbm.recordUsage(999999999, "glm-5.3", "direct");
    const d = await tbm.shouldDowngrade("medium");
    expect(d.downgrade).toBe(false);
    expect(d.suggestedTier).toBe("cloud_premium");
  });

  it("unlimited usage records without phantom threshold alerts", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    await tbm.load();
    await tbm.recordUsage(5000000, "glm-5.3", "direct");
    expect(tbm.usageData.used).toBe(5000000); // observability never gates
    expect(tbm.usageData.budgetAlerts || []).toHaveLength(0); // Infinity budget → 0% — no phantom 50/80/95/100
  });

  it("isWithinBudget: unlimited always allowed", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    await tbm.load();
    const check = await tbm.isWithinBudget(2000);
    expect(check.allowed).toBe(true);
  });

  it("truly unknown tier still falls back to pro_basic budget (with warn)", () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "mystery_tier" });
    expect(tbm.getBudgetByTier("mystery_tier")).toBe(500000); // explicit fallback preserved
  });
});
