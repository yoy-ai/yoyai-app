// [W1110-A14] Pin: Ollama VRAM idle-watchdog sentinel + settle-once guard.
// Bug: `_lastLocalAIUse` started at 0 → the first tick computed idleMs =
// Date.now() - 0 (~56 years) and force-unloaded every >=10 GB model
// (keep_alive:"0"), even one just loaded. `ollama.trackUse` is the ONLY writer
// of that clock and is emitted from a single preload site, so any boot /
// window-reload path that never fires it hit the "idle since 1970" branch.
// Harness: native require (CJS under test) + in-place stubs on the real
// yoy-app-control exports object + captured interval callback + manual Date.now.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const appCtrl = req("../../yoy-app-control/index.js");
const { registerCliAnyOllamaHandlers } = req("../../ipc/cliany-ollama-handlers.js");

const TICK = 3 * 60 * 1000; // LARGE_MODEL_IDLE_MS
const T0 = 1_800_000_000_000; // frozen wall clock
const BIG = [{ name: "qwen-vl:32b", size_vram: 12e9 }];

let now, tick, onChannels, realSetInterval, clockSpy, calls, origRunning, origCall;
const unloads = () => calls.filter((c) => c[0] === "/api/generate");
const psCalls = () => calls.filter((c) => c[0] === "/api/ps");

function boot() {
  onChannels = {};
  tick = null;
  realSetInterval = global.setInterval;
  global.setInterval = (fn) => {
    tick = fn;
    return { unref() {} };
  };
  try {
    registerCliAnyOllamaHandlers(
      {
        handle: () => {},
        on: (ch, cb) => {
          onChannels[ch] = cb;
        },
      },
      {
        app: { getPath: () => "/tmp/w1110-a14" },
        checkSecurity: () => true,
        dataDir: "/tmp/w1110-a14",
        getDATA_DIR: () => "/tmp/w1110-a14",
      },
    );
  } finally {
    global.setInterval = realSetInterval;
  }
  expect(typeof tick).toBe("function"); // watchdog really registered
}

describe("W1110-A14 ollama VRAM idle watchdog", () => {
  beforeEach(() => {
    now = T0;
    calls = [];
    clockSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    origRunning = appCtrl.isOllamaRunning;
    origCall = appCtrl.callOllama;
    appCtrl.isOllamaRunning = async () => true;
    appCtrl.callOllama = async (endpoint, body) => {
      calls.push([endpoint, body]);
      if (endpoint === "/api/ps") return { data: { models: BIG } };
      return {};
    };
  });
  afterEach(() => {
    appCtrl.isOllamaRunning = origRunning;
    appCtrl.callOllama = origCall;
    clockSpy.mockRestore();
  });

  it("A14-1 first tick does NOT unload a just-loaded model (sentinel is not 1970)", async () => {
    boot();
    now = T0 + TICK;
    await tick();
    expect(psCalls()).toHaveLength(1); // watchdog really ran
    expect(unloads()).toHaveLength(0); // ...and did NOT evict
  });

  it("A14-2 still unloads after a genuine full idle window (guard is not a neuter)", async () => {
    boot();
    now = T0 + TICK;
    await tick();
    expect(unloads()).toHaveLength(0);
    now = T0 + 2 * TICK; // idle > TICK
    await tick();
    expect(unloads()).toHaveLength(1);
    expect(unloads()[0][1]).toMatchObject({ model: "qwen-vl:32b", keep_alive: "0" });
  });

  it("A14-3 ollama.trackUse re-arms the idle clock", async () => {
    boot();
    now = T0 + TICK;
    await tick();
    expect(unloads()).toHaveLength(0);
    now = T0 + TICK + 1000;
    onChannels["ollama.trackUse"](); // user just used local AI
    now = T0 + 2 * TICK; // idle = TICK - 1000 → NOT > TICK
    await tick();
    expect(unloads()).toHaveLength(0);
    now = T0 + 3 * TICK; // idle > TICK
    await tick();
    expect(unloads()).toHaveLength(1);
  });

  it("A14-4 settle-once: an in-flight sweep is never overlapped", async () => {
    let releasePs;
    appCtrl.callOllama = (endpoint) => {
      calls.push([endpoint, null]);
      if (endpoint === "/api/ps")
        return new Promise((res) => {
          releasePs = () => res({ data: { models: [] } });
        });
      return Promise.resolve({});
    };
    boot();
    now = T0 + TICK;
    const sweep1 = tick(); // stuck in flight
    await Promise.resolve();
    const sweep2 = tick(); // must be skipped by the busy guard
    await Promise.resolve();
    expect(psCalls()).toHaveLength(1);
    releasePs();
    await Promise.all([sweep1, sweep2]);
    // next sweep: ps resolves immediately (the earlier stub reassigns releasePs)
    appCtrl.callOllama = async (endpoint) => {
      calls.push([endpoint, null]);
      return endpoint === "/api/ps" ? { data: { models: [] } } : {};
    };
    now = T0 + 2 * TICK;
    await tick(); // busy released → next tick sweeps again
    expect(psCalls()).toHaveLength(2);
  });
});
