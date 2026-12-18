// memory-session-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C778 Ring 3)
//
// WHY THIS EXISTS:
// Fresh disk census (2026-11-09 13:40) re-derived from source, NOT cached:
//   src/ipc/memory-session-handlers.js = 11,718B, 17 ipcMain.handle calls, ZERO
//   contract coverage. The only "ref" in tests/ was a COMMENT (line 75 of
//   ipc-critical-smoke.test.js: "// memory-session-handlers dep surface") sitting
//   above a stub table — no handler was ever registered or asserted.
// These are the memory/session/user-facing surface: get-session, clear-session,
// reset-personality, wipe-memory, factory-reset, abort-mission, clear-chat,
// save/load/search/clear/optimize-memory, memory-v3-*, session-status, set-data-path.
// A silent unregister/rename here breaks the entire Memory tab with no red test.
//
// WHAT THIS GUARDS (outside contract only — no internals, no behaviour change):
// 1. module exports registerMemorySessionHandlers as a function
// 2. registering on a fresh ipcMain wires EXACTLY the 17 known channels, in order
// 3. every registered value is a callable function
// 4. registering twice records the same channel set (deterministic re-registration)
// 5. registration does not throw with a minimal deps object
// 6. get-session delegates to the REAL loadMemory dep (not a no-op)     [C779]
// 7. clear-chat actually empties relay history (E01 no-op regression)   [C779]
// 8. reset-personality never leaks a dep exception to the renderer      [C779]
const { registerMemorySessionHandlers } = require("../../ipc/memory-session-handlers");

const EXPECTED_CHANNELS = [
  "get-session",
  "clear-session",
  "reset-personality",
  "wipe-memory",
  "factory-reset",
  "abort-mission",
  "clear-chat",
  "save-memory",
  "load-memory",
  "search-memory",
  "clear-memory",
  "optimize-memory",
  "memory-v3-status",
  "session-status",
  "memory-v3-prompt",
  "memory-v3-save",
  "set-data-path",
];

// [L115 c11efead-pair fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcMap). Local alias keeps call sites.
const { makeIpcMap: makeIpcMain } = require("../helpers/ipc-fixture.js");

// Minimal deps: registration only wires handlers, so any property access at
// registration time must not explode. Unknown keys resolve to inert stubs.
function makeDeps(overrides = {}) {
  const base = {
    fs: require("node:fs"),
    path: require("node:path"),
    dataDir: "/tmp/yoy-smoke-data",
    DATA_DIR: "/tmp/yoy-smoke-data",
    getPath: () => "/tmp/yoy-smoke-data",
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

describe("memory-session-handlers — IPC registration contract", () => {
  it("exports registerMemorySessionHandlers as a function", () => {
    expect(typeof registerMemorySessionHandlers).toBe("function");
  });

  it("registers exactly the 17 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, `${channel} should be callable`).toBe("function");
    }
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    registerMemorySessionHandlers(a, makeDeps());
    registerMemorySessionHandlers(b, makeDeps());
    expect(a.order).toEqual(b.order);
  });

  it("does not throw on a minimal deps object", () => {
    const ipcMain = makeIpcMain();
    expect(() => registerMemorySessionHandlers(ipcMain, makeDeps())).not.toThrow();
  });
});

// ── Minimal BEHAVIOUR + error-contract asserts (C779 ring-3, added on harvest)
// Registration order alone cannot catch a handler that is WIRED BUT DOES NOTHING
// — precisely the E01 clear-chat bug (returned {success:true} while clearing
// nothing). These 3 assert the outside behaviour of the highest-risk handlers.
// No disk writes, no timers, no internals, no behaviour change.
describe("memory-session-handlers — behaviour + error contract", () => {
  it("get-session delegates to the real loadMemory dep and returns its payload", () => {
    const seen = [];
    const payload = [{ role: "user", content: "hi" }];
    const deps = makeDeps({
      loadMemory: (n) => {
        seen.push(n);
        return payload;
      },
    });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = ipcMain.handlers.get("get-session")({}, "sess-1");
    expect(seen).toEqual([50]);
    expect(result).toBe(payload);
  });

  it("clear-chat really empties relay history (regression: E01 no-op returning success)", async () => {
    const relay = {
      history: [{ role: "user" }, { role: "ai" }],
      saveHistory: () => {},
      _activeTopicId: "topic-1",
      topicManager: {
        getActiveTopicId: () => "topic-1",
        clearTopicHistory: () => ({ cleared: 2 }),
      },
    };
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({});
    expect(result).toEqual({ success: true, cleared: 2 });
    expect(relay.history).toEqual([]);
  });

  it("reset-personality never leaks a dep exception — returns {success:false,error}", async () => {
    const deps = makeDeps({
      loadConfig: () => {
        throw new Error("config unreadable");
      },
    });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const fn = ipcMain.handlers.get("reset-personality");
    await expect(fn({})).resolves.toEqual({
      success: false,
      error: "config unreadable",
    });
  });
});
