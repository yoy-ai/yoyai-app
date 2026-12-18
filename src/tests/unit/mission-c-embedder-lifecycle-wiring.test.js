// Mission C — embedder child lifecycle wiring.
//
// These are the three scenarios Charles mandated in MISSION-ACTIVE.md:
//   1. two concurrent spawn callers  -> exactly ONE spawn
//   2. a probe hitting a live batch  -> cannot kill it
//   3. idle spin-down hitting a batch -> deferred until the batch releases
//
// They are written against ChildLifecycle because that object is now the single
// owner of the embedder's process state. The wiring assertions at the bottom
// prove LocalEmbedder actually routes through it (not just that the class works).

const path = require("path");
const fs = require("fs");
const { ChildLifecycle, STATES } = require("../../runtime/child-lifecycle");

const ROOT = path.join(__dirname, "..", "..", "..");
const MAIN_SRC = fs.readFileSync(path.join(ROOT, "src", "memory", "local-embedder.js"), "utf8");
const PARTS_SRC = fs.readFileSync(path.join(ROOT, "src", "memory", "local-embedder-parts.js"), "utf8");
const SRC = MAIN_SRC + "\n" + PARTS_SRC;

function makeLifecycle(overrides = {}) {
  const calls = { spawn: 0, kill: 0 };
  let spawnGate = null;
  const lc = new ChildLifecycle({
    name: "test-embedder",
    spawn: async () => {
      calls.spawn += 1;
      if (spawnGate) await spawnGate;
      return { pid: 1000 + calls.spawn };
    },
    kill: () => {
      calls.kill += 1;
    },
    ...overrides,
  });
  return { lc, calls, setGate: (p) => (spawnGate = p) };
}

describe("Mission C — embedder lifecycle wiring", () => {
  // ── 1. single-flight spawn ────────────────────────────────────────────
  it("two concurrent spawn callers spawn exactly ONCE", async () => {
    const { lc, calls, setGate } = makeLifecycle();
    // Hold the spawn open so both callers are genuinely concurrent.
    let release;
    setGate(new Promise((r) => (release = r)));

    const first = lc.start("demand");
    const second = lc.start("health");
    release();

    const [a, b] = await Promise.all([first, second]);

    expect(calls.spawn).toBe(1); // THE invariant
    expect(a).toBe(b); // both got the same handle
    expect(lc.generation).toBe(1);
    expect(lc.state).toBe(STATES.READY);
  });

  // ── 2. a probe cannot kill live work ──────────────────────────────────
  it("a probe hitting a live batch cannot kill it (stop refuses at refcount>0)", async () => {
    const { lc, calls } = makeLifecycle();
    await lc.start("demand");

    const releaseBatch = lc.acquire("embedBatch");
    expect(releaseBatch).toBeTypeOf("function");
    expect(lc.refcount).toBe(1);
    expect(lc.state).toBe(STATES.BUSY);

    // A health probe asks to stop the child (the old "kill it and restart" path).
    const stopped = await lc.stop("probe_restart");

    expect(stopped).toBe(false); // refused
    expect(calls.kill).toBe(0); // the child was NOT killed
    expect(lc.stopDeferred).toBe(true); // recorded, not executed
    expect(lc.isAlive()).toBe(true);

    releaseBatch("ok");
    // and the deferred stop must not fire either — it only fires on release
    // when a stop was requested; that is the documented deferral contract.
    expect(calls.kill).toBe(1);
  });

  // ── 3. idle spin-down is deferred, never mid-batch ────────────────────
  it("idle spin-down hitting a batch is deferred until the batch releases", async () => {
    const { lc, calls } = makeLifecycle();
    await lc.start("demand");

    const releaseBatch = lc.acquire("embed");
    expect(lc.refcount).toBe(1);

    // idle timer fires while the batch is running
    const stoppedNow = await lc.stop("idle_spindown");
    expect(stoppedNow).toBe(false);
    expect(calls.kill).toBe(0);
    expect(lc.state).toBe(STATES.BUSY); // still working, not killing

    // batch finishes -> the deferred stop proceeds by itself
    releaseBatch("ok");
    await new Promise((r) => setTimeout(r, 0));

    expect(calls.kill).toBe(1);
    expect(lc.state).toBe(STATES.STOPPED);
    expect(lc.refcount).toBe(0);
  });

  // ── exit verdicts ─────────────────────────────────────────────────────
  it("an exit during stop is expected; any other exit is a fault", async () => {
    const { lc } = makeLifecycle();
    await lc.start("demand");
    const gen = lc.generation;

    // exit while READY = fault
    const fault = lc.onExit(gen, { code: 1, signal: null });
    expect(fault).toEqual({ expected: false, ignored: false });
    expect(lc.state).toBe(STATES.FAILED);

    // a stale generation is ignored outright
    const stale = lc.onExit(gen - 1, { code: 0, signal: null });
    expect(stale.ignored).toBe(true);

    // exit during an intentional stop = expected, no alarm
    const { lc: lc2 } = makeLifecycle();
    await lc2.start("demand");
    const gen2 = lc2.generation;
    const stopPromise = lc2.stop("idle_spindown");
    lc2.onExit(gen2, { code: 0, signal: "SIGTERM" }); // child reports as it dies
    await stopPromise;
    expect(lc2.state).toBe(STATES.STOPPED);
    expect(lc2.failReason).toBeNull();
  });

  // ── wiring: LocalEmbedder must actually use the owner ─────────────────
  describe("wiring assertions (the owner is not decorative)", () => {
    it("spawn is injected through ChildLifecycle, and spawn() owns the init handshake", () => {
      expect(SRC).toContain("new ChildLifecycle({");
      expect(SRC).toContain("spawn: async () => {");
      // READY must mean "model loaded", so init is awaited inside spawn
      expect(SRC).toContain('await _sendToChild("init", { cacheDir: _cacheDir }, CHILD_START_TIMEOUT_MS);');
    });

    it("kill is injected and still hard-kills (SIGTERM -> SIGKILL)", () => {
      expect(SRC).toContain("kill: (child) => _killChildHard(child)");
      expect(SRC).toContain("function _killChildHard");
      expect(SRC).toContain('child.kill("SIGKILL")');
    });

    it("every start path goes through lifecycle.start (no bare spawner left)", () => {
      expect(SRC).toContain('_lifecycle.start("boot")');
      expect(SRC).toContain('_lifecycle.start("demand")');
      expect(SRC).toContain('_lifecycle.start("restart")');
      expect(SRC).toContain('_lifecycle.start("health")');
      // the old spawner must be gone
      expect(SRC).not.toContain("_spawnChild();");
      expect(SRC).not.toContain("_sendInit();");
    });

    it("exit is reported to the owner with a generation, not classified locally", () => {
      expect(SRC).toContain("_lifecycle.onExit(childGeneration, { code, signal })");
      // the old exit classifier (string compare on _state) must be gone
      expect(SRC).not.toContain('if (_state === "stopped") {\n        console.log(');
    });

    it("embed work holds a lease so a stop can be deferred", () => {
      expect(SRC).toContain('_lifecycle.acquire("embed")');
      expect(SRC).toContain('_lifecycle.acquire("embedBatch")');
      expect(SRC).toContain('_lifecycle.acquire("probe")');
    });

    it("idle spin-down asks the owner to stop instead of killing directly", () => {
      expect(SRC).toContain('await _lifecycle.stop("idle_spindown")');
    });
  });
});
