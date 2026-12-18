/**
 * W162 — HQ env bypass must hold at the enforcement point.
 *
 * Boss 2026-11-04: HugoDay was walled mid-task even though YOY_BUILD_CONFIG
 * was set on the process. Root cause: the bypass lived only inside
 * account-manager.getTier(); the gate's _tier() fell back to "free" whenever
 * the accountManager wiring was broken/absent, and pro-heartbeat could revoke
 * Pro on an HQ machine from a Stripe "inactive" verdict.
 *
 * CJS + vitest globals (repo convention — vitest cannot be require()d).
 */
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");

function freshGate(tierImpl) {
  delete require.cache[require.resolve(path.join(ROOT, "src/account/entitlement-gate.js"))];
  const { EntitlementGate } = require(path.join(ROOT, "src/account/entitlement-gate.js"));
  return new EntitlementGate({
    accountManager: { getTier: tierImpl },
    mode: "observe",
  });
}

function freshHeartbeat(tier) {
  delete require.cache[require.resolve(path.join(ROOT, "src/account/pro-heartbeat.js"))];
  const { ProHeartbeat } = require(path.join(ROOT, "src/account/pro-heartbeat.js"));
  const account = {
    isLoggedIn: true,
    getTier: () => tier,
    subscription: null,
    profile: { tier },
    updateProfile: async () => {},
    loadSubscription: async () => {},
  };
  const billing = {
    reconcileSubscription: async () => ({ verdict: "inactive", reason: "test_no_subscription" }),
  };
  const hb = new ProHeartbeat({
    account,
    billing,
    logger: { info() {}, warn() {}, debug() {} },
    requiredInactiveChecks: 1,
  });
  return { hb, account };
}

describe("W162 — HQ env bypass at the enforcement point", () => {
  const OLD = process.env.YOY_BUILD_CONFIG;

  afterEach(() => {
    if (OLD === undefined) delete process.env.YOY_BUILD_CONFIG;
    else process.env.YOY_BUILD_CONFIG = OLD;
  });

  it("gate._tier() is 'pro' with env set EVEN IF accountManager is broken", () => {
    process.env.YOY_BUILD_CONFIG = "./build-configs/yoy-hugo.config.json";
    const gate = freshGate(() => {
      throw new Error("wiring broken");
    });
    expect(gate._tier()).toBe("pro");
  });

  it("gate._tier() is 'pro' with env set and NO accountManager at all", () => {
    process.env.YOY_BUILD_CONFIG = "./build-configs/yoy-grace.config.json";
    delete require.cache[require.resolve(path.join(ROOT, "src/account/entitlement-gate.js"))];
    const { EntitlementGate } = require(path.join(ROOT, "src/account/entitlement-gate.js"));
    const gate = new EntitlementGate({ accountManager: null, mode: "observe" });
    expect(gate._tier()).toBe("pro");
  });

  it("heartbeat NEVER downgrades an HQ machine (env set) — streak reset + keep-pro", async () => {
    process.env.YOY_BUILD_CONFIG = "./build-configs/yoy-fay.config.json";
    const { hb } = freshHeartbeat("pro");
    const res = await hb.checkOnce();
    expect(res.action).toBe("hq_env_keep_pro");
    expect(hb._inactiveStreak).toBe(0);
  });

  it("with env unset, free tier resolves normally (legacy behaviour intact)", () => {
    delete process.env.YOY_BUILD_CONFIG;
    const gate = freshGate(() => "free");
    expect(gate._tier()).toBe("free");
  });

  it("packages themselves carry the guards (source-level tripwire)", () => {
    const fs = require("fs");
    const gateSrc = fs.readFileSync(path.join(ROOT, "src/account/entitlement-gate.js"), "utf8");
    // [silent-catch sweep re-anchor 2026-11-09] entitlement-gate.js +9/-3 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    const hbSrc = fs.readFileSync(path.join(ROOT, "src/account/pro-heartbeat.js"), "utf8");
    expect(gateSrc).toMatch(/YOY_BUILD_CONFIG/);
    expect(hbSrc).toMatch(/hq_env_keep_pro/);
  });
});
