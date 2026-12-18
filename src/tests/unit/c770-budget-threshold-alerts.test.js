/**
 * [C770 刀1] Threshold-crossing alert tests — observability only, never gates.
 * Boss directive 2026-11-08: usage-layer TBM optimization, system prompt untouched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const require = createRequire(import.meta.url);

const TokenBudgetManager = require("../../billing/token-budget-manager.js");

const tmpDir = () => mkTmpDir("c770-tbm-");

describe("[C770 刀1] budget threshold alerts (observability only)", () => {
  let dir;

  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("crossing 80% records one alert and calls continue", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" }); // 500k budget
    await tbm.load();
    // 500k budget → 80% = 400k. Send 410k in one call.
    await tbm.recordUsage(410000, "glm-5.3", "direct");
    const alerts = tbm.usageData.budgetAlerts || [];
    const crossed = alerts.map((a) => a.threshold);
    expect(crossed).toContain(50);
    expect(crossed).toContain(80);
    expect(crossed).not.toContain(95); // 82% — 95 not yet
    // calls continue: usage still recorded
    expect(tbm.usageData.used).toBe(410000);
  });

  it("does not duplicate an alert already fired this cycle", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.load();
    await tbm.recordUsage(410000, "glm-5.3", "direct");
    const first = tbm.usageData.budgetAlerts.length;
    await tbm.recordUsage(5000, "glm-5.3", "direct"); // still 83%
    expect(tbm.usageData.budgetAlerts.length).toBe(first); // no dupes
  });

  it("100% exhaustion still records usage — observability never gates", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.load();
    await tbm.recordUsage(600000, "glm-5.3", "direct"); // 120%
    expect(tbm.usageData.used).toBe(600000); // call was NOT blocked
    const thresholds = tbm.usageData.budgetAlerts.map((a) => a.threshold);
    expect(thresholds).toEqual(expect.arrayContaining([50, 80, 95, 100]));
  });

  it("power_user (Infinity budget) never alerts", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "power_user" });
    await tbm.load();
    await tbm.recordUsage(999999999, "glm-5.3", "direct");
    expect(tbm.usageData.budgetAlerts || []).toHaveLength(0);
  });

  it("alerts survive reload (persisted in usage.json)", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm.load();
    await tbm.recordUsage(410000, "glm-5.3", "direct");
    const tbm2 = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" });
    await tbm2.load();
    expect((tbm2.usageData.budgetAlerts || []).length).toBeGreaterThan(0);
  });
});
