/**
 * [2026-12-10] The embedder's idle clock starts with every child - and the lesson-backfill kick can wake one.
 *
 * THE DEFECT (measured on two fleet lanes, 2026-12-10): `_touchActivity()` is the ONLY thing that arms the
 * idle spin-down timer, and only embed()/embedBatch()/embedQueries() called it. A child that was started by
 * initialize(), _ensureRunning(), _restartPipeline() or the health check and then never used through one of
 * those three paths had NO timer at all: 0.8 GB private per lane, 9.3 s of CPU every 61 s for 49 minutes,
 * because the 60 s health probe is a REAL inference of the word "health" that keeps the child busy and never
 * re-arms the clock.
 *
 * THE FIX: the lifecycle's spawn option (the one choke point every start passes through) calls
 * `_touchActivity()` once the init handshake has answered, so an unused child dies IDLE after it started and
 * a used one IDLE after its last real embed (unchanged). `ensureRunning` is exported so a caller that is about
 * to embed can wake a spun-down child, and the lesson backfill's kick uses it.
 *
 * HOW: the REAL module runs (local-embedder.js plus the parts file it evals into its own scope) with
 * child_process.fork mocked (a fake child that answers the init handshake and embed, and records kill()) and
 * the embedder lobby mocked (no machine-wide lock, no file I/O). No source-text pins in here: a source pin
 * proves the text, not the behaviour. `YOY_EMBEDDER_IDLE_MS` is stubbed BEFORE each load because the idle
 * constants are read at load time.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const Module = require("module");

const REPO = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(REPO, "src", "memory", "local-embedder.js");
const HOST_SRC = fs.readFileSync(HOST, "utf8");
const realRequire = Module.createRequire(HOST);

/** The machine-wide embedder lobby: acquired at once, released at once, no lock file touched. */
const lobbyStub = {
  waitForEmbedderLobby: async () => ({ ok: true }),
  releaseEmbedderLobby: () => true,
};

// initialize() pre-cleans a nested onnxruntime-web under node_modules when one exists. A unit test must
// never delete anything, so rmSync is a stand-in that throws (the module already catches that and warns).
const guardedFs = {
  ...fs,
  rmSync: () => {
    throw new Error("rmSync is disabled in unit tests");
  },
};

/**
 * Stand-in for the forked ONNX child. Speaks the real protocol (local-embedder-child.js): init answers
 * `{id, ok, data}` and then an unsolicited `ready`; embed/embedBatch answer 1024-D vectors. kill() records
 * the signal and delivers `exit` on a later macrotask, the way the OS does.
 */
class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.connected = true;
    this.killed = false;
    this.exitCode = null;
    this.signalCode = null;
    this.sent = [];
    this.kills = [];
    this.killedAt = null;
  }

  send(msg) {
    if (!this.connected) throw new Error("IPC channel closed");
    this.sent.push(msg);
    const reply = (payload) =>
      queueMicrotask(() => {
        if (this.connected) this.emit("message", payload);
      });
    if (msg.type === "init") {
      reply({ id: msg.id, ok: true, data: { state: "ready" } });
      reply({ id: "ready", ok: true, data: { pid: this.pid } });
    } else if (msg.type === "embed") {
      reply({ id: msg.id, ok: true, data: new Array(1024).fill(0.25) });
    } else if (msg.type === "embedBatch" || msg.type === "embedBatchFast") {
      reply({ id: msg.id, ok: true, data: msg.texts.map(() => new Array(1024).fill(0.25)) });
    } else if (msg.type !== "shutdown") {
      reply({ id: msg.id, ok: false, error: "Unknown message type: " + msg.type });
    }
    return true;
  }

  kill(signal = "SIGTERM") {
    this.kills.push(signal);
    this.killed = true;
    this.killedAt = Date.now();
    // `exit` usually arrives AFTER stop() returned - the path child-lifecycle.onExit calls ownStopLate.
    setImmediate(() => {
      if (this.exitCode !== null || this.signalCode !== null) return;
      this.signalCode = signal;
      this.connected = false;
      this.emit("exit", null, signal);
    });
    return true;
  }

  /** Health probes: a real inference of the word "health", sent straight to the child (not via embed()). */
  probes() {
    return this.sent.filter((m) => m.type === "embed" && m.text === "health").length;
  }
}

/** Every child fork()ed by the module under test, in order. */
const forked = [];

/**
 * Loads the REAL host module the way Node loads a CommonJS file: the source is compiled inside the classic
 * `(function (exports, require, module, __filename, __dirname) {...})` wrapper, so the direct `eval` of
 * local-embedder-parts.js binds its declarations into the module scope exactly as in production. (A plain
 * `import()` under vitest runs the file as an ES module, where that eval cannot leak - measured:
 * "ReferenceError: initialize is not defined".) Only the two process-wide dependencies are substituted:
 * child_process.fork (the fake child) and ./embedder-hygiene (the lobby).
 */
function loadRealEmbedder() {
  const mod = { exports: {} };
  const wrapper = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {\n${HOST_SRC}\n})`,
    {
      filename: HOST,
    },
  );
  wrapper(
    mod.exports,
    (id) => {
      if (id === "child_process") return { fork: () => forkModule() };
      if (id === "./embedder-hygiene") return lobbyStub;
      if (id === "fs") return guardedFs;
      return realRequire(id);
    },
    mod,
    HOST,
    path.dirname(HOST),
  );
  return mod.exports;
}

function forkModule() {
  const child = new FakeChild(4100 + forked.length);
  forked.push(child);
  return child;
}

const CACHE_DIR = "C:\\eic-unit-test-no-model-dir";
const FAST_IDLE_MS = 200;
// The health probe runs every 60 s. A long idle window keeps the child up for the first probe, which is the
// only way a unit test can ask "does a probe that RAN extend life?" without waiting a real minute.
const LONG_IDLE_MS = 70 * 1000;
const FAKE_CLOCK = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"];

/** Let pending macrotasks through (the fake child delivers `exit` on setImmediate, which is never faked). */
const flush = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

const spinDownLines = (logs) => logs.filter((line) => /Idle spin-down . child killed/.test(line));

/** Shared per-test fixture: a fresh fork list, captured console output, the fake clock, an advance() helper. */
function installFixture() {
  const f = { logs: [], advance: null };
  forked.length = 0;
  for (const level of ["log", "warn", "error", "debug"]) {
    vi.spyOn(console, level).mockImplementation((...parts) => {
      f.logs.push(parts.map(String).join(" "));
    });
  }
  vi.useFakeTimers({ toFake: FAKE_CLOCK });
  f.advance = async (ms) => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };
  return f;
}

async function removeFixture(mod, f) {
  mod.shutdown();
  await flush();
  vi.clearAllTimers();
  vi.useRealTimers();
  delete global.localEmbedder;
  vi.restoreAllMocks(); // the console spies of this test (vi.fn() stand-ins are not spies and stay)
}

describe("embedder idle clock - the REAL local-embedder module (fork + lobby mocked), short idle window", () => {
  let mod;
  let f;

  beforeAll(() => {
    vi.stubEnv("YOY_EMBEDDER_IDLE_MS", String(FAST_IDLE_MS));
    vi.stubEnv("YOY_EMBEDDER_DISABLE_IDLE", "");
    mod = loadRealEmbedder();
  });

  beforeEach(() => {
    f = installFixture();
  });

  afterEach(async () => {
    await removeFixture(mod, f);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("T1: initialize() and no embed -> the child is spun down after the idle period", async () => {
    await expect(mod.initialize(CACHE_DIR)).resolves.toEqual({ success: true });
    const child = forked[0];
    expect(forked).toHaveLength(1);
    expect(mod.isReady()).toBe(true);
    expect(f.logs.some((l) => /Initialized successfully/.test(l))).toBe(true);

    await f.advance(FAST_IDLE_MS / 2); // before the deadline: still up, nothing killed
    expect(mod.isReady()).toBe(true);
    expect(child.kills).toHaveLength(0);

    await f.advance(FAST_IDLE_MS + 1000); // the idle timer fires at IDLE + 1000 ms
    expect(spinDownLines(f.logs)).toHaveLength(1);
    expect(mod.isReady()).toBe(false);
    expect(mod.getState()).toBe("stopped");
    expect(child.kills).toHaveLength(1);

    await f.advance(10_000); // past the SIGKILL escalation window: still exactly one kill
    expect(child.kills).toHaveLength(1);
    expect(forked).toHaveLength(1); // spun down means spun down - no respawn
  });

  it("T2: after that spin-down ensureRunning() brings a child back - and unused, it spins down again", async () => {
    await mod.initialize(CACHE_DIR);
    await f.advance(FAST_IDLE_MS + 1000);
    expect(mod.isReady()).toBe(false);
    expect(forked).toHaveLength(1);

    expect(typeof mod.ensureRunning).toBe("function");
    await expect(mod.ensureRunning()).resolves.toBe(true);
    expect(forked).toHaveLength(2); // a NEW child, not a revived handle
    expect(forked[1]).not.toBe(forked[0]);
    expect(mod.isReady()).toBe(true);
    expect(f.logs.some((l) => /Lazy restart on demand/.test(l))).toBe(true);
    expect(spinDownLines(f.logs)).toHaveLength(1);

    await f.advance(FAST_IDLE_MS + 1000); // never used through embed(): dies on its own start clock
    expect(spinDownLines(f.logs)).toHaveLength(2);
    expect(forked[1].kills).toHaveLength(1);
    expect(mod.isReady()).toBe(false);
  });

  describe("T3: the lesson-backfill kick (_waitForEmbedder) wakes a spun-down child", () => {
    /** The real methods live on a prototype mixin (attachSemanticBackfill), so build that shape. */
    function backfillCtx() {
      const { attachSemanticBackfill } = realRequire("../memory-dci-pure/semantic-backfill-methods.js");
      const proto = {};
      attachSemanticBackfill(proto);
      const ctx = Object.create(proto);
      ctx._log = { debug: vi.fn(), warn: vi.fn(), info: vi.fn() };
      return ctx;
    }

    it("T3a: with ensureRunning present the kick calls it exactly ONCE and never touches initialize", async () => {
      let up = false;
      const ensureRunning = vi.fn(async () => {
        up = true;
        return true;
      });
      const initialize = vi.fn(async () => ({ success: true }));
      global.localEmbedder = { isReady: () => up, ensureRunning, initialize };
      const ctx = backfillCtx();

      const waiting = ctx._waitForEmbedder(2000);
      await vi.advanceTimersByTimeAsync(2600); // the whole poll budget, so the answer is final either way
      await expect(waiting).resolves.toBe(true);
      expect(ensureRunning).toHaveBeenCalledTimes(1);
      expect(initialize).toHaveBeenCalledTimes(0);
    });

    it("T3b: with ensureRunning absent it falls back to initialize, exactly ONCE", async () => {
      let up = false;
      const initialize = vi.fn(async () => {
        up = true;
        return { success: true };
      });
      global.localEmbedder = { isReady: () => up, initialize };
      const ctx = backfillCtx();

      const waiting = ctx._waitForEmbedder(2000);
      await vi.advanceTimersByTimeAsync(2600);
      await expect(waiting).resolves.toBe(true);
      expect(initialize).toHaveBeenCalledTimes(1);
    });

    it("T3c: a kick that rejects is logged once on the debug trail and never throws", async () => {
      const ensureRunning = vi.fn(async () => {
        throw new Error("spawn refused");
      });
      const initialize = vi.fn();
      global.localEmbedder = { isReady: () => false, ensureRunning, initialize };
      const ctx = backfillCtx();

      const waiting = ctx._waitForEmbedder(0); // no poll budget: the question is only "what did the kick do"
      await flush();
      await expect(waiting).resolves.toBe(false);
      expect(ensureRunning).toHaveBeenCalledTimes(1);
      expect(initialize).toHaveBeenCalledTimes(0);
      expect(ctx._log.debug).toHaveBeenCalledTimes(1);
      expect(String(ctx._log.debug.mock.calls[0][0])).toMatch(/embedder init kick failed: spawn refused/);
    });

    it("T3d (REAL module): with the child spun down the kick starts a NEW child and the wait resolves true", async () => {
      // Reach the spun-down state through a path that has always existed (a real embed, then idle), so this
      // case asks ONLY the backfill question: once the child is gone, does the kick bring it back?
      // (Every case embeds its own text: a memo hit never reaches the child, so it neither uses nor arms it.)
      await mod.initialize(CACHE_DIR);
      await expect(mod.embed("real work before the backfill kick")).resolves.toHaveLength(1024);
      await f.advance(FAST_IDLE_MS + 1000);
      expect(spinDownLines(f.logs)).toHaveLength(1);
      expect(mod.isReady()).toBe(false);
      expect(forked).toHaveLength(1);

      global.localEmbedder = mod; // what production wires: global.localEmbedder IS the module
      const ctx = backfillCtx();
      const waiting = ctx._waitForEmbedder(3000);
      await f.advance(700); // the first 500 ms readiness poll
      const wokeAChild = forked.length === 2 && forked[1].connected && mod.isReady();
      await f.advance(3000); // let the whole wait finish: on the base commit it polls to the end and gives up
      await expect(waiting).resolves.toBe(true);
      expect(wokeAChild).toBe(true);
      expect(ctx._log.warn).not.toHaveBeenCalled();
    });
  });
});

describe("embedder idle clock - the health probe does not extend life (long idle window)", () => {
  let mod;
  let f;

  beforeAll(() => {
    vi.stubEnv("YOY_EMBEDDER_IDLE_MS", String(LONG_IDLE_MS));
    vi.stubEnv("YOY_EMBEDDER_DISABLE_IDLE", "");
    mod = loadRealEmbedder();
  });

  beforeEach(() => {
    f = installFixture();
  });

  afterEach(async () => {
    await removeFixture(mod, f);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("T4a (guard): a real embed arms the clock; a probe that RAN later does not push the deadline out", async () => {
    await mod.initialize(CACHE_DIR);
    const child = forked[0];
    await expect(mod.embed("real work before the first health probe")).resolves.toHaveLength(1024);
    const armedAt = Date.now();

    await f.advance(60 * 1000); // first health probe
    expect(child.probes()).toBe(1);
    expect(mod.isReady()).toBe(true);
    expect(child.kills).toHaveLength(0);

    await f.advance(LONG_IDLE_MS + 1000 - 60 * 1000 + 50); // the deadline measured from the REAL embed
    expect(spinDownLines(f.logs)).toHaveLength(1);
    expect(child.kills).toHaveLength(1);
    expect(child.killedAt - armedAt).toBeLessThanOrEqual(LONG_IDLE_MS + 1000 + 100);
    expect(mod.isReady()).toBe(false);
  });

  it("T4b: no real embed at all - the probe still runs, and the child still dies on the clock its start armed", async () => {
    await mod.initialize(CACHE_DIR);
    const child = forked[0];

    await f.advance(60 * 1000); // the probe runs on a child that has never done real work
    expect(child.probes()).toBe(1);
    expect(mod.isReady()).toBe(true);
    expect(child.kills).toHaveLength(0);

    await f.advance(LONG_IDLE_MS + 1000 - 60 * 1000 + 50);
    expect(spinDownLines(f.logs)).toHaveLength(1);
    expect(child.kills).toHaveLength(1);
    expect(mod.isReady()).toBe(false);

    await f.advance(60 * 1000); // the next probe must not resurrect it
    expect(forked).toHaveLength(1);
    expect(child.probes()).toBe(1);
    expect(mod.isReady()).toBe(false);
  });
});

describe("embedder idle clock - YOY_EMBEDDER_DISABLE_IDLE=1 stays a complete off switch", () => {
  let mod;
  let f;

  beforeAll(() => {
    vi.stubEnv("YOY_EMBEDDER_IDLE_MS", String(FAST_IDLE_MS));
    vi.stubEnv("YOY_EMBEDDER_DISABLE_IDLE", "1");
    mod = loadRealEmbedder();
  });

  beforeEach(() => {
    f = installFixture();
  });

  afterEach(async () => {
    await removeFixture(mod, f);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("T5 (guard): a started child is never idle-killed while the idle spin-down is disabled", async () => {
    await mod.initialize(CACHE_DIR);
    await f.advance(130 * 1000); // two health probes, far past any idle deadline
    expect(forked[0].probes()).toBe(2);
    expect(forked[0].kills).toHaveLength(0);
    expect(spinDownLines(f.logs)).toHaveLength(0);
    expect(mod.isReady()).toBe(true);
  });
});
