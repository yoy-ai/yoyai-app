// p27-u004 — zombie-listener guard (re-pinned 2026-11-13)
// 2026-11-06 incident: whisper-server PID 43384 lived 84 min while its :8931
// listener was dead. Nothing killed the zombie; every press demoted to CLI.
//
// [MISSION-B ROOT FIX 2026-11-13] The watchdog is now ONE periodic pass
// (_tick) that asks the ChildLifecycle (the single owner). Only POSITIVE
// proof (ECONNREFUSED x2 while we hold the handle) may stop+restart the
// engine — THROUGH the lifecycle, never a side-channel child.kill(). A
// probe TIMEOUT is "busy": the engine is left alone (I1).
const { WhisperServerManager } = require("../../runtime/whisper-server-manager");

const OPTS = { whisperBin: "x", whisperDir: "/tmp", modelPath: "m.bin", threads: 4 };

function fakeChild() {
  return { exitCode: null, kill: vi.fn(), external: false };
}

function armedManager(child, probeResult) {
  const mgr = new WhisperServerManager();
  mgr._prewarmOpts = OPTS;
  mgr._lifecycle.state = "ready";
  mgr._lifecycle.handle = child;
  mgr._lifecycle.refcount = 0;
  mgr._probe = vi.fn().mockResolvedValue(probeResult);
  return mgr;
}

describe("p27-u004 — zombie listener guard (one owner: ChildLifecycle)", () => {
  it("refusal x2 while we hold the handle → lifecycle stop(zombie_reclaim) + re-arm", async () => {
    const child = fakeChild();
    const mgr = armedManager(child, "refused");
    mgr._lifecycle._kill = vi.fn().mockResolvedValue(undefined);
    mgr._lifecycle._spawn = vi.fn().mockResolvedValue({ external: true });
    await mgr._tick(); // refusal #1 — not yet proof
    expect(mgr._lifecycle._kill).not.toHaveBeenCalled();
    await mgr._tick(); // refusal #2 — positive proof
    const stops = mgr._lifecycle.history.filter((h) => h.to === "stopping").map((h) => h.why);
    expect(stops).toContain("zombie_reclaim");
    expect(child.kill).not.toHaveBeenCalled(), "kill goes through the lifecycle's kill(), not child.kill() direct";
    expect(mgr.lastError).toContain("zombie");
  });

  it("a TIMEOUT verdict alone never kills — busy is not dead (R1-R5 regression pin)", async () => {
    const child = fakeChild();
    const mgr = armedManager(child, "timeout");
    await mgr._tick();
    await mgr._tick();
    await mgr._tick();
    expect(mgr._lifecycle.state).toBe("ready", "a timeout is UNKNOWN — never evidence, never a kill");
    expect(mgr._refusals).toBe(0);
  });

  it("does nothing when the port answers (healthy warm server)", async () => {
    const child = fakeChild();
    const mgr = armedManager(child, "ok");
    await mgr._tick();
    expect(mgr._lifecycle.state).toBe("ready");
    expect(mgr._lifecycle.handle).toBe(child);
  });

  it("skips the zombie probe entirely when there are no prewarm opts", async () => {
    const mgr = new WhisperServerManager();
    mgr._probe = vi.fn();
    await mgr._tick();
    expect(mgr._probe).not.toHaveBeenCalled();
  });

  it("never probes an external (reused) server we do not own", async () => {
    const mgr = new WhisperServerManager();
    mgr._prewarmOpts = OPTS;
    mgr._lifecycle.state = "ready";
    mgr._lifecycle.handle = { external: true, port: mgr.port }; // client mode
    mgr._probe = vi.fn().mockResolvedValue("refused");
    await mgr._tick();
    expect(mgr._probe).not.toHaveBeenCalled("client mode: we never kill what we don't own — don't even probe");
  });

  it("re-arms a stopped engine when opts are known (idle-killed earlier)", async () => {
    const mgr = new WhisperServerManager();
    mgr._prewarmOpts = OPTS;
    mgr._lifecycle._spawn = vi.fn().mockResolvedValue({ external: true });
    await mgr._tick();
    expect(mgr._lifecycle._spawn).toHaveBeenCalled();
    expect(mgr._lifecycle.state).toBe("ready");
  });

  it("the tick never throws even when stop/start reject", async () => {
    const child = fakeChild();
    const mgr = armedManager(child, "refused");
    mgr._refusals = 1; // second refusal arrives on this tick → stop path
    mgr._lifecycle._kill = vi.fn().mockRejectedValue(new Error("kill EPERM"));
    mgr._lifecycle._spawn = vi.fn().mockRejectedValue(new Error("spawn EACCES"));
    await expect(mgr._tick()).resolves.toBeUndefined();
  });
});

describe("p27-u004 — watchdog wiring", () => {
  it("startPrewarmWatchdog interval delegates to _tick", () => {
    // [PIN-MIGRATION 2026-11-14] Was pinned to the literal bare swallow
    // `this._tick().catch(() => {})`. The DEBT-1114 single-owner pass routes the
    // rejection into noteSwallowed(site, e); the code is MORE honest than the
    // pin was. Pin the CONTRACT instead of the literal shape: the interval still
    // delegates to _tick, the rejection is still handled through the one sink,
    // and a bare swallow can never come back here.
    const body = WhisperServerManager.prototype.startPrewarmWatchdog.toString();
    expect(body).toContain("this._tick().catch(");
    expect(body).toContain("noteSwallowed(");
    expect(body).not.toContain("catch(() => {})");
  });
});
