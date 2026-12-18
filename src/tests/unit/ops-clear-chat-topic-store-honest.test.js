// OPS scan-success-after-catch — RED-first regression for clear-chat topic-store silent failure
// Row: existing coverage gap (scan-success-after-catch.py, 05:55 fleet check)
//
// ROOT CAUSE (verbatim from src/ipc/memory-session-handlers.js at parent 7be9a2c45):
//   ipcMain.handle("clear-chat") calls
//     try { tm.clearTopicHistory(activeId) } catch (_) { /* topic clear best-effort */ }
//   — the canonical topic store (topics/<id>/history.json + .backup.N copies, the file
//   get-chat-history reads FIRST per D23-F001) refuses or fails, the failure is swallowed,
//   and the handler still answers { success:true, cleared:0 }. The user clicks Clear, gets a
//   success toast, and on reload every message is back — the same "You Own Your AI" lie the
//   AWM reset leg (ops-clear-chat-awm-silent-fail) and factory-reset (#1703) refuse to tell.
//
// FIX UNDER TEST (branch brian/clear-chat-topic-store-honest):
//   surface the topic-store failure as { success:false, topicClearFailed:true, cleared, error }.
//   The sentinel comment "/* topic clear best-effort */" is preserved (pinned by
//   w1110-a60-memory-session-handlers-silent-catch-pins.test.js A60-1) and the file must stay
//   free of empty catch blocks (A60-2 census).
//
// OUT OF SCOPE (deliberately not touched):
//   saveHistory()'s ENOENT after the canonical file is gone is a documented fall-open
//   invariant for the sibling channel clear-chat-history (w1109:125, degraded-trail:233).

const { registerMemorySessionHandlers } = require("../../ipc/memory-session-handlers");
const { makeIpcMap: makeIpcMain } = require("../helpers/ipc-fixture.js");

function makeDeps(overrides = {}) {
  const base = {
    fs: require("node:fs"),
    path: require("node:path"),
    dataDir: "/tmp/yoy-clearchat-test-data",
    DATA_DIR: "/tmp/yoy-clearchat-test-data",
    getPath: () => "/tmp/yoy-clearchat-test-data",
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

function relayWith(clearImpl) {
  return {
    history: [{ role: "user" }, { role: "ai" }],
    saveHistory: () => {},
    _activeTopicId: "topic-1",
    topicManager: {
      getActiveTopicId: () => "topic-1",
      clearTopicHistory: clearImpl,
    },
    memorySystem: { resetActiveWorkingMemory: () => Promise.resolve() },
  };
}

describe("OPS clear-chat: topic-store failure must not report success", () => {
  it("clearTopicHistory throws → {success:false, topicClearFailed:true} (named assertion: topicClearFailed)", async () => {
    const relay = relayWith(() => {
      throw new Error("EACCES: history.json locked");
    });
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result.success).toBe(false);
    expect(result.topicClearFailed).toBe(true);
    expect(String(result.error)).toContain("history.json locked");
  });

  it("clearTopicHistory returns {ok:false,error} → {success:false, topicClearFailed:true}", async () => {
    const relay = relayWith(() => ({ cleared: 0, ok: false, error: "store read-only" }));
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result.success).toBe(false);
    expect(result.topicClearFailed).toBe(true);
    expect(String(result.error)).toContain("store read-only");
  });

  it("happy path unchanged → {success:true, cleared:2}", async () => {
    const relay = relayWith(() => ({ cleared: 2 }));
    const deps = makeDeps({ getChatroomRelay: () => relay });
    const ipcMain = makeIpcMain();
    registerMemorySessionHandlers(ipcMain, deps);
    const result = await ipcMain.handlers.get("clear-chat")({}, {});
    expect(result).toEqual({ success: true, cleared: 2 });
  });
});
