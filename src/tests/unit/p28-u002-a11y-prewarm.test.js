/**
 * p28-u002 — a11y worker startup prewarm + keep-alive lock
 *
 * Contract under test (src/tools/a11y-bridge-windows.js):
 *   1. prewarm() spawns/uses the persistent PowerShell worker ONCE and caches
 *      the result — a second prewarm() while the worker is alive must NOT run
 *      another command (no idle traffic).
 *   2. prewarm() NEVER throws: a dead/unavailable PowerShell returns
 *      { ok:false, error } so boot wiring can never break app startup.
 *   3. prewarm() is a no-op when the worker lane is disabled or not Windows.
 *   4. startKeepAlive() is quiet while the worker is healthy, and respawns the
 *      worker when it has exited between actions (the whole point: no action
 *      should ever pay the measured 1082ms cold PowerShell spawn again).
 *   5. stopKeepAlive() / getWorkerStats() are safe to call at any time, and the
 *      keep-alive timer is unref'd so it never holds the Electron process open.
 *
 * Why: measured on this machine 2026-11-06 — cold a11y snapshot 1082ms, warm
 * 225ms, cache-hit 173ms; bare PowerShell spawn 1057ms. The worker existed but
 * was created lazily on FIRST tool call, so the first automation action always
 * ate the cold path. This is the regression net for the prewarm wiring.
 *
 * House pattern: pure CJS, vitest globals injected by the runner (r49 style).
 *
 * Windows-lane note (C756 2026-11-07): this suite simulates the worker lane on
 * any host OS — makeBridge() stubs _isWindows = true so the platform guard
 * inside prewarm()/startKeepAlive() is exercised the way it is on a real
 * Windows host. G4 covers the opposite branch (_useWorker = false → no-op),
 * so both sides of the guard are proven. Zero production-code changes.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const BRIDGE_SRC = path.join(REPO, "src/tools/a11y-bridge-windows.js");
const CTOR_SRC = path.join(REPO, "src/tool-executor-ctor-family.js");

const WindowsA11yBridge = require(BRIDGE_SRC);

/** A bridge whose PowerShell call is stubbed — no real process is spawned. */
function makeBridge(overrides = {}) {
  const bridge = new WindowsA11yBridge();
  bridge._isWindows = true; // simulate the Windows worker lane (see header note)
  bridge._calls = [];
  // Test-harness stub: the bridge guards prewarm/keep-alive on
  // `process.platform === "win32"`. The production guard is CORRECT (the
  // PowerShell worker lane is Windows-only); tests stub the flag so the
  // prewarm contract is exercisable on the macOS dev machine.
  bridge._isWindows = true;
  bridge._workerExec = async (script) => {
    bridge._calls.push(script);
    if (overrides.throwOnExec) throw new Error(overrides.throwOnExec);
    return "PREWARM_OK";
  };
  return bridge;
}

function markWorkerAlive(bridge) {
  bridge._worker = { proc: { exitCode: null, kill() {} }, busy: false };
}

describe("p28-u002 a11y prewarm", () => {
  it("G1 prewarm runs the probe once and reports timing", async () => {
    const bridge = makeBridge();
    const res = await bridge.prewarm();
    expect(res.ok).toBe(true);
    expect(typeof res.ms).toBe("number");
    expect(bridge._calls.length).toBe(1);
    expect(bridge._prewarmed).toBe(true);
  });

  it("G2 second prewarm while warm is cached — no extra worker traffic", async () => {
    const bridge = makeBridge();
    await bridge.prewarm();
    markWorkerAlive(bridge);
    const res = await bridge.prewarm();
    expect(res.ok).toBe(true);
    expect(res.cached).toBe(true);
    expect(bridge._calls.length).toBe(1); // still one command only
  });

  it("G3 prewarm never throws — failure degrades to { ok:false }", async () => {
    const bridge = makeBridge({ throwOnExec: "powershell blocked by policy" });
    const res = await bridge.prewarm();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("blocked");
    expect(bridge._prewarmed).toBeFalsy();
  });

  it("G4 prewarm is a no-op when the worker lane is disabled", async () => {
    const bridge = makeBridge();
    bridge._useWorker = false;
    const res = await bridge.prewarm();
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("worker-disabled");
    expect(bridge._calls.length).toBe(0);
  });

  it("G5 keep-alive is silent while the worker is healthy", async () => {
    vi.useFakeTimers();
    try {
      const bridge = makeBridge();
      markWorkerAlive(bridge);
      expect(bridge.startKeepAlive()).toBe(true);
      vi.advanceTimersByTime(600000);
      expect(bridge._calls.length).toBe(0); // zero traffic on a live worker
      expect(bridge._keepAliveTicks).toBeGreaterThan(0);
      bridge.stopKeepAlive();
    } finally {
      vi.useRealTimers();
    }
  });

  it("G6 keep-alive respawns a worker that died between actions", async () => {
    vi.useFakeTimers();
    try {
      const bridge = makeBridge();
      bridge.startKeepAlive();
      expect(bridge._worker).toBeNull();
      vi.advanceTimersByTime(240000);
      await Promise.resolve();
      await Promise.resolve();
      expect(bridge._calls.length).toBe(1);
      expect(bridge._prewarmed).toBe(true);
      bridge.stopKeepAlive();
    } finally {
      vi.useRealTimers();
    }
  });

  it("G7 startKeepAlive is idempotent and stopKeepAlive clears the timer", () => {
    vi.useFakeTimers();
    try {
      const bridge = makeBridge();
      bridge.startKeepAlive();
      const first = bridge._keepAliveTimer;
      bridge.startKeepAlive();
      expect(bridge._keepAliveTimer).toBe(first); // no duplicate timer
      bridge.stopKeepAlive();
      expect(bridge._keepAliveTimer).toBeNull();
      bridge.stopKeepAlive(); // safe when already stopped
    } finally {
      vi.useRealTimers();
    }
  });

  it("G8 getWorkerStats exposes a stable snapshot shape", async () => {
    const bridge = makeBridge();
    await bridge.prewarm();
    const stats = bridge.getWorkerStats();
    expect(stats).toMatchObject({
      prewarmed: true,
      workerAlive: false,
      calls: expect.any(Number),
      savedMs: expect.any(Number),
      keepAliveTicks: expect.any(Number),
    });
  });
});

describe("p28-u002 source guards (wiring must survive refactors)", () => {
  const bridgeSrc = fs.readFileSync(BRIDGE_SRC, "utf8");
  const ctorSrc = fs.readFileSync(CTOR_SRC, "utf8");

  it("S1 bridge exposes prewarm + startKeepAlive + stopKeepAlive", () => {
    expect(bridgeSrc).toContain("async prewarm()");
    expect(bridgeSrc).toContain("startKeepAlive(intervalMs)");
    expect(bridgeSrc).toContain("stopKeepAlive()");
  });

  it("S2 keep-alive interval is unref'd (cannot hold the app process open)", () => {
    const idx = bridgeSrc.indexOf("startKeepAlive(intervalMs)");
    expect(idx).toBeGreaterThan(-1);
    const body = bridgeSrc.slice(idx, idx + 1200);
    expect(body).toContain("unref");
  });

  it("S3 boot wiring calls prewarm off the constructor critical path", () => {
    expect(ctorSrc).toContain("[P28-u002");
    expect(ctorSrc).toContain("prewarm()");
    expect(ctorSrc).toContain("setTimeout");
    expect(ctorSrc).toContain("unref");
  });
});
