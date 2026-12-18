"use strict";

const { register } = require("../../ipc/update-handlers");

function makeIpc() {
  const handlers = {};
  return {
    handlers,
    handle(name, fn) {
      handlers[name] = fn;
    },
  };
}

function makeUpdater() {
  return {
    downloadCalls: 0,
    quitCalls: 0,
    async downloadUpdate() {
      this.downloadCalls += 1;
    },
    quitAndInstall() {
      this.quitCalls += 1;
    },
  };
}

describe("update-handlers IPC smoke — C811 ring32", () => {
  let ipc;
  let updater;
  let dual;

  beforeEach(() => {
    delete global.__YOY_NOTE_ACTIVITY_AT;
    delete global.__YOY_DESKTOP_AGENT;
    delete global.__YOY_TASK_TRACKER;
    ipc = makeIpc();
    updater = makeUpdater();
    dual = {
      async checkForUpdates() {
        return { source: "github", result: { updateInfo: { version: "9.9.9" } }, fellBack: false };
      },
    };
    register(ipc, { autoUpdater: updater, dualUpdater: dual });
  });

  afterEach(() => {
    delete global.__YOY_NOTE_ACTIVITY_AT;
    delete global.__YOY_DESKTOP_AGENT;
    delete global.__YOY_TASK_TRACKER;
  });

  test.each([
    "opl-get-mcp-configs",
    "check-for-updates",
    "download-update",
    "install-update",
  ])("registers the named channel: %s", (channel) => {
    expect(typeof ipc.handlers[channel]).toBe("function");
  });

  test("opl-get-mcp-configs returns the plugin config object", async () => {
    global.openPluginLayer = { getMcpServerConfigs: () => ({ demo: { enabled: true } }) };
    await expect(ipc.handlers["opl-get-mcp-configs"]()).resolves.toEqual({ demo: { enabled: true } });
    delete global.openPluginLayer;
  });

  test("opl-get-mcp-configs safely returns an empty object when unavailable", async () => {
    delete global.openPluginLayer;
    await expect(ipc.handlers["opl-get-mcp-configs"]()).resolves.toEqual({});
  });

  test("check-for-updates returns the dual-source result", async () => {
    await expect(ipc.handlers["check-for-updates"]()).resolves.toEqual({
      available: true,
      version: "9.9.9",
      source: "github",
      fellBack: false,
      skipped: false,
      reason: "update-found", // #4366: availability derives from a real version; the reason is now part of the shape
    });
  });

  test("check-for-updates preserves fallback source and flag", async () => {
    dual.checkForUpdates = async () => ({
      source: "china-mirror",
      result: { updateInfo: { version: "7.7.7" } },
      fellBack: true,
    });
    await expect(ipc.handlers["check-for-updates"]()).resolves.toEqual({
      available: true,
      version: "7.7.7",
      source: "china-mirror",
      fellBack: true,
      skipped: false,
      reason: "update-found",
    });
  });

  test("check-for-updates converts updater errors into unavailable response", async () => {
    dual.checkForUpdates = async () => {
      throw new Error("network down");
    };
    register(ipc, { autoUpdater: updater, dualUpdater: dual });
    await expect(ipc.handlers["check-for-updates"]()).resolves.toEqual({ available: false, error: "network down" });
  });

  test("check-for-updates reports dev mode when autoUpdater is absent", async () => {
    register(ipc, { autoUpdater: null, dualUpdater: dual });
    await expect(ipc.handlers["check-for-updates"]()).resolves.toEqual({
      available: false,
      message: "Updates not available in dev mode",
    });
  });

  test("download-update invokes the updater and reports success", async () => {
    await expect(ipc.handlers["download-update"]()).resolves.toEqual({ success: true });
    expect(updater.downloadCalls).toBe(1);
  });

  test("download-update converts updater errors into failure response", async () => {
    updater.downloadUpdate = async () => {
      throw new Error("download failed");
    };
    await expect(ipc.handlers["download-update"]()).resolves.toEqual({ success: false, error: "download failed" });
  });

  test("download-update reports failure when updater is absent", async () => {
    register(ipc, { autoUpdater: null, dualUpdater: dual });
    await expect(ipc.handlers["download-update"]()).resolves.toEqual({ success: false });
  });

  test("install-update quits only when no task is busy", () => {
    expect(ipc.handlers["install-update"]()).toEqual({ success: true });
    expect(updater.quitCalls).toBe(1);
  });

  test("install-update refuses when recent tool activity indicates busy state", () => {
    global.__YOY_NOTE_ACTIVITY_AT = Date.now();
    expect(ipc.handlers["install-update"]()).toMatchObject({ success: false, reason: "busy" });
    expect(updater.quitCalls).toBe(0);
  });

  test("install-update refuses when desktop agent status is active", () => {
    global.__YOY_DESKTOP_AGENT = { getStatus: () => ({ active: true }) };
    expect(ipc.handlers["install-update"]()).toMatchObject({ success: false, reason: "busy" });
    expect(updater.quitCalls).toBe(0);
  });

  test("install-update refuses when canonical tracker reports an active task", () => {
    const taskState = require("../../task-state");
    const tracker = taskState.tracker || taskState;
    const id = "c811-update-smoke-task";
    tracker.start(id, "smoke");
    try {
      expect(ipc.handlers["install-update"]()).toMatchObject({ success: false, reason: "busy" });
      expect(updater.quitCalls).toBe(0);
    } finally {
      try {
        tracker.complete(id);
      } catch (_) {
        /* test cleanup */
      }
      if (tracker.getActive && tracker.getActive()) tracker._active = null;
    }
  });

  test("install-update reports no-updater without attempting quit", () => {
    register(ipc, { autoUpdater: null, dualUpdater: dual });
    expect(ipc.handlers["install-update"]()).toEqual({ success: false, reason: "no-updater" });
  });
});
