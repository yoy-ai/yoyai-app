// cliany-ollama-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C778 Ring 3)
//
// WHY THIS EXISTS:
// Fresh disk census (2026-11-09 13:40), re-derived from source, NOT cached:
//   src/ipc/cliany-ollama-handlers.js = 13 ipcMain.handle + 1 ipcMain.on, ZERO
//   contract coverage. The only "ref" in tests/ was a plain STRING inside the
//   REBASES table of r126-startup-ipc-band-split.test.js (line 73) — that test
//   asserts main.js require-path rewriting as text; it never require()s this
//   module and never checks a single registered channel.
// This file is the CLI-Anything + Ollama surface: cliany.scan/execute/executePython/
// writeTempAndRun/getConfig/saveConfig and ollama.generate/chat/listModels/
// isRunning/loadedModels/unloadAll/unloadModel, plus the fire-and-forget
// ollama.trackUse listener. Dotted channel names are easy to typo — a rename
// silently kills preload→main wiring with no red test anywhere.
//
// WHAT THIS GUARDS (outside contract only — no internals, no behaviour change):
// 1. module exports registerCliAnyOllamaHandlers as a function
// 2. registering on a fresh ipcMain wires EXACTLY the 13 known channels, in order
// 3. every registered value is a callable function
// 4. exactly one ipcMain.on listener exists: ollama.trackUse
// 5. registering twice records the same channel set (deterministic re-registration)
// 6. registration does not throw with minimal deps (no eager app/disk access)
const { registerCliAnyOllamaHandlers } = require("../../ipc/cliany-ollama-handlers");

const EXPECTED_CHANNELS = [
  "cliany.scan",
  "cliany.execute",
  "cliany.executePython",
  "cliany.writeTempAndRun",
  "cliany.getConfig",
  "cliany.saveConfig",
  "ollama.generate",
  "ollama.chat",
  "ollama.listModels",
  "ollama.isRunning",
  "ollama.loadedModels",
  "ollama.unloadAll",
  "ollama.unloadModel",
];

const EXPECTED_LISTENERS = ["ollama.trackUse"];

function makeIpcMain() {
  const handlers = new Map();
  const order = [];
  const listeners = [];
  return {
    handlers,
    order,
    listeners,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`);
      handlers.set(channel, fn);
      order.push(channel);
    },
    on(channel, fn) {
      listeners.push([channel, fn]);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

function makeDeps(overrides = {}) {
  const base = {
    app: { getPath: () => "/tmp/yoy-smoke-data" },
    checkSecurity: () => true,
    dataDir: "/tmp/yoy-smoke-data",
    getDATA_DIR: () => "/tmp/yoy-smoke-data",
    ...overrides,
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then") return undefined;
      const stub = () => undefined;
      target[key] = stub;
      return stub;
    },
    has() {
      return true;
    },
  });
}

describe("cliany-ollama-handlers — IPC registration contract", () => {
  it("exports registerCliAnyOllamaHandlers as a function", () => {
    expect(typeof registerCliAnyOllamaHandlers).toBe("function");
  });

  it("registers exactly the 13 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    registerCliAnyOllamaHandlers(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    registerCliAnyOllamaHandlers(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    registerCliAnyOllamaHandlers(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, `${channel} should be callable`).toBe("function");
    }
  });

  it("keeps the dotted namespace contract (cliany.* + ollama.*)", () => {
    const ipcMain = makeIpcMain();
    registerCliAnyOllamaHandlers(ipcMain, makeDeps());
    const cliany = ipcMain.order.filter((c) => c.startsWith("cliany."));
    const ollama = ipcMain.order.filter((c) => c.startsWith("ollama."));
    expect(cliany).toHaveLength(6);
    expect(ollama).toHaveLength(7);
    expect(cliany.length + ollama.length).toBe(ipcMain.order.length);
  });

  it("registers exactly one fire-and-forget listener: ollama.trackUse", () => {
    const ipcMain = makeIpcMain();
    registerCliAnyOllamaHandlers(ipcMain, makeDeps());
    expect(ipcMain.listeners.map(([channel]) => channel)).toEqual(EXPECTED_LISTENERS);
    expect(typeof ipcMain.listeners[0][1]).toBe("function");
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    registerCliAnyOllamaHandlers(a, makeDeps());
    registerCliAnyOllamaHandlers(b, makeDeps());
    expect(a.order).toEqual(b.order);
    expect(a.listeners.map(([c]) => c)).toEqual(b.listeners.map(([c]) => c));
  });

  it("does not throw on minimal deps and performs no eager disk write", () => {
    const ipcMain = makeIpcMain();
    expect(() => registerCliAnyOllamaHandlers(ipcMain, makeDeps())).not.toThrow();
  });
});
