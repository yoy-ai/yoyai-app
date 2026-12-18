// OPS scan-success-after-catch-remainder-fay — RED-first regression for clear-chat AWM silent failure
// Row: OPS scan-success-after-catch-remainder-fay (Fay, 2026-11-24 ~01:15)
//
// ROOT CAUSE (verbatim from src/ipc/memory-session-handlers.js at base 89b24a7aa):
//   ipcMain.handle("clear-chat") calls
//     Promise.resolve(cr.memorySystem.resetActiveWorkingMemory()).catch(e => logger.debug(...))
//   — a fire-and-forget async reset whose rejection is swallowed at debug level,
//   while the handler still returns { success: true, cleared } to the renderer.
//   The surrounding sync try/catch (line ~216 "AWM reset best-effort") cannot see
//   async rejections. The user clicks Clear, gets a success toast, and the active
//   working memory survives — exactly the "You Own Your AI" lie the factory-reset
//   handler in this same file refuses to tell (lines 150-159, #1703).
//
// FIX UNDER TEST (branch charles/ops-clear-chat-awm-silent-fail):
//   await the AWM reset inside the handler, catch rejections into the real
//   failure envelope: { success:false, error, awmResetFailed:true }.
//   The sentinel comment "/* AWM reset best-effort */" is preserved (pinned by
//   w1110-a60-memory-session-handlers-silent-catch-pins.test.js A60-1) and the
//   file must stay free of empty catch blocks (A60-2 census).

const { registerMemorySessionHandlers } = require("../../ipc/memory-session-handlers");
const { makeIpcMap: makeIpcMain } = require("../helpers/ipc-fixture.js");

function makeDeps(overrides = {}) {
  const base = {
    fs: require("node:fs"),
    path: require("node:path"),
    dataDir: "/tmp/yoy-awm-test-data",
    DATA_DIR: "/tmp/yoy-awm-test-data",
    getPath: () => "/tmp/yoy-awm-test-data",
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

function relayWith(resetImpl) {
  return {
    history: [{ role: "user" }, { role: "ai" }],
    saveHistory: () => {},
    _activeTopicId: "topic-1",
    topicManager: {
      getActiveTopicId: () => "topic-1",
      clearTopicHistory: () => ({ cleared: 2 }),
    },
    memorySystem: { resetActiveWorkingMemory: resetImpl },
  };
}

describe("OPS clear-chat: AWM reset failure must not report success", () => {
  it("rejected AWM reset → {success:false, awmResetFailed:true} (named assertion: awmResetFailed)", async () => {
    const relay = relayWith(() => Promise.reject(new Error("awm store locked")));
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const fn = ipcMain.handlers.get("clear-chat");
    const result = await fn({}, {});
    expect(result.success).toBe(false);
    expect(result.awmResetFailed).toBe(true);
    expect(String(result.error)).toContain("awm store locked");
  });

  it("fulfilled AWM reset → {success:true, cleared:2} (happy path unchanged)", async () => {
    const relay = relayWith(() => Promise.resolve());
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result).toEqual({ success: true, cleared: 2 });
  });

  it("no memorySystem on relay → {success:true, cleared:2} (behaviour unchanged)", async () => {
    const relay = {
      history: [{ role: "user" }],
      saveHistory: () => {},
      _activeTopicId: "topic-1",
      topicManager: { getActiveTopicId: () => "topic-1", clearTopicHistory: () => ({ cleared: 1 }) },
    };
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result).toEqual({ success: true, cleared: 1 });
  });

  it("sync throw inside AWM try-block → {success:false, awmResetFailed:true} (sync path also surfaced)", async () => {
    const relay = relayWith(() => {
      throw new Error("awm sync explode");
    });
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result.success).toBe(false);
    expect(result.awmResetFailed).toBe(true);
    expect(String(result.error)).toContain("awm sync explode");
  });
});
