// [guard-drift re-anchor 2026-12-21] src/runtime/sdk/gs-history-compression.js touched by CTX-V3 W3-1 (two-tier safety net: S1 90% Zone-3 trim then S2) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// c773-budget-tier-reconcile.test.js
// [re-anchor 2026-12-21] CTX-V3 (PR #5317): gs-history-compression.js profile-path read (config.context.profile) changed — c773 pin re-verified, internal-spend strings intact.
// C773 (2026-11-12): the triple budget-block root cause chain —
//   1. Persisted usage.json tier ("free", written at cycle creation) was never
//      reconciled with runtime config → a machine with 6 BYO keys stayed gated
//      as free/500K while its real burn was 11.3M tokens.
//   2. relay-core-wiring defaulted "free" while agent.js defaulted "power_user"
//      (split-brain) — resolved by pass-through + self-detection inside TBM.
//   3. graduated_summarizer (internal infrastructure, 63% of the month) was
//      charged to the user's budget → now requestClass "internal".
//   4. Cached prompt tokens billed at full price → now discounted from the
//      gate ledger (meta.cachedTokens).
//   5. monthlyBudget Infinity can't survive JSON round-trip → -1 sentinel.
// Contract: gate decisions read LIVE tier; money history (used/byModel) is
// NEVER reset by reconciliation; observability keeps full tokens.
const { describe, test, expect } = globalThis;

const path = require("path");
const os = require("os");
const fs = require("fs");

const TokenBudgetManager = require("../../billing/token-budget-manager");

const REPO = path.join(__dirname, "../..");

function mkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "c773-"));
}

function seedUsage(dir, overrides = {}) {
  const base = {
    tier: "free",
    cycleStart: "2026-10-31T14:22:29.464Z",
    cycleEnd: "2099-11-30T12:59:59.999Z", // never expires mid-test
    monthlyBudget: 500000,
    used: 11297265,
    byModel: { summarizer: 7117859, "glm-5.3": 1103344 },
    byRequestType: { direct: 3585705, graduated_summarizer: 7117859, engine: 593701 },
    history: [],
  };
  const data = { ...base, ...overrides };
  fs.mkdirSync(path.join(dir, "billing"), { recursive: true });
  // path via canonical map: <dataDir>/system/billing/usage.json
  const { getPath } = require("../../runtime/paths");
  const billingDir = getPath("billing", dir);
  fs.mkdirSync(billingDir, { recursive: true });
  fs.writeFileSync(path.join(billingDir, "usage.json"), JSON.stringify(data, null, 2), "utf-8");
  return data;
}

function writeConfig(dir, cfg) {
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(cfg, null, 2), "utf-8");
}

const BYO_KEYS = [
  { key: "sk-test-abc123", provider: "zai", label: "test" },
  { key: "sk-test-def456", provider: "deepseek", label: "test2" },
];

describe("C773 刀1 — tier reconcile (persisted tier is a cache, not truth)", () => {
  test("BYO keys + stale persisted free/500K → power_user/Infinity, money preserved", async () => {
    const dir = mkDir();
    seedUsage(dir);
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir }); // no explicit tier
    await tbm.load();

    expect(tbm.tier).toBe("power_user");
    expect(tbm.usageData.tier).toBe("power_user");
    expect(tbm.usageData.monthlyBudget).toBe(-1); // Infinity sentinel on disk
    // Money history untouched by reconcile:
    expect(tbm.usageData.used).toBe(11297265);
    expect(tbm.usageData.byModel.summarizer).toBe(7117859);

    // Gate now passes with Infinity budget normalized:
    const downgrade = await tbm.shouldDowngrade("medium");
    expect(downgrade.downgrade).toBe(false);
    const within = await tbm.isWithinBudget(2000);
    expect(within.allowed).toBe(true);
  });

  test("no BYO keys → defers to persisted tier (no flip)", async () => {
    const dir = mkDir();
    seedUsage(dir); // no config.json written

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    expect(tbm.usageData.tier).toBe("free"); // deferred, unchanged
  });

  test("explicit config tier overrides persisted", async () => {
    const dir = mkDir();
    seedUsage(dir);
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_premium" });
    await tbm.load();

    expect(tbm.usageData.tier).toBe("pro_premium");
    expect(tbm.usageData.monthlyBudget).toBe(2000000);
    expect(tbm.usageData.used).toBe(11297265); // never reset
  });

  test("-1 sentinel on disk loads as Infinity", async () => {
    const dir = mkDir();
    seedUsage(dir, { monthlyBudget: -1, tier: "power_user" });
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    expect(tbm.usageData.monthlyBudget).toBe(Infinity);
    const rem = await tbm.getRemainingBudget();
    expect(rem.remaining).toBe(Infinity);
    expect(rem.percentUsed).toBe(0);
  });
});

describe("C773 刀2 — requestClass internal (infrastructure never gates)", () => {
  test("internal spend observed in internalUsed, not charged to used", async () => {
    const dir = mkDir();
    seedUsage(dir, { used: 1000 });
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    await tbm.recordUsage(5000, "summarizer", "graduated_summarizer", { requestClass: "internal" });

    expect(tbm.usageData.used).toBe(1000); // unchanged — internal never gates
    expect(tbm.usageData.internalUsed).toBe(5000);
    expect(tbm.usageData.internalByType.graduated_summarizer).toBe(5000);
    expect(tbm.usageData.byModel.summarizer).toBe(7117859 + 5000); // full observability kept
  });

  test("gate-class spend still charges used", async () => {
    const dir = mkDir();
    seedUsage(dir, { used: 1000 });
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    await tbm.recordUsage(300, "glm-5.3", "direct", {});
    expect(tbm.usageData.used).toBe(1300);
  });
});

describe("C773 刀3 — cached-token discount from gate ledger", () => {
  test("cachedTokens discounted; full tokens kept in byModel", async () => {
    const dir = mkDir();
    seedUsage(dir, { used: 1000 });
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    await tbm.recordUsage(10000, "glm-5.3", "direct", { cachedTokens: 9000 });

    expect(tbm.usageData.used).toBe(2000); // only 1000 fresh billed
    expect(tbm.usageData.cachedTokensSaved).toBe(9000);
    expect(tbm.usageData.byModel["glm-5.3"]).toBe(1103344 + 10000); // observability full (seed 1103344 + 10000)
  });

  test("no meta → full charge (back-compat)", async () => {
    const dir = mkDir();
    seedUsage(dir, { used: 1000 });
    writeConfig(dir, { apiKeys: BYO_KEYS });

    const tbm = new TokenBudgetManager({ dataDir: dir });
    await tbm.load();

    await tbm.recordUsage(300, "glm-5.3", "direct"); // legacy no-meta call
    expect(tbm.usageData.used).toBe(1300);
  });
});

describe("C773 刀4 — call-site wiring", () => {
  test("gs-history-compression marks summarizer spend internal", () => {
    const src = fs.readFileSync(path.join(REPO, "runtime/sdk/gs-history-compression.js"), "utf8");
    expect(src).toContain('requestClass: "internal"');
    expect(src).toContain('"graduated_summarizer"');
  });

  test("token-accounting SDK path passes cachedTokens meta", () => {
    const src = fs.readFileSync(path.join(REPO, "runtime/sdk/token-accounting.js"), "utf8");
    expect(src).toContain("cachedTokens: cached");
  });

  test("legacy relay path extracts provider cached fields + passes meta", () => {
    const src = fs.readFileSync(path.join(REPO, "chatroom/relay-ai-methods.js"), "utf8");
    expect(src).toContain("prompt_tokens_details?.cached_tokens");
    expect(src).toContain("prompt_cache_hit_tokens");
    expect(src).toMatch(/cachedTokens,/);
  });

  test("no literal tier defaults remain in wiring (split-brain eradicated)", () => {
    const wiring = fs.readFileSync(path.join(REPO, "chatroom/relay-core-wiring.js"), "utf8");
    const agent = fs.readFileSync(path.join(REPO, "runtime/sdk/agent.js"), "utf8");
    expect(wiring).not.toMatch(/accountTier \|\| "free"/);
    expect(agent).not.toMatch(/config\?\.tier \|\| "power_user"/);
  });
});
