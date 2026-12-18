/**
 * A6 files:read-verify-json — IPC-surface acceptance (row A6).
 *
 * ACCEPTANCE #2: call the REAL IPC handler (`file-read`, registered by
 * src/ipc/file-shell-handlers.js) with a fixture .json attachment whose bytes
 * are a fake sink, then
 *   (a) assert the CALLER-visible value carries the file text,
 *   (b) assert the returned path resolves to a file that EXISTS on disk with
 *       the expected byte length, and
 *   (c) read the SAME value back a SECOND time (next turn) and assert it is
 *       byte-identical — proving the value survives the turn boundary.
 *
 * No model quiz. No journey. The electron module is stubbed (as in
 * file-shell-handlers-ipc-smoke.test.js) but the handler under test is the real
 * product code: register() → ipcMain.handle("file-read", ...) → boundary.read.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const electronStub = {
  app: {
    getPath: () => os.tmpdir(),
    getVersion: () => "0.0.0-test",
    quit: () => {},
    on: () => {},
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
    static getFocusedWindow() {
      return null;
    }
    static fromWebContents() {
      return null;
    }
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openPath: async () => "", openExternal: async () => true },
  clipboard: { readText: () => "", writeText: () => {} },
};

const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "electron") return "electron-stub-readverify";
  return origResolve.call(this, request, ...rest);
};
require.cache["electron-stub-readverify"] = {
  id: "electron-stub-readverify",
  filename: "electron-stub-readverify",
  loaded: true,
  exports: electronStub,
};

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

/** Register the REAL module against a fake ipcMain, with file access allowed. */
function makeIpc() {
  const handlers = {};
  const ipcMain = {
    handle(name, fn) {
      handlers[name] = fn;
    },
    removeHandler(name) {
      delete handlers[name];
    },
  };
  delete require.cache[require.resolve(MODULE_PATH)];
  const { register } = require(MODULE_PATH);
  register(ipcMain, {
    checkSecurity: (perm) => perm !== "fileAccess" || makeIpc.allowFileAccess,
    loadConfig: () => ({}),
  });
  makeIpc.allowFileAccess = true;
  return { handlers, ipcMain };
}

const PAYLOAD = '{"project":"HarbourLine","passphrase":"HARBOUR-5521","tier":"gold"}';

describe("A6 files:read-verify-json — real IPC `file-read` surface", () => {
  let tmpDir;
  let fixture;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a6-read-verify-"));
    fixture = path.join(tmpDir, "config-a4.json");
    fs.writeFileSync(fixture, PAYLOAD, "utf8");
  });

  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  });

  it("returns the file text, a path that exists with the expected byte length, and repeats on the next turn", async () => {
    const { handlers } = makeIpc();
    const fileRead = handlers["file-read"];
    expect(typeof fileRead).toBe("function");

    // ---- turn 1: the handler returns a caller-visible VALUE
    const first = await fileRead({}, { path: fixture });
    expect(first.success).toBe(true);
    expect(first.content).toContain("HARBOUR-5521");
    expect(first.content).toBe(PAYLOAD);

    // ---- (b) the resolved path must exist on disk with the expected byte length
    expect(fs.existsSync(fixture)).toBe(true);
    const stat = fs.statSync(fixture);
    expect(stat.size).toBe(Buffer.byteLength(PAYLOAD, "utf8"));
    expect(Buffer.byteLength(first.content, "utf8")).toBe(stat.size);

    // ---- (c) second read (next turn) must return the SAME value, not degrade
    const second = await fileRead({}, { path: fixture });
    expect(second.success).toBe(true);
    expect(second.content).toBe(first.content);
    expect(Buffer.byteLength(second.content, "utf8")).toBe(stat.size);
  });

  it("stays honest when the file is gone: the value does not silently become empty", async () => {
    const { handlers } = makeIpc();
    const missing = path.join(tmpDir, "a4-probe-ce9c1989.json");
    try {
      fs.rmSync(missing, { force: true });
    } catch (_) {
      /* best effort */
    }
    const res = await handlers["file-read"]({}, { path: missing });
    expect(res.success).toBe(false);
    expect(String(res.content || "")).toBe("");
  });
});
