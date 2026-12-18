// file-utility-handlers-ipc-smoke.test.js — [2026-11-07] P3 smoke gap #5 (Hugo)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (18:45): src/ipc/file-utility-handlers.js = 4 handlers,
//   ZERO coverage. set-api-region / show-item-in-folder / open-with-dialog /
//   download-file. open-with-dialog is a SECURITY surface — it was CVE-fixed
//   (2026-10-28 AME v3) from shell-interpolation to execFile-array. A regression
//   there is a command-injection hole. This smoke pins the OUTSIDE contract.
//
// WHAT THIS GUARDS:
//   1. Register wiring: exactly the 4 known channels
//   2. set-api-region: normalises region (china→china, else→international),
//      persists apiRegion via writeJsonAtomicSync
//   3. set-api-region: error → {success:false, error}
//   4. show-item-in-folder: invalid path → {success:false}; valid → shell call
//   5. open-with-dialog: darwin happy path (open -R) → {success:true}
//   6. open-with-dialog: invalid path → {success:false}
//   7. download-file: no sourcePath → {success:false}; save dialog cancel → cancelled
//   8. download-file: happy path copies file → {success:true, path}

const path = require("path");
const fs = require("fs");
const os = require("os");
const Module = require("module");

const { electronMock, state, mocks } = vi.hoisted(() => {
  const state = {
    setApiRegionCalls: [],
    showItemCalls: [],
    execFileCalls: [],
    execFileResults: [], // per-call err|null (FIFO)
    saveDialogResult: { canceled: false, filePath: "/tmp/saved.txt" },
  };
  const electronMock = {
    shell: {
      showItemInFolder: (p) => {
        state.showItemCalls.push(p);
      },
      openPath: async (p) => {
        state.showItemCalls.push(p);
        return "";
      },
    },
  };
  const mocks = {
    setApiRegion: (r) => {
      state.setApiRegionCalls.push(r);
    },
    // [FIX 2026-11-07 C758] real writeJsonAtomicSync (atomic-write.js:55-57) JSON.stringify's internally —
    // contract changed by P0 double-encode fix (f36387e10): handler now passes an OBJECT, not a pre-stringified
    // string. Mock must mirror the real contract or the raw object hits fs.writeFileSync → TypeError → handler
    // catch → success:false (mock-only red; product code is CORRECT).
    writeJsonAtomicSync: (p, obj, spacing = 2) => {
      if (typeof obj !== "string") obj = JSON.stringify(obj, null, spacing);
      require("fs").writeFileSync(p, obj, "utf8");
    },
    execFile: (file, args, opts, cb) => {
      state.execFileCalls.push({ file, args });
      const err = state.execFileResults.shift() || null;
      cb(err);
    },
  };
  return { electronMock, state, mocks };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronMock;
  if (request === "child_process") return { execFile: mocks.execFile };
  if (request === "../ai/engine") return { setApiRegion: mocks.setApiRegion };
  if (request === "../runtime/util/atomic-write") return { writeJsonAtomicSync: mocks.writeJsonAtomicSync };
  return __origLoad.call(this, request, parent, isMain);
};

const { registerFileUtilityHandlers } = require("../../ipc/file-utility-handlers.js");

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p3-fu-"));
const DATA_DIR = path.join(tmpBase, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const handlers = new Map();
const ipcMainStub = { handle: (ch, fn) => handlers.set(ch, fn) };
const deps = {
  app: { getPath: (k) => path.join(tmpBase, k) },
  dialog: { showSaveDialog: async () => state.saveDialogResult },
  fs,
  path,
  getPath: (k, base) => path.join(base, k),
  DATA_DIR,
  getDATA_DIR: () => DATA_DIR,
  logger: { debug: () => {}, error: () => {}, info: () => {}, warn: () => {} },
};

describe("file-utility-handlers — P3 smoke (gap #5)", () => {
  beforeAll(() => {
    registerFileUtilityHandlers(ipcMainStub, deps);
  });
  beforeEach(() => {
    state.setApiRegionCalls = [];
    state.showItemCalls = [];
    state.execFileCalls = [];
  });

  // 1 ── wiring
  it("wires exactly the 4 known channels", () => {
    const expected = ["set-api-region", "show-item-in-folder", "open-with-dialog", "download-file"].sort();
    expect([...handlers.keys()].sort()).toEqual(expected);
  });

  // 2 ── set-api-region normalisation + persist
  it("set-api-region: china → setApiRegion('china') + persist", async () => {
    const r = await handlers.get("set-api-region")(null, "china");
    expect(r.success).toBe(true);
    expect(state.setApiRegionCalls).toEqual(["china"]);
    const cfgPath = path.join(DATA_DIR, "config");
    expect(fs.existsSync(cfgPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(cfgPath, "utf8")).apiRegion).toBe("china");
  });

  it("set-api-region: non-china → 'international'", async () => {
    const r = await handlers.get("set-api-region")(null, "us");
    expect(r.success).toBe(true);
    expect(state.setApiRegionCalls).toEqual(["international"]);
  });

  // 3 ── show-item-in-folder
  it("show-item-in-folder: invalid path → failure", async () => {
    const r = await handlers.get("show-item-in-folder")(null, null);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Invalid path");
  });

  it("show-item-in-folder: valid path → shell.showItemInFolder", async () => {
    const r = await handlers.get("show-item-in-folder")(null, "/tmp/x");
    expect(r.success).toBe(true);
    expect(state.showItemCalls).toContain("/tmp/x");
  });

  // 4 ── open-with-dialog (darwin happy path)
  // [2026-12-06] file-utility-handlers.js:57 branches on process.platform — only
  // darwin shells out to `open -R`; win32 uses rundll32 and other platforms
  // another launcher. This case pins the DARWIN branch, so it is darwin-only.
  // The other 9 cases are platform-neutral and run everywhere (CI = ubuntu).
  it.skipIf(process.platform !== "darwin")("open-with-dialog: darwin open -R success", async () => {
    state.execFileResults = [null]; // first execFile (open -R) succeeds
    const r = await handlers.get("open-with-dialog")(null, "/tmp/f");
    expect(r.success).toBe(true);
    expect(state.execFileCalls[0]).toEqual({ file: "open", args: ["-R", "/tmp/f"] });
  });

  it("open-with-dialog: invalid path → failure", async () => {
    const r = await handlers.get("open-with-dialog")(null, "");
    expect(r.success).toBe(false);
    expect(r.error).toContain("Invalid path");
  });

  // 5 ── download-file
  it("download-file: no sourcePath → failure", async () => {
    const r = await handlers.get("download-file")(null, {});
    expect(r.success).toBe(false);
    expect(r.error).toContain("No source path");
  });

  it("download-file: save dialog cancel → cancelled", async () => {
    state.saveDialogResult = { canceled: true, filePath: undefined };
    const r = await handlers.get("download-file")(null, { sourcePath: "/tmp/src", filename: "f.txt" });
    expect(r.success).toBe(false);
    expect(r.cancelled).toBe(true);
  });

  it("download-file: happy path copies file", async () => {
    const src = path.join(tmpBase, "src.txt");
    fs.writeFileSync(src, "hello", "utf8");
    state.saveDialogResult = { canceled: false, filePath: path.join(tmpBase, "dst.txt") };
    const r = await handlers.get("download-file")(null, { sourcePath: src, filename: "f.txt" });
    expect(r.success).toBe(true);
    expect(r.path).toBe(path.join(tmpBase, "dst.txt"));
    expect(fs.readFileSync(r.path, "utf8")).toBe("hello");
  });
});
