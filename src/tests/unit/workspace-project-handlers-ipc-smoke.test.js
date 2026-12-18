// C785-1: workspace-project-handlers IPC smoke — 8 channels wiring + contract paths.
// deps-object pattern: registerWorkspaceProjectHandlers(ipcMain, deps).
// electron mocked via Module._load patch (house pattern, email-handlers smoke):
// under vitest's plain node env require("electron") yields only the binary path,
// so shell is undefined and openPath would throw into the error path.
const Module = require("module");
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return { shell: { openPath: async () => "" } };
  }
  return __origLoad.apply(this, arguments);
};

const { registerWorkspaceProjectHandlers } = require("../../ipc/workspace-project-handlers.js");
const fs = require("fs");
const path = require("path");
const os = require("os");

function makeHarness() {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "wsproj-"));
  let mem = null; // holder so the lazy getter path can be observed live
  const deps = {
    WORKSPACE_DIR: wsDir,
    DATA_DIR: wsDir,
    getDATA_DIR: () => wsDir,
    memorySystem: null,
    getMemorySystem: () => mem,
    getChatroomRelay: () => null,
    getPath: (key, base) => path.join(base || wsDir, key),
    _yoyLastUsage: { tokens: 123 },
  };
  registerWorkspaceProjectHandlers(ipcMain, deps);
  const call = async (ch, ...args) => handlers.get(ch)(null, ...args);
  return { handlers, deps, call, wsDir };
}

describe("workspace-project-handlers IPC smoke", () => {
  let h;
  beforeEach(() => {
    h = makeHarness();
  });

  it("registers exactly 8 channels", () => {
    const expected = [
      "get-workspace-stats",
      "create-project",
      "list-projects",
      "get-last-usage",
      "file-exists",
      "memory-ready",
      "get-chat-history",
      "clear-chat-history",
    ];
    expect([...h.handlers.keys()].sort()).toEqual(expected.sort());
  });

  it("create-project returns success + slug and creates dirs + notes.md", async () => {
    const r = await h.call("create-project", "My Test Project");
    expect(r.success).toBe(true);
    expect(r.slug).toBe("my-test-project");
    expect(fs.existsSync(r.path)).toBe(true);
    expect(fs.existsSync(path.join(r.path, "notes.md"))).toBe(true);
  });

  it("create-project rejects invalid name", async () => {
    expect((await h.call("create-project", "")).error).toBeDefined();
    expect((await h.call("create-project", null)).error).toBeDefined();
    expect((await h.call("create-project", 123)).error).toBeDefined();
  });

  it("list-projects returns created project with hasNotes", async () => {
    await h.call("create-project", "Alpha One");
    const list = await h.call("list-projects");
    expect(Array.isArray(list)).toBe(true);
    const hit = list.find((p) => p.slug === "alpha-one");
    expect(hit).toBeDefined();
    expect(hit.hasNotes).toBe(true);
  });

  it("list-projects returns [] when dir missing", async () => {
    h.deps.WORKSPACE_DIR = path.join(h.wsDir, "missing");
    const list = await h.call("list-projects");
    expect(list).toEqual([]);
  });

  it("get-last-usage returns usage without nulling", async () => {
    expect(await h.call("get-last-usage")).toEqual({ tokens: 123 });
    expect(await h.call("get-last-usage")).toEqual({ tokens: 123 });
  });

  it("file-exists guards non-string/empty and verifies real files", async () => {
    expect(await h.call("file-exists", "")).toBe(false);
    expect(await h.call("file-exists", "   ")).toBe(false);
    expect(await h.call("file-exists", 42)).toBe(false);
    const f = path.join(h.wsDir, "f.txt");
    fs.writeFileSync(f, "x");
    expect(await h.call("file-exists", f)).toBe(true);
    expect(await h.call("file-exists", path.join(h.wsDir, "nope"))).toBe(false);
  });

  it("memory-ready reflects memorySystem captured at registration", async () => {
    // memory-ready reads the closure const captured when register ran —
    // (the lazy getMemorySystem path belongs to get-workspace-stats, not here)
    expect((await h.call("memory-ready")).hasSystem).toBe(false);
  });

  it("memory-ready reports hasSystem=true when registered with a live system", async () => {
    const h2 = (() => {
      const handlers2 = new Map();
      const ipcMain2 = { handle: (ch, fn) => handlers2.set(ch, fn) };
      const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), "wsproj-"));
      registerWorkspaceProjectHandlers(ipcMain2, {
        ...h.deps,
        WORKSPACE_DIR: ws2,
        memorySystem: { getStats: async () => ({}) },
      });
      return async (ch) => handlers2.get(ch)(null);
    })();
    expect((await h2("memory-ready")).hasSystem).toBe(true);
  });

  it("clear-chat-history resolves without throw", async () => {
    await expect(h.call("clear-chat-history")).resolves.toBeDefined();
  });
});

// restore module loader after suite
afterAll(() => {
  Module._load = __origLoad;
});
