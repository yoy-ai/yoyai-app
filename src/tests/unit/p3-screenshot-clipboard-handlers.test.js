import { describe, it, expect, vi } from "vitest";

const handlerModule = require("../../ipc/screenshot-clipboard-handlers");

function setup(overrides = {}) {
  const handlers = new Map();
  const ipcMain = {
    handle: vi.fn((name, fn) => handlers.set(name, fn)),
  };
  const deps = {
    mainWindow: {},
    DATA_DIR: "/data",
    getDATA_DIR: () => "/data",
    getPath: (kind, root) => `/projects/${root}`,
    checkSecurity: vi.fn(() => true),
    YOY_RELEASE_VERSION: "test-version",
    HQ_CONFIG: { displayName: "test-build", devMode: true },
    ...overrides,
  };
  handlerModule.register(ipcMain, deps);
  return { handlers, deps };
}

describe("P3 screenshot and clipboard IPC handlers", () => {
  it("registers all seven handlers with stable channel names", () => {
    const { handlers } = setup();
    expect([...handlers.keys()]).toEqual([
      "screenshot",
      "take-screenshot",
      "clipboard-read",
      "clipboard-write",
      "select-directory",
      "select-directory-2",
      "get-version",
    ]);
  });

  it("blocks screenshot channels before touching desktop capture when disabled", async () => {
    const { handlers, deps } = setup({ checkSecurity: vi.fn(() => false) });
    expect(await handlers.get("screenshot")()).toEqual(expect.objectContaining({ blocked: true }));
    expect(await handlers.get("take-screenshot")()).toEqual(expect.objectContaining({ blocked: true }));
    expect(deps.checkSecurity).toHaveBeenCalledWith("screenCapture");
  });

  it("returns stable version metadata fields", async () => {
    const { handlers } = setup();
    const result = await handlers.get("get-version")();
    expect(result).toMatchObject({
      version: "test-version",
      build: "test-build",
      devMode: true,
      dataRoot: "/data",
      platform: process.platform,
    });
    expect(Object.keys(result)).toEqual(["version", "electronVersion", "build", "devMode", "dataRoot", "platform"]);
    expect(result.electronVersion).toBe(process.versions.electron);
  });
});
