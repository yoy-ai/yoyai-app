/**
 * R03-F001 (2026-10-09) — real-call timeout escalation ladder
 *
 * GAP: reportFailure's NETWORK_ERROR branch (David's 9/27 race fix) exempted ALL
 * network failures from counters AND cooldown. A chronically slow provider could
 * time out on a real call and be picked again immediately — every turn burned a
 * full timeout wait. Meanwhile startup PINGS must stay fully exempt (the 9/27
 * incident: cold-network pings marked every key DEAD at boot).
 *
 * FIX UNDER TEST: real-call timeout → HALF_OPEN + escalating cooldown
 * (30s → 120s → 480s → 600s cap). Never DEAD. Success clears the ladder.
 */
const path = require("path");
const SRC = path.join(__dirname, "../../runtime/sdk/api-health-monitor.js");

function makeMonitor() {
  const { APIHealthMonitor } = require(SRC);
  const m = new APIHealthMonitor({ dataDir: "" }, { pollIntervalMs: 999_999 });
  m.start = () => {};
  m._saveState = () => {};
  m._emitChange = () => {};
  return m;
}

function seedKey(m) {
  const key = { provider: "openai", key: "sk-test", name: "test-key" };
  m.config.apiKeys = [key];
  return m._keyId(key);
}

describe("R03-F001 — timeout escalation on REAL calls", () => {
  it("1st timeout: HALF_OPEN + 30s cooldown, NOT dead, counters untouched", () => {
    const m = makeMonitor();
    const id = seedKey(m);
    m.reportFailure(id, { message: "request timeout after 30000ms", code: "ETIMEDOUT" });
    const h = m.getStatus(id);
    expect(h.status).toBe("half_open");
    expect(h.consecutiveTimeouts).toBe(1);
    expect(h.consecutiveFails).toBe(0); // race-design guarantee kept
    const cd = h.cooldownUntil - Date.now();
    expect(cd).toBeGreaterThan(20000);
    expect(cd).toBeLessThanOrEqual(31000);
    expect(h.status).not.toBe("dead");
  });

  it("3 consecutive timeouts escalate to 480s (capped below 600s+)", () => {
    const m = makeMonitor();
    const id = seedKey(m);
    for (let i = 0; i < 3; i++) m.reportFailure(id, { message: "gateway timeout", code: 0 });
    const h = m.getStatus(id);
    expect(h.consecutiveTimeouts).toBe(3);
    const cd = h.cooldownUntil - Date.now();
    expect(cd).toBeGreaterThan(400000); // escalated well past flat 30s
    expect(cd).toBeLessThanOrEqual(610000); // cap honoured
    expect(h.status).toBe("half_open");
    expect(h.status).not.toBe("dead"); // network errors NEVER go DEAD
  });

  it("score is 0 while cooling, 30 after expiry (retry candidate, not zero forever)", () => {
    const m = makeMonitor();
    const key = { provider: "openai", key: "sk-test", name: "test-key" };
    m.config.apiKeys = [key];
    m.reportFailure(m._keyId(key), { message: "timeout" });
    const scored = m.getHealthyKeys([key]);
    expect(scored[0].score).toBe(0); // cooling → router skips
    // simulate cooldown expiry
    const h = m.getStatus(m._keyId(key));
    h.cooldownUntil = Date.now() - 1;
    const scored2 = m.getHealthyKeys([key]);
    expect(scored2[0].score).toBe(30); // HALF_OPEN expired → retry candidate
  });

  it("real success clears the ladder completely", () => {
    const m = makeMonitor();
    const id = seedKey(m);
    for (let i = 0; i < 3; i++) m.reportFailure(id, { message: "timeout" });
    m.reportSuccess(id, 800);
    const h = m.getStatus(id);
    expect(h.consecutiveTimeouts).toBe(0);
    expect(h.status).toBe("healthy");
    expect(h.cooldownUntil).toBeFalsy();
  });

  it("non-timeout network errors (fetch failed) stay fully exempt — 9/27 guarantee intact", () => {
    const m = makeMonitor();
    const id = seedKey(m);
    for (let i = 0; i < 10; i++) m.reportFailure(id, { message: "fetch failed" });
    const h = m.getStatus(id);
    expect(h.consecutiveTimeouts).toBe(0);
    expect(h.status).not.toBe("dead");
    expect(h.cooldownUntil).toBeFalsy(); // no cooldown either
  });
});
