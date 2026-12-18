// [MISSION-B ROOT FIX 2026-11-13] Re-pinned from the deleted ENGINE_STATE
// machine (OFFLINE/SPAWNING/DEGRADED/ZOMBIE/COOLDOWN) to the ONE owner:
// ChildLifecycle (stopped/starting/ready/busy/stopping/failed).
// The old pins guarded guards that Charles's STEER ordered deleted. The
// invariants that SURVIVE (and are now pinned at the lifecycle level in
// w1116-child-lifecycle.test.js): single transition authority, timeout is
// never evidence, kill requires positive proof, stopping deferred while
// work is in flight. This file now pins the MANAGER's projections of them.
const { WhisperServerManager } = require("../../runtime/whisper-server-manager.js");

function fakeChild() {
  return { exitCode: null, kill: vi.fn(), external: false };
}

describe("Mission B — one owner (ChildLifecycle)", () => {
  it("starts explicitly stopped (lifecycle is the single authority)", () => {
    const m = new WhisperServerManager();
    assert.strictEqual(m.state, "stopped");
    assert.strictEqual(m.getState(), "stopped");
  });

  it("manager projections delegate to the lifecycle (no private engine state)", () => {
    const m = new WhisperServerManager();
    const lc = m.getLifecycle();
    assert.ok(lc, "lifecycle handle must be exposed for tests/telemetry");
    assert.strictEqual(m.state, lc.state);
    assert.strictEqual(m.getState(), lc.state);
    // No ENGINE_STATE/COOLDOWN/DEGRADED machinery may come back:
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "..", "..", "runtime", "whisper-server-manager.js"),
      "utf8",
    );
    assert.ok(!src.includes("ENGINE_STATE"), "ENGINE_STATE machine is deleted (one owner: ChildLifecycle)");
    assert.ok(!src.includes("COOLDOWN"), "spawn-storm cooldown is deleted (single-flight start is the guard)");
    assert.ok(!src.includes("DEGRADED"), "DEGRADED state is deleted (busy = refcount/lifecycle BUSY)");
  });

  it("a probe timeout never reaches any kill path (I1 at manager level)", async () => {
    const m = new WhisperServerManager();
    const child = fakeChild();
    m._probe = vi.fn().mockResolvedValue("timeout");
    // lifecycle in ready with our child handle
    m._lifecycle.state = "ready";
    m._lifecycle.handle = child;
    m._prewarmOpts = { whisperBin: "x", whisperDir: "/tmp", modelPath: "m.bin", threads: 4 };
    await m._tick();
    expect(child.kill).not.toHaveBeenCalled();
    expect(m._lifecycle.state).toBe("ready");
    expect(m._refusals).toBe(0, "a timeout must never accumulate kill evidence");
  });

  it("zombie reclaim requires ECONNREFUSED x2 (positive proof per I2)", async () => {
    const m = new WhisperServerManager();
    const child = fakeChild();
    m._probe = vi.fn().mockResolvedValue("refused");
    m._lifecycle.state = "ready";
    m._lifecycle.handle = child;
    m._prewarmOpts = { whisperBin: "x", whisperDir: "/tmp", modelPath: "m.bin", threads: 4 };
    m._lifecycle._kill = vi.fn().mockResolvedValue(undefined);
    m._lifecycle._spawn = vi.fn().mockResolvedValue({ external: true });
    // First tick: refusal #1 — not yet proof.
    await m._tick();
    expect(m._lifecycle.state).toBe("ready", "one refusal is not proof (listen backlog race)");
    // Second tick: refusal #2 — proof → lifecycle stop("zombie_reclaim").
    await m._tick();
    const reasons = m._lifecycle.history.filter((h) => h.to === "stopping").map((h) => h.why);
    expect(reasons).toContain("zombie_reclaim");
  });

  it("idle shutdown flows through lifecycle stop (never a side-channel kill)", async () => {
    const m = new WhisperServerManager();
    const child = fakeChild();
    m._lifecycle.state = "ready";
    m._lifecycle.handle = child;
    m._lifecycle.refcount = 0;
    // force the idle window elapsed
    m._lifecycle.lastWorkAt = Date.now() - (m._lifecycle.limits.idleShutdownMs + 1000);
    m._probe = vi.fn().mockResolvedValue("ok");
    await m._tick();
    const reasons = m._lifecycle.history.filter((h) => h.to === "stopping").map((h) => h.why);
    expect(reasons).toContain("idle_shutdown");
  });

  it("in-flight work blocks idle shutdown (deferred stop — probe can't kill a batch)", async () => {
    const m = new WhisperServerManager();
    const child = fakeChild();
    m._lifecycle.state = "busy";
    m._lifecycle.refcount = 1; // a transcribe is in flight
    m._lifecycle.handle = child;
    m._lifecycle.lastWorkAt = Date.now() - (m._lifecycle.limits.idleShutdownMs + 1000);
    m._probe = vi.fn().mockResolvedValue("ok");
    await m._tick();
    expect(m._lifecycle.state).not.toBe("stopping");
    expect(m._lifecycle.state).not.toBe("stopped");
  });
});
