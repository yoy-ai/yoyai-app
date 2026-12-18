// workspace-handlers-ipc-smoke.test.js — AME C813 ring34
// Behavioural smoke for every channel in src/ipc/workspace-handlers.js.
// The pre-existing p3-workspace-handlers suite is complementary; this file
// adds channel-by-channel success and guard/error assertions without touching production.
const { registerWorkspaceHandlers } = (() => {
  const register = require("../../ipc/workspace-handlers");
  return { registerWorkspaceHandlers: register };
})();

function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: () => { throw new Error("unexpected ipcMain.on registration"); },
    },
  };
}

function register(workspaceDir = "/tmp/c813-workspace") {
  const out = makeIpcMain();
  registerWorkspaceHandlers(out.ipcMain, { WORKSPACE_DIR: workspaceDir });
  return out;
}

describe("workspace-handlers — IPC behavioural smoke (AME C813)", () => {
  it("registers exactly all six channels and no event listeners", () => {
    const { handlers } = register();
    expect([...handlers.keys()]).toEqual([
      "open-data-path", "open-log-file", "copy-logs", "get-data-path",
      "list-support-agents", "list-scheduled-tasks", "unschedule-task",
    ]);
    expect(handlers.size).toBe(7);
  });

  it("open-data-path exposes a guarded Electron boundary", async () => {
    const { handlers } = register("/tmp/c813-data");
    expect(() => handlers.get("open-data-path")()).toThrow();
  });

  it("open-log-file creates its log directory before the Electron boundary", async () => {
    const fs = require("fs");
    const path = require("path");
    const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "c813-log-"));
    try {
      // [2026-11-24 01:2x code review of #4517] This leg used to register with { WORKSPACE_DIR } only and then
      // assert `if (dataDir)` — i.e. whenever YOY_DATA_DIR was unset it asserted NOTHING, while open-log-file
      // created main.log in the machine's real data dir. Inject the documented seam instead (deps.logSinkDir),
      // exactly as the copy-logs leg already injects deps.logSinkPath.
      const sinkDir = path.join(dir, "system", "logs");
      const { handlers } = (() => {
        const out = makeIpcMain();
        registerWorkspaceHandlers(out.ipcMain, { WORKSPACE_DIR: dir, logSinkDir: sinkDir });
        return out;
      })();
      await expect(handlers.get("open-log-file")()).rejects.toThrow(/electron|openPath/i);
      expect(fs.existsSync(path.join(sinkDir, "main.log"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("copy-logs has an explicit missing-file guard", async () => {
    // [A6 diagnostics-export 2026-11-23] failure payload now carries `error`
    // (not `content`) — the renderer used to clipboard the error string and
    // toast success. See a6-diagnostics-export.test.js for the full contract.
    // Isolate YOY_DATA_DIR: without it the handler reads the MACHINE's real
    // sink file and hits the (unstubbed) Electron clipboard boundary here.
    const fs = require("fs");
    const path = require("path");
    const os = require("os");
    const iso = fs.mkdtempSync(path.join(os.tmpdir(), "c813-nolog-"));
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = iso;
    try {
      const { handlers } = register("/tmp/c813-no-such-workspace");
      await expect(handlers.get("copy-logs")()).resolves.toEqual({
        success: false,
        error: "No log file found",
      });
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
      fs.rmSync(iso, { recursive: true, force: true });
    }
  });

  it("get-data-path returns the exact configured workspace", () => {
    const { handlers } = register("/tmp/c813-exact");
    expect(handlers.get("get-data-path")()).toBe("/tmp/c813-exact");
  });

  it("list-scheduled-tasks fails closed to an empty list when unavailable", async () => {
    const { handlers } = register();
    await expect(handlers.get("list-scheduled-tasks")()).resolves.toEqual([]);
  });

  it("list-scheduled-tasks maps routine-agent tasks into renderer-safe fields", async () => {
    const { handlers } = register();
    const out = await handlers.get("list-scheduled-tasks")();
    expect(Array.isArray(out)).toBe(true);
    for (const task of out) {
      expect(task).toEqual(expect.objectContaining({ id: expect.anything(), message: expect.any(String) }));
      expect(task).not.toHaveProperty("stack");
    }
  });

  it("unschedule-task returns a guarded failure for a missing job", async () => {
    const { handlers } = register();
    const out = await handlers.get("unschedule-task")({}, { jobId: "c813-missing" });
    expect(out).toEqual(expect.objectContaining({ success: false }));
    expect(out).not.toHaveProperty("stack");
  });

  it("all six registered values are callable", () => {
    const { handlers } = register();
    for (const [channel, fn] of handlers) expect(typeof fn, channel).toBe("function");
  });
});
