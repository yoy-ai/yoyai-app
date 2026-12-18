/**
 * hist-boot-no-cap.test.js — Boss blocker regression (2026-11-08)
 *
 * SYMPTOM: "chat history disappears after restart" — the UI showed only a
 * recent slice of the conversation, so older messages looked lost.
 *
 * ROOT CAUSE: get-chat-history hard-capped every return path at slice(-100)
 * while topic:history returned the FULL file. The renderer has two boot paths
 * that race on a mutex (_yoyBootHistoryRendered) — whichever won decided how
 * much history the user saw. Restart => sometimes 100 msgs, sometimes all.
 *
 * This test locks the contract: get-chat-history MUST return the whole on-disk
 * topic history (bounded only by the byte cap in history-cap.js, never by an
 * arbitrary message count).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

vi.setConfig({ testTimeout: 25000 }); // get-chat-history waits up to 8s for relay readiness by design

vi.mock("electron", () => ({ shell: { openPath: vi.fn(), openExternal: vi.fn() } }));

const { registerWorkspaceProjectHandlers } = (() => {
  const mod = require("../../ipc/workspace-project-handlers.js");
  return { registerWorkspaceProjectHandlers: mod.registerWorkspaceProjectHandlers || mod };
})();

function mkMsgs(n) {
  return Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    channel: "ai",
    text: `message ${i}`,
    timestamp: 1700000000000 + i * 1000,
  }));
}

function makeDataDir(msgCount) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-hist-"));
  fs.mkdirSync(path.join(dir, "topics", "home"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "topics", "meta.json"),
    JSON.stringify({ activeTopicId: "home", topics: [{ id: "home", messageCount: msgCount }] }),
  );
  fs.writeFileSync(
    path.join(dir, "topics", "home", "history.json"),
    JSON.stringify({ messages: mkMsgs(msgCount), savedAt: new Date().toISOString() }),
  );
  return dir;
}

function bootHandler(dataDir) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => (handlers[ch] = fn), on: () => {} };
  registerWorkspaceProjectHandlers(ipcMain, {
    WORKSPACE_DIR: path.join(dataDir, "workspace"),
    DATA_DIR: dataDir,
    getDATA_DIR: () => dataDir,
    memorySystem: null,
    getMemorySystem: () => null,
    getChatroomRelay: () => null, // relay not ready yet -> forces disk fallback
    getPath: require("../../runtime/paths").getPath,
  });
  return handlers;
}

describe("boot history must not be message-count capped", () => {
  it("returns ALL 250 on-disk messages (was 100)", async () => {
    const dir = makeDataDir(250);
    const h = bootHandler(dir);
    expect(typeof h["get-chat-history"]).toBe("function");
    const out = await h["get-chat-history"]();
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBe(250);
    expect(out[0].text).toBe("message 0");
    expect(out[249].text).toBe("message 249");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns a long corpus (600) intact — bound is bytes, not count", async () => {
    const dir = makeDataDir(600);
    const h = bootHandler(dir);
    const out = await h["get-chat-history"]();
    expect(out.length).toBe(600);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("no topic file -> empty array, never throws", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-hist-empty-"));
    const h = bootHandler(dir);
    const out = await h["get-chat-history"]();
    expect(out).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
