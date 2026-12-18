// p26-u001 — warm-server keep-alive regression tests
// The 8h idle-kill used to leave the next press paying a 16.2s cold start
// because nothing re-armed the shared whisper server.
//
// [MISSION-B ROOT FIX 2026-11-13] Re-pinned: the old file pinned the deleted
// debounce stamps (_lastPrewarmAt), the single-flight promise (_prewarming),
// and the _needsRewarm flag — all replaced by ChildLifecycle, where
// start() is idempotent by construction (second call while alive returns
// the handle: the same protection with zero extra state).
const { WhisperServerManager } = require("../../runtime/whisper-server-manager");

const OPTS = { whisperBin: "x", whisperDir: "/tmp", modelPath: "m.bin", threads: 4 };

// [2026-12-06] WhisperServerManager.prewarm() has a hard RAM gate
// (MIN_RAM_FOR_SERVER_BYTES = 15GiB, whisper-server-manager.js:574): on a smaller
// machine it resolves false BEFORE spawning, by design (16.2s cold start beats
// swap-thrash). The 2 prewarm cases below assert the spawn path, so they need a
// machine that passes the gate. The ubuntu-latest CI runner has ~7GB and cannot.
// The existing "low-RAM machines never prewarm" case covers the gate's own side.
const HAS_PREWARM_RAM = require("os").totalmem() >= 15 * 1024 * 1024 * 1024;

describe("p26-u001 — prewarm()", () => {
  let mgr;
  beforeEach(() => {
    mgr = new WhisperServerManager();
  });
  afterEach(() => {
    mgr.stopPrewarmWatchdog();
  });

  it.skipIf(!HAS_PREWARM_RAM)(
    "prewarm is idempotent via lifecycle.start (never spawns two servers at once)",
    async () => {
      let spawnCalls = 0;
      mgr._lifecycle._spawn = vi.fn(async () => {
        spawnCalls += 1;
        return { external: true, port: mgr.port };
      });
      const a = await mgr.prewarm(OPTS);
      const b = await mgr.prewarm(OPTS);
      expect(a).toBe(true);
      expect(b).toBe(true);
      expect(spawnCalls).toBe(1, "second start while alive must be a no-op (single-flight by construction)");
    },
  );

  it.skipIf(!HAS_PREWARM_RAM)("rapid repeat calls do not re-spawn (old debounce contract, now free)", async () => {
    let spawnCalls = 0;
    mgr._lifecycle._spawn = vi.fn(async () => {
      spawnCalls += 1;
      return { external: true, port: mgr.port };
    });
    await mgr.prewarm(OPTS);
    await mgr.prewarm(OPTS);
    await mgr.prewarm(OPTS);
    expect(spawnCalls).toBe(1);
  });

  it("prewarm never throws when the spawn rejects", async () => {
    mgr._lifecycle._spawn = vi.fn(async () => {
      throw new Error("spawn EACCES");
    });
    await expect(mgr.prewarm(OPTS)).resolves.toBe(false);
  });

  it("prewarm without opts resolves false and does not spawn", async () => {
    mgr._lifecycle._spawn = vi.fn();
    expect(await mgr.prewarm(null)).toBe(false);
    expect(mgr._lifecycle._spawn).not.toHaveBeenCalled();
  });

  it("low-RAM machines never prewarm (CLI fallback contract)", async () => {
    const real = require("os").totalmem;
    const os = require("os");
    Object.defineProperty(os, "totalmem", { value: () => 4 * 1024 * 1024 * 1024, configurable: true });
    try {
      mgr._lifecycle._spawn = vi.fn();
      expect(await mgr.prewarm(OPTS)).toBe(false);
      expect(mgr._lifecycle._spawn).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(os, "totalmem", { value: real, configurable: true });
    }
  });
});

describe("p26-u001 — idle re-arm (lifecycle owns the clock)", () => {
  it("idle shutdown is decided by lifecycle.evaluate(), not a manager timer", () => {
    // The old pin asserted the _touchIdleTimer body contained _needsRewarm.
    // That timer is deleted; the ONE clock is the lifecycle.
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "..", "..", "runtime", "whisper-server-manager.js"),
      "utf8",
    );
    expect(src).not.toContain("_touchIdleTimer");
    expect(src).not.toContain("_needsRewarm");
    expect(src).toContain('lc.stop("idle_shutdown")');
  });
});

describe("p26-u001 — watchdog", () => {
  it("startPrewarmWatchdog is idempotent (one timer only)", () => {
    const mgr = new WhisperServerManager();
    mgr.startPrewarmWatchdog(OPTS);
    const first = mgr._ticker;
    mgr.startPrewarmWatchdog(OPTS);
    expect(mgr._ticker).toBe(first);
    mgr.stopPrewarmWatchdog();
    expect(mgr._ticker).toBeNull();
  });

  it("watchdog remembers the resolved spawn options", () => {
    const mgr = new WhisperServerManager();
    mgr.startPrewarmWatchdog(OPTS);
    expect(mgr._prewarmOpts).toEqual(OPTS);
    mgr.stopPrewarmWatchdog();
  });
});

describe("p26-u001 — boot wiring", () => {
  it("the STT boot prewarm starts the watchdog with the resolved opts", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "ipc", "tts-stt-utility-handlers.js"), "utf8");
    expect(src).toContain("startPrewarmWatchdog(_whisperOpts)");
  });
});
