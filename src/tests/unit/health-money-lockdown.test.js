// Money/identity lockdown — regression guard (B3, 2026-09-18)
//
// WHY THIS EXISTS
// The health monitor's hourly poll pings every key with a FREE GET /models call.
// That endpoint answers fine while a key's CHAT quota is exhausted, so before this
// guard `_recordCheckSuccess` revived a quota/billing/auth-dead key to HEALTHY and
// wiped its 6h / 24h cooldown -> the dead key was handed to the next turn and killed
// it mid-task ("agent stops and never responds"). The 2026-09-14 quota cooldown was
// effectively nullified roughly once an hour.
//
// RULES THIS LOCKS IN
//   - a passive ping must NEVER clear a money/identity lockdown
//   - a transient failure type (rate limit / network / server) must still be thawed
//   - explicit user-initiated tests (force) and real chat success (reportSuccess) may
//   - an expired cooldown is probe-able again
//
// If this goes red, do NOT relax the test — find who made a ping able to clear it.
const path = require("path");

const REPO = path.join(__dirname, "../../..");
const { APIHealthMonitor } = require(path.join(REPO, "src/runtime/sdk/api-health-monitor.js"));

const KEYS = [{ provider: "zai", key: "unit-test-key-abcd1234", model: "glm-5.3" }];

function makeMonitor() {
  const hm = new APIHealthMonitor({
    dataDir: "/tmp/b3-unit-" + Date.now() + "-" + Math.random(),
    apiKeys: KEYS,
  });
  hm._pingProvider = async () => ({ success: true }); // connectivity is always fine
  return hm;
}
const kid = (hm) => hm._keyId(KEYS[0]);
const healthOf = (hm) => hm._getOrCreateHealth(KEYS[0]);

describe("B3 — money/identity lockdown cannot be cleared by a free ping", () => {
  it("keeps a quota-dead key DEAD through a passive poll", async () => {
    const hm = makeMonitor();
    hm.reportFailure(kid(hm), Object.assign(new Error("Insufficient balance or no resource package"), { status: 429 }));
    expect(healthOf(hm).status).toBe("dead");
    const res = await hm.checkAll(undefined, {});
    expect(healthOf(hm).status).toBe("dead");
    expect(res[0].skipped).toBe("money-lockdown");
  });

  it("keeps an auth-dead key DEAD through a free ping", async () => {
    const hm = makeMonitor();
    hm.reportFailure(kid(hm), Object.assign(new Error("401 invalid api key provided"), { status: 401 }));
    const res = await hm.checkKey(KEYS[0], {});
    expect(healthOf(hm).status).toBe("dead");
    expect(res.skipped).toBe("money-lockdown");
  });

  it("still thaws a transient (rate-limited) key — no over-locking", async () => {
    const hm = makeMonitor();
    const h = healthOf(hm);
    h.status = "dead";
    h.errorType = "rate_limited";
    h.cooldownUntil = Date.now() + 30 * 60000;
    const res = await hm.checkKey(KEYS[0], {});
    expect(healthOf(hm).status).toBe("healthy");
    expect(res.skipped).toBeUndefined();
  });

  it("lets an explicit user-initiated test (force) clear the lock", async () => {
    const hm = makeMonitor();
    hm.reportFailure(kid(hm), Object.assign(new Error("insufficient quota"), { status: 429 }));
    const res = await hm.checkKey(KEYS[0], { force: true });
    expect(healthOf(hm).status).toBe("healthy");
    expect(res.skipped).toBeUndefined();
  });

  it("lets real chat success (reportSuccess) clear the lock", () => {
    const hm = makeMonitor();
    hm.reportFailure(kid(hm), Object.assign(new Error("insufficient quota"), { status: 429 }));
    hm.reportSuccess(kid(hm));
    expect(healthOf(hm).status).toBe("healthy");
  });

  it("probes again once the cooldown has expired — and only a REAL chat answer lifts it", async () => {
    const hm = makeMonitor();
    hm._probeQuotaRevival = async () => ({ ok: true, latencyMs: 42, status: 200 }); // chat answers
    hm.reportFailure(kid(hm), Object.assign(new Error("insufficient quota"), { status: 429 }));
    healthOf(hm).cooldownUntil = Date.now() - 1000;
    const res = await hm.checkKey(KEYS[0], {});
    expect(healthOf(hm).status).toBe("healthy");
    expect(res.revived).toBe(true);
    expect(healthOf(hm).cooldownUntil).toBeFalsy();
  });

  it("an expired cooldown whose chat probe still says 429 stays DEAD (Boss 2026-12-07)", async () => {
    const hm = makeMonitor();
    hm._probeQuotaRevival = async () => ({
      ok: false,
      stillLocked: true,
      reason: "quota-or-billing (429)",
      status: 429,
    });
    hm.reportFailure(kid(hm), Object.assign(new Error("insufficient quota"), { status: 429 }));
    healthOf(hm).cooldownUntil = Date.now() - 1000;
    healthOf(hm).quotaResetAt = Date.now() - 1000;
    const res = await hm.checkKey(KEYS[0], {});
    expect(healthOf(hm).status).toBe("dead");
    expect(res.stillLocked).toBe(true);
  });
});
