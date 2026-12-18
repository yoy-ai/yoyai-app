// Model-scoped lockout + failure persistence — regression guard (B2, 2026-09-18)
//
// WHY THIS EXISTS
// 1) A 404 "model not found" used to count against the KEY: five of them marked a
//    perfectly healthy key DEAD for 30 minutes, and (before P1) the router kept
//    picking it because nothing consulted the monitor. The real problem was a stale
//    model id, not a bad key — the same key works on another model.
// 2) reportFailure() never called _saveState(), so every real-API failure (and every
//    money lock) was forgotten on restart and the dead key was re-picked immediately.
//
// If this goes red, do NOT weaken it — find who let a model error touch key health.
const path = require("path");
const fs = require("fs");

const REPO = path.join(__dirname, "../../..");
const { APIHealthMonitor } = require(path.join(REPO, "src/runtime/sdk/api-health-monitor.js"));

const K = () => [{ provider: "deepseek", key: "unit-key-model-9999", model: "deepseek-v4.1-flash" }];

function makeMonitor(keys) {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "b2-unit-"));
  fs.mkdirSync(path.join(dir, "system"), { recursive: true });
  const hm = new APIHealthMonitor({ dataDir: dir, apiKeys: keys });
  hm._pingProvider = async () => ({ success: true });
  return hm;
}
const model404 = () =>
  Object.assign(
    new Error("The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed deepseek-v4.1-flash"),
    { status: 404 },
  );

describe("B2 — model failures must not freeze a healthy key", () => {
  it("six model-404s leave the key's counters and status untouched", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    const kid = hm._keyId(keys[0]);
    for (let i = 0; i < 6; i++) hm.reportFailure(kid, model404());
    const h = hm._getOrCreateHealth(keys[0]);
    expect(h.status).not.toBe("dead");
    expect(h.consecutiveFails).toBe(0);
    expect(h.failCount).toBe(0);
    expect(h.modelFailCount).toBe(6);
  });

  it("reports the (key, model) pair as cooling down", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    hm.reportFailure(hm._keyId(keys[0]), model404());
    expect(hm.isCoolingDown(keys[0])).toBe(true);
    expect(hm.isModelCoolingDown(keys[0])).toBe(true);
  });

  it("clears the lock instantly when the model id is corrected", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    hm.reportFailure(hm._keyId(keys[0]), model404());
    const fixed = [{ provider: "deepseek", key: "unit-key-model-9999", model: "deepseek-flash" }];
    expect(hm.isCoolingDown(fixed[0])).toBe(false);
  });

  it("clears the model lock on real chat success", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    const kid = hm._keyId(keys[0]);
    hm.reportFailure(kid, model404());
    hm.reportSuccess(kid);
    const h = hm._getOrCreateHealth(keys[0]);
    expect(h.modelDeadUntil).toBeNull();
    expect(hm.isCoolingDown(keys[0])).toBe(false);
  });

  it("still trips DEAD for genuine key-level failures", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    hm.reportFailure(hm._keyId(keys[0]), Object.assign(new Error("401 invalid api key"), { status: 401 }));
    expect(hm._getOrCreateHealth(keys[0]).status).toBe("dead");
    expect(hm.isCoolingDown(keys[0])).toBe(true);
  });

  it("persists the model lock across a restart (B2b)", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    hm.reportFailure(hm._keyId(keys[0]), model404());
    const dataDir = path.dirname(path.dirname(hm._stateFile));
    const fresh = new APIHealthMonitor({ dataDir, apiKeys: keys });
    expect(fresh.isModelCoolingDown(keys[0])).toBe(true);
  });

  it("persists a money-style key failure across a restart (B2b)", () => {
    const keys = K();
    const hm = makeMonitor(keys);
    hm.reportFailure(
      hm._keyId(keys[0]),
      Object.assign(new Error("Insufficient balance or no resource package"), { status: 429 }),
    );
    const dataDir = path.dirname(path.dirname(hm._stateFile));
    const fresh = new APIHealthMonitor({ dataDir, apiKeys: keys });
    expect(fresh.isCoolingDown(keys[0])).toBe(true);
  });
});
