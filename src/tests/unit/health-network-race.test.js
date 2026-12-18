/**
 * Regression tests — 2026-09-27 (David): "fetch failed" startup race killed ALL keys
 *
 * Incident: at restart, the network stack wasn't ready; every key ping got undici
 * "fetch failed" with NO HTTP status (Number(undefined)=NaN). The classifier gate
 * `code === 0` never matched (NaN !== 0), so errors fell to UNKNOWN, counted via
 * consecutiveFails and reached deadThreshold=5+ → every zai-coding key marked DEAD
 * at the same millisecond. Passive pings could not lift it (money-lock style skip
 * doesn't apply here; recovery check also failed on the cold network). The user's
 * preference 1 & 2 were silently skipped by SmartRouter.
 *
 * Fixes under test:
 *   A) _classifyError: NaN code enters the network-error gate
 *   B) _recordCheckFailure: NETWORK_ERROR never counts toward DEAD
 *   C) reportFailure: same guard for real-call failures
 *   D) startup pings deferred by 8s/12s grace period (source-level guard)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "../../..");
const SRC = path.join(REPO, "src/runtime/sdk/api-health-monitor.js");

function makeMonitor() {
  const { APIHealthMonitor } = require(SRC);
  const m = new APIHealthMonitor(
    { dataDir: "" }, // no persistence
    { pollIntervalMs: 999_999 },
  );
  m.start = () => {}; // never start timers in tests
  return m;
}

describe("FIX A — classifier: statusless 'fetch failed' is NETWORK_ERROR", () => {
  it("classifies plain 'fetch failed' (no status) as network_error", () => {
    const m = makeMonitor();
    const t = m._classifyError("fetch failed", undefined, null);
    expect(t).toBe("network_error");
  });

  it("still classifies coded errors normally (401 auth, 429 quota words)", () => {
    const m = makeMonitor();
    expect(m._classifyError("invalid api key", 401, null)).toBe("auth_invalid");
    expect(m._classifyError("insufficient balance", 402, null)).toBe("quota_exceeded");
    expect(m._classifyError("model not found", 404, null)).toBe("model_not_found");
  });
});

describe("FIX B — ping-path: network failures never kill a key", () => {
  it("10 consecutive network ping failures leave key NOT dead", () => {
    const m = makeMonitor();
    const h = m._newHealth({ provider: "zai-coding", key: "k" });
    for (let i = 0; i < 10; i++) {
      m._recordCheckFailure(h, "network_error", "fetch failed", "Network Error");
    }
    expect(h.status).not.toBe("dead");
    expect(h.consecutiveFails).toBe(0); // never counted
    expect(h.errorType).toBe("network_error"); // surfaced for UI
    expect(h.history.some((e) => e.scope === "network")).toBe(true);
  });

  it("quota ping failures still go DEAD immediately (existing behaviour kept)", () => {
    const m = makeMonitor();
    const h = m._newHealth({ provider: "zai-coding", key: "k" });
    m._recordCheckFailure(h, "quota_exceeded", "exceeded your current quota", "Quota Exceeded");
    expect(h.status).toBe("dead");
  });
});

describe("FIX C — real-call path: reportFailure network guard", () => {
  it("reportFailure('fetch failed') does not count toward dead", async () => {
    const m = makeMonitor();
    m.config = { apiKeys: [{ provider: "zai-coding", key: "abc", model: "glm-5.3" }] };
    const keyId = m._keyId(m.config.apiKeys[0]);
    m._state.set(keyId, m._newHealth(m.config.apiKeys[0]));
    for (let i = 0; i < 10; i++) {
      m.reportFailure(keyId, "fetch failed"); // statusless network error
    }
    const h = m._state.get(keyId);
    expect(h.status).not.toBe("dead");
    expect(h.consecutiveFails).toBe(0);
  });
});

describe("FIX D — startup grace period (source-level guard)", () => {
  it("startup ping waves are deferred via setTimeout, not fired immediately", () => {
    const src = fs.readFileSync(SRC, "utf-8");
    expect(src).toMatch(/after 8s grace/);
    expect(src).toContain("setTimeout(() => {\n        this.checkAll(unchecked)");
    expect(src).toContain("}, 8000)");
    expect(src).toContain("}, 12000)");
    // and the old immediate-fire pattern is gone
    expect(src).not.toMatch(
      /logger\.debug\("\[APIHealthMonitor\] Startup: pinging " \+ unchecked\.length \+ " never-checked key\(s\)"\);\s*\n\s*this\.checkAll\(unchecked\)\.catch/,
    );
  });
});
