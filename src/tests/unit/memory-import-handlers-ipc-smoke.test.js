// memory-import-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C780 Ring 4)
//
// WHY THIS EXISTS:
// Fresh disk census (2026-11-09 14:30, re-derived from src/ipc, NOT cached):
//   src/ipc/memory-import-handlers.js = 25,448B, 26 ipcMain.handle calls,
//   ZERO registration-contract coverage. `grep -rl memory-import
//   src/tests/unit/*ipc-smoke*.test.js` = 0 files. The only mentions elsewhere
//   are BEHAVIOUR tests (c773 atomic writes, c774b import count, c774 rmw mutex,
//   p3-55 deps wiring) — none of them ever registers the module on an ipcMain
//   and asserts the channel surface. A silent unregister/rename here breaks the
//   whole Memory tab (v3 search, v4 consolidation, KB, AI memory import) with
//   no red test anywhere.
//
// WHAT THIS GUARDS (outside contract only — no internals, no behaviour change):
// 1. module exports register as a function
// 2. registering on a fresh ipcMain wires EXACTLY the 26 known channels, in order
// 3. no unexpected extras (Set equality + size)
// 4. every registered value is a callable function
// 5. registration is deterministic across two fresh ipcMain instances
// 6. registration does not throw on a minimal deps object
// 7. handle-only surface: the module registers NO ipcMain.on listeners
// 8. memory-v3-search delegates to the REAL memorySystem dep (not a no-op)
// 9. memory-v3-search never leaks a dep exception to the renderer (P1 degrade)
// 10. transitional stubs stay HONEST — success:false, never a false success
const { register } = require("../../ipc/memory-import-handlers");

const EXPECTED_CHANNELS = [
  // ---- MEMORY V3 SEARCH ----
  "memory-v3-search",
  "memory-v3-search-chat",
  "memory-v3-recent",
  "memory-v3-external-suggest",
  "memory-v3-external-learn",
  // ---- MEMORY V4 CONSOLIDATION ----
  "memory-v4-summarize-day",
  "memory-v4-weekly-consolidate",
  "memory-v4-cleanup",
  "memory-v4-extractions",
  // ---- TRANSITIONAL MEMORY INDEX ----
  "get-memory-index",
  "save-project-memory",
  // ---- ENHANCED MEMORY v2.1 SMART FEATURES ----
  "inject-smart-context",
  // ---- FULL-TEXT SEARCH ----
  "search-memories",
  // ---- SUMMARIZE ----
  "summarize-memories",
  // ---- TAG CONVERSATION ----
  "tag-conversation",
  // ---- MEMORY V4 CONSOLIDATION STATUS ----
  "consolidation-daily",
  "consolidation-weekly",
  "consolidation-status",
  // ---- KNOWLEDGE BASE ----
  "list-knowledge",
  "save-knowledge",
  // ---- AI MEMORY IMPORT ----
  "import-chatgpt-memory",
  "import-claude-memory",
  "import-gemini-memory",
  "import-grok-memory",
  "import-generic-memory",
  "import-memory-paste",
  "import-openclaw-memory",
];

function makeIpcMain() {
  const handlers = new Map();
  const order = [];
  const onCalls = [];
  return {
    handlers,
    order,
    onCalls,
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`);
      handlers.set(channel, fn);
      order.push(channel);
    },
    on(channel, fn) {
      onCalls.push({ channel, fn });
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

// Minimal deps: registration only destructures
// { mainWindow, DATA_DIR, getPath, memorySystem }. Unknown keys resolve to
// inert stubs so a future dep addition cannot explode at registration time.
function makeDeps(overrides = {}) {
  const base = {
    mainWindow: { webContents: { send: () => {} } },
    DATA_DIR: "/tmp/yoy-smoke-data",
    getPath: () => "/tmp/yoy-smoke-data",
    memorySystem: null,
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

describe("memory-import-handlers — IPC registration contract", () => {
  it("exports register as a function", () => {
    expect(typeof register).toBe("function");
  });

  it("registers exactly the 27 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
    expect(ipcMain.order.length).toBe(27);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, `${channel} should be callable`).toBe("function");
    }
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    register(a, makeDeps());
    register(b, makeDeps());
    expect(a.order).toEqual(b.order);
    expect(new Set(a.handlers.keys())).toEqual(new Set(b.handlers.keys()));
  });

  it("does not throw on a minimal deps object", () => {
    const ipcMain = makeIpcMain();
    expect(() => register(ipcMain, makeDeps())).not.toThrow();
  });

  it("registers a handle-only surface — NO ipcMain.on listeners", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    expect(ipcMain.onCalls).toEqual([]);
  });
});

// ── Minimal BEHAVIOUR + error-contract asserts (C780 ring 4)
// Registration order alone cannot catch a handler that is WIRED BUT DOES NOTHING
// — the E01 class (returning success while doing nothing). These 3 pin the
// outside behaviour of the highest-risk surface: v3 search (every Memory-tab
// read goes through it) and the transitional stubs (which must stay honest).
// No disk writes, no network, no timers, no internals, no behaviour change.
describe("memory-import-handlers — behaviour + error contract", () => {
  it("memory-v3-search delegates to the REAL memorySystem dep and returns its payload", async () => {
    const calls = [];
    const payload = [{ id: "m1", text: "hello" }];
    const deps = makeDeps({
      memorySystem: {
        searchMemories: async (query) => {
          calls.push(query);
          return payload;
        },
      },
    });
    const ipcMain = makeIpcMain();
    register(ipcMain, deps);
    const result = await ipcMain.handlers.get("memory-v3-search")({}, "boss decision");
    expect(calls).toEqual(["boss decision"]);
    expect(result).toBe(payload); // identity, not a copy — proves real delegation
  });

  it("memory-v3-search never leaks a dep exception — degrades to [] (P1 fail-never-blocks)", async () => {
    const deps = makeDeps({
      memorySystem: {
        searchMemories: async () => {
          throw new Error("index corrupted");
        },
      },
    });
    const ipcMain = makeIpcMain();
    register(ipcMain, deps);
    const fn = ipcMain.handlers.get("memory-v3-search");
    await expect(fn({}, "anything")).resolves.toEqual([]);

    // and with NO memorySystem at all it must still resolve, not throw
    const bare = makeIpcMain();
    register(bare, makeDeps({ memorySystem: null }));
    await expect(bare.handlers.get("memory-v3-search")({}, "x")).resolves.toEqual([]);
  });

  it("transitional stubs stay HONEST — success:false, never a false success", async () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());

    const index = await ipcMain.handlers.get("get-memory-index")({});
    expect(index.success).toBe(false);
    expect(index.transitional).toBe(true);

    const save = await ipcMain.handlers.get("save-project-memory")({});
    expect(save.success).toBe(false);
    expect(save.transitional).toBe(true);
    expect(typeof save.error).toBe("string");
    expect(save.error.length).toBeGreaterThan(0);

    // consolidation-status with no memory system must report uninitialized,
    // never a fabricated "everything is fine"
    const status = await ipcMain.handlers.get("consolidation-status")({});
    expect(status).toEqual({ initialized: false });
  });
});
