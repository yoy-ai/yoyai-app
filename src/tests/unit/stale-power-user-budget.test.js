// stale-power-user-budget.test.js — a BYO key user must never be wedged at "budget exhausted".
//
// WHY (2026-11-27): David (:9260) and Eric (:9260 mini2) reported "Token budget exhausted" for
// 3.5 h and 15.5 h while their keys were fine. Measured on disk:
//   Brian/Grace/Hugo/Fay  tier=power_user  monthlyBudget=null   → unlimited, working
//   David                 tier=power_user  monthlyBudget=500000  used=21,228,962 → 4245%
//   Eric                  tier=power_user  monthlyBudget=500000  used=15,058,122
// The reconcile branch only fires when the persisted tier DIFFERS, so a row already stamped
// power_user kept its stale finite cap forever: shouldDowngrade() answered "local" on every
// turn and the agent refused to work.
//
// This is a real integration test: a real class, a real temp dir, real fs.

import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const TokenBudgetManager = require_(path.join(ROOT, "src/billing/token-budget-manager.js"));

function managerWith(tier, budget, used) {
  const m = new TokenBudgetManager({ dataDir: "/tmp/yoy-budget-test", tier, apiKeys: [{ key: "x" }] });
  m.usageData = {
    tier,
    monthlyBudget: budget,
    used,
    byModel: {},
    byRequestType: {},
    history: [],
    cycleStart: new Date().toISOString(),
    cycleEnd: new Date(Date.now() + 86400000).toISOString(),
  };
  m.monthlyBudget = budget;
  m.tier = tier;
  // never touch the real usage file from a unit test
  m.save = async () => m;
  return m;
}

describe("stale finite budget on a BYO (power_user) row", () => {
  it("normalises the stale 500k cap that wedged David/Eric", async () => {
    const m = managerWith("power_user", 500000, 21228962);
    await m._normaliseStalePowerUserBudget();

    // -1 is the in-memory "unlimited" sentinel used by _reconcileTier(); load() maps it to Infinity.
    expect(m.usageData.monthlyBudget).toBe(-1);
    expect(m.monthlyBudget).toBe(-1);
  });

  it("an already-unlimited row is left alone", async () => {
    const m = managerWith("power_user", Infinity, 30000000);
    let wrote = false;
    m.save = async () => {
      wrote = true;
      return m;
    };
    await m._normaliseStalePowerUserBudget();
    expect(m.usageData.monthlyBudget).toBe(Infinity);
    expect(wrote).toBe(false);
  });

  it("never touches a metered tier's budget", async () => {
    for (const tier of ["free", "cloud_basic", "cloud_premium"]) {
      const m = managerWith(tier, 500000, 900000);
      await m._normaliseStalePowerUserBudget();
      expect(m.usageData.monthlyBudget, tier).toBe(500000);
    }
  });

  it("after normalisation the gate stops answering 'go local'", async () => {
    const m = managerWith("power_user", 500000, 21228962);
    await m._normaliseStalePowerUserBudget();
    const verdict = await m.shouldDowngrade("medium");
    expect(verdict.downgrade).toBe(false);
    expect(verdict.suggestedTier).toBe("cloud_premium");
  });

  it("real disk round-trip: a finite power_user file is healed on load()", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-budget-"));
    const m = new TokenBudgetManager({ dataDir: dir, tier: "power_user", apiKeys: [{ key: "x" }] });
    // point the manager at our temp file and seed the stale shape on disk
    m.usageFile = path.join(dir, "usage.json");
    fs.writeFileSync(
      m.usageFile,
      JSON.stringify({
        tier: "power_user",
        monthlyBudget: 500000,
        used: 15058122,
        byModel: {},
        byRequestType: {},
        history: [],
        cycleStart: new Date().toISOString(),
        cycleEnd: new Date(Date.now() + 86400000).toISOString(),
      }),
    );

    await m.load();
    // this load healed the row: -1 is the unlimited sentinel _reconcileTier() uses
    expect(m.usageData.monthlyBudget).toBe(-1);

    const persisted = JSON.parse(fs.readFileSync(m.usageFile, "utf8"));
    expect(persisted.monthlyBudget).toBe(-1); // -1 on disk == unlimited

    // a SUBSEQUENT load maps the sentinel to Infinity and the heal is a no-op
    const m2 = new TokenBudgetManager({ dataDir: dir, tier: "power_user", apiKeys: [{ key: "x" }] });
    m2.usageFile = m.usageFile;
    await m2.load();
    expect(m2.usageData.monthlyBudget).toBe(Infinity);
  });
});
