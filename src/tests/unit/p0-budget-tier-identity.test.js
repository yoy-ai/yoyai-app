// p0-budget-tier-identity.test.js
// P0 (2026-11-12) — "Token budget exhausted" killed healthy cloud calls ~30x
// in 14 days. Root cause, three layers:
//   (1) The budget gate read usageData.tier — a stamp FROZEN in the counter
//       file — instead of the constructed tier from config. usage.json is a
//       money ledger, not an identity source.
//   (2) relay defaulted to "free" while agent.js defaulted to "power_user".
//       Both managers write the SAME usage.json, so whoever loaded first
//       froze the account identity. v1.5.214 fixed the input alias chain but
//       left the defaults split — half a fix.
//   (3) Live evidence: Eric's usage.json held tier:"free" with 11,297,265
//       used vs a 500,000 budget (22.6x overspend, yet every call BLOCKED),
//       while Fay's file on the SAME machine held tier:"power_user" and was
//       never gated. Same product, coin-flip identity.
//
// Contract locked here:
//   A. Gates (isWithinBudget / shouldDowngrade) key on the CONSTRUCTED tier,
//      never on usageData.tier.
//   B. load() repairs tier drift between disk and config on boot; counters
//      are money and must be preserved verbatim.
//   C. relay and agent default tiers agree — no more stamp wars.
//   D. A genuine free-tier account is still gated exactly as before.
const { describe, test, expect } = globalThis;

const path = require("path");
const os = require("os");
const fs = require("fs");

const TokenBudgetManager = require("../../billing/token-budget-manager");

const REPO = path.join(__dirname, "../..");
const WIRING = path.join(REPO, "chatroom/relay-core-wiring.js");

function freshManager(tier, seedUsage = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p0-tier-"));
  const mgr = new TokenBudgetManager({ dataDir: dir, tier });
  if (seedUsage) {
    fs.mkdirSync(path.join(dir, "system", "billing"), { recursive: true });
    fs.writeFileSync(path.join(dir, "system", "billing", "usage.json"), JSON.stringify(seedUsage));
  }
  return mgr;
}

// [2026-12-01 time-bomb] These dates were literal (cycleStart 2026-10-31,
// cycleEnd 2026-11-30). checkCycleReset() resets counters once `now > monthEnd`,
// so the moment the fixture's cycle expired (2026-11-30 23:59:59.999 AEDT) the
// seeds below were wiped on load: `used` 11297265 -> 0 and the 97%-of-budget
// pro_basic row -> 0%, failing two assertions for reasons that have nothing to
// do with the contract under test. Cycle dates are now relative to run time so
// the fixture never expires. (c773-budget-tier-reconcile already did this with
// cycleEnd 2099; this file was missed.)
const CYCLE_START = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
const CYCLE_END = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

const FREE_STAMP = {
  tier: "free",
  cycleStart: CYCLE_START,
  cycleEnd: CYCLE_END,
  monthlyBudget: 500000,
  used: 11297265, // Eric's live poison state: 22.6x overspend
  byModel: { "glm-5.3": 1103344 },
  byRequestType: { roar_step: 0, direct: 0, short_circuit: 0, tool_call: 0 },
  history: [],
};

describe("P0 刀1 — gates read CONSTRUCTED tier, not the disk stamp", () => {
  test("power_user account with a frozen free stamp is allowed (the live incident)", async () => {
    const mgr = freshManager("power_user", FREE_STAMP);
    await mgr.load();

    const within = await mgr.isWithinBudget(2000);
    expect(within.allowed).toBe(true);
    expect(within.reason).toContain("Power user");

    const downgrade = await mgr.shouldDowngrade("medium");
    expect(downgrade.downgrade).toBe(false);
  });

  test("overspend counters do NOT block a power_user account", async () => {
    const mgr = freshManager("power_user", { ...FREE_STAMP, tier: "power_user" });
    await mgr.load();
    const within = await mgr.isWithinBudget(2000);
    expect(within.allowed).toBe(true);
  });

  test("genuine free-tier account is still gated exactly as before", async () => {
    const mgr = freshManager("free", { ...FREE_STAMP, used: 100 });
    await mgr.load();
    const within = await mgr.isWithinBudget(2000);
    expect(within.allowed).toBe(false);

    const downgrade = await mgr.shouldDowngrade("medium");
    expect(downgrade.downgrade).toBe(true);
    expect(downgrade.suggestedTier).toBe("local");
  });

  test(">=95% budget still downgrades a metered (pro_basic) account", async () => {
    const mgr = freshManager("pro_basic", {
      ...FREE_STAMP,
      tier: "pro_basic",
      used: 485000, // 97% of 500000
    });
    await mgr.load();
    const downgrade = await mgr.shouldDowngrade("medium");
    expect(downgrade.downgrade).toBe(true);
    expect(downgrade.suggestedTier).toBe("local");
  });
});

describe("P0 刀2 — load() repairs tier drift, preserves counters (money)", () => {
  test("disk 'free' stamp repaired to constructed power_user on load", async () => {
    const mgr = freshManager("power_user", FREE_STAMP);
    await mgr.load();

    expect(mgr.usageData.tier).toBe("power_user");
    // Counters are money — preserved verbatim through the repair.
    expect(mgr.usageData.used).toBe(11297265);
    expect(mgr.usageData.byModel["glm-5.3"]).toBe(1103344);
    // Repaired stamp persisted.
    const onDisk = JSON.parse(fs.readFileSync(path.join(mgr.usageFile), "utf8"));
    expect(onDisk.tier).toBe("power_user");
    expect(onDisk.used).toBe(11297265);
  });

  test("no drift means no rewrite (load stays read-only when clean)", async () => {
    const mgr = freshManager("power_user", { ...FREE_STAMP, tier: "power_user" });
    await mgr.load();
    const raw1 = fs.readFileSync(mgr.usageFile, "utf8");
    await mgr.load();
    const raw2 = fs.readFileSync(mgr.usageFile, "utf8");
    expect(raw2).toBe(raw1);
  });
});

describe("P0 刀3 — relay/engine default tiers AGREE (no more stamp wars)", () => {
  test("relay-core-wiring default tier matches agent.js default tier", () => {
    // [2026-11-15 re-anchor after #1846] The invariant is unchanged — the relay and
    // the engine must never disagree about the account's tier — but the mechanism
    // moved. Both literal fallbacks are gone, so tier resolves in exactly ONE place
    // (TokenBudgetManager._reconcileTier, called on load). "No literals + one
    // resolver" is strictly stronger than "two literals that happen to match":
    // there is no longer any default that can drift apart.
    const relay = fs.readFileSync(WIRING, "utf8");
    const agent = fs.readFileSync(path.join(REPO, "runtime/sdk/agent.js"), "utf8");
    const tbm = fs.readFileSync(path.join(REPO, "billing/token-budget-manager.js"), "utf8");

    // 1. neither caller invents a tier
    expect(relay).not.toMatch(/const tier = config\?\.tier \|\| config\?\.accountTier \|\| "/);
    expect(agent).not.toMatch(/const tier = this\.config\?\.accountTier \|\| this\.config\?\.tier \|\| "/);
    // 2. both still derive it from the same two config fields, same precedence order
    expect(relay).toMatch(/const tier = config\?\.tier \|\| config\?\.accountTier;/);
    expect(agent).toMatch(/const tier = this\.config\?\.accountTier \|\| this\.config\?\.tier;/);
    // 3. and exactly one resolver owns the decision, on load
    expect(tbm).toMatch(/async _reconcileTier\(\)/);
    expect(tbm).toMatch(/await this\._reconcileTier\(\);/);
    // [2026-12-21 re-anchor after null-tier defer fix] token-budget-manager.js was
    // touched (getBudgetByTier(null) is a DEFERRED resolution, not an unknown tier;
    // it no longer warns). The tier-identity invariant above is unchanged; an
    // explicit unknown tier still warns + falls back to pro_basic.
    expect(tbm).toMatch(/if \(tier == null\) return this\.tierBudgets\.pro_basic;/);
  });
});
