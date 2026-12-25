/**
 * R04 usage attribution contract — REAL regression tests
 * Context: token-budget-manager.recordUsage silently dropped usage for any
 * requestType not in the hardcoded template ('graduated_summarizer' etc),
 * and the template contained a typo `roal_step` (should be roar_step).
 */
const os = require("os");
const path = require("path");
const fs = require("fs");

describe("R04: usage attribution — no silent swallowing", () => {
  let tmpDataDir;
  let mgr;

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "r04-usage-"));
    const TokenBudgetManager = require("../../billing/token-budget-manager");
    mgr = new TokenBudgetManager({ dataDir: tmpDataDir }); // config OBJECT — string falls back to ./user_memories
  });

  afterEach(() => {
    // Bounded trail: a failed rmSync used to vanish, so a leaked tmp dir left no
    // trace in CI output. One line, capped, in the repo's existing warn format.
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch (e) {
      console.error("  ⚠ r04 tmp cleanup: " + String((e && e.message) || e).slice(0, 200));
    }
  });

  test("unknown requestType (graduated_summarizer) gets its own bucket — not swallowed", async () => {
    await mgr.recordUsage(100, "glm-5.3-flash", "graduated_summarizer");
    expect(mgr.usageData.byRequestType.graduated_summarizer).toBe(100);
    expect(mgr.usageData.used).toBe(100); // total still counted
  });

  test("roar_step template key exists with correct spelling", async () => {
    await mgr.load();
    expect(mgr.usageData.byRequestType.roar_step).toBe(0);
    expect(mgr.usageData.byRequestType.roal_step).toBeUndefined();
  });

  test("legacy roal_step data migrates into roar_step once, on load+record", async () => {
    // simulate legacy on-disk data
    const file = path.join(tmpDataDir, "system", "billing", "usage.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        used: 55,
        byModel: { m: 55 },
        byRequestType: { roal_step: 55, direct: 0 },
      }),
    );
    mgr.usageData = null; // force reload
    await mgr.recordUsage(1, "m", "direct");
    expect(mgr.usageData.byRequestType.roar_step).toBe(55);
    expect(mgr.usageData.byRequestType.roal_step).toBeUndefined();
  });

  test("thread attribution via meta accumulates input/output tokens", async () => {
    await mgr.recordUsage(50, "m", "direct", { threadId: "t1", inputTokens: 30, outputTokens: 20 });
    await mgr.recordUsage(60, "m", "direct", { threadId: "t1", inputTokens: 40, outputTokens: 20 });
    const t = mgr.usageData.byThread.t1;
    expect(t.calls).toBe(2);
    expect(t.inputTokens).toBe(70);
    expect(t.outputTokens).toBe(40);
  });

  test("SOURCE GUARD: no silent-swallow pattern in recordUsage", () => {
    // [2026-12-21 re-anchor] token-budget-manager.js touched (null-tier defer fix in
    // getBudgetByTier); the recordUsage source-guard invariants below are unchanged.
    const src = fs.readFileSync(path.join(__dirname, "../../billing/token-budget-manager.js"), "utf8");
    expect(src).not.toMatch(/byRequestType\[requestType\]\s*!==\s*undefined/);
    expect(src).toMatch(/Auto-create the key instead/);
    expect(src).toMatch(/estCostUsd/);
  });
});
