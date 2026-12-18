/**
 * P3 IPC smoke — file-operation-handlers (C790 ring 12)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/file-operation-handlers.js and drives the REAL
 * registerFileOperationHandlers(ipcMain, deps) against a fresh in-memory
 * ipcMain.
 *
 * Why this module (fresh C790 census 2026-11-09 18:48, real disk bytes):
 *   src/ipc/file-operation-handlers.js — 4,496B / 5 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. d32-open-file-
 *        launch-guard.test.js names the module but only asserts on its SOURCE
 *        TEXT (readFileSync + string slicing of handler bodies) — it never
 *        require()s the module nor calls registerFileOperationHandlers
 *        (verified: zero register-call hits in that file).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — no
 *        file-operation entry in the 17-entry minHandlers list (verified
 *        against the live test file on disk).
 *   => TRUE-ZERO on all three layers; 5 channels. Competing candidates are
 *   all L3 count-only, not true-zero: window-startup 10ch / topic 8ch /
 *   registry-proactive 7ch / knowledge 4ch / behaviour 2ch. This was the
 *   C788 census runner-up and is the largest remaining three-layer-zero
 *   surface.
 *
 * Blast radius: every renderer file launch / external URL open / download
 * flows through these 5 channels, AND the D32-F001 launch-guard contract
 * (download-and-open must route its written destPath through _isSafePath and
 * refuse BEFORE any fetch/write/launch), AND the _safeFn unicode-safe
 * filename sanitiser (CJK preserved, path separators / Windows-reserved
 * chars stripped), AND the exact error envelopes the renderer matches on.
 *
 * Collaborators: deps param { _isSafePath, _isSafeUrl, BrowserWindow, fs,
 * path } is injected directly; the module's lazy internal requires
 * ("electron", "os") are intercepted via Module._load scoped STRICTLY to
 * requires whose parent is file-operation-handlers.js (house pattern:
 * p3-ipc-zero-coverage-call-smoke). Global fetch is stubbed per-test.
 * No real disk, no network, no spawn, no timers, no electron.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "file-operation-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = ["open-file", "open-external", "download-and-open", "save-data-uri", "download-save-as"];

const FAKE_HOME = "/fake-home";

// ── intercepted collaborators (mutable per test) ─────────────────────────────
let safePathResult = true; // _isSafePath return
const safePathCalls = [];
let safeUrlResult = true; // _isSafeUrl return
const safeUrlCalls = [];

const writes = []; // every fs.writeFileSync: { path, data }
const fsMock = { writeFileSync: (p, data) => writes.push({ path: p, data }) };

let allWindows = []; // BrowserWindow.getAllWindows()
const browserWindowMock = { getAllWindows: () => allWindows };

const openedPaths = []; // shell.openPath: returns "" = success
let openPathResult = "";
const openedExternals = [];
let openExternalErr = null;
let saveDialogResult = { canceled: true, filePath: undefined }; // default: cancel
const saveDialogCalls = [];

const electronMock = {
  shell: {
    openPath: async (p) => {
      openedPaths.push(p);
      return openPathResult;
    },
    openExternal: async (url) => {
      if (openExternalErr) throw openExternalErr;
      openedExternals.push(url);
    },
  },
  dialog: {
    showSaveDialog: async (win, opts) => {
      saveDialogCalls.push({ win, opts });
      return saveDialogResult;
    },
  },
};
const osMock = { homedir: () => FAKE_HOME };

let fetchCalls = [];
let fetchNext = { ok: true, status: 200, body: new ArrayBuffer(8) };
const origFetch = global.fetch;

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("file-operation-handlers.js")) {
    if (request === "electron") return electronMock;
    if (request === "os") return osMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerFileOperationHandlers } = require(MODULE_PATH);

function deps() {
  return {
    _isSafePath: (p) => {
      safePathCalls.push(p);
      return safePathResult;
    },
    _isSafeUrl: (u) => {
      safeUrlCalls.push(u);
      return safeUrlResult;
    },
    BrowserWindow: browserWindowMock,
    fs: fsMock,
    path,
  };
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
  global.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    const f = fetchNext;
    return { ok: f.ok, status: f.status, arrayBuffer: async () => f.body };
  };
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  global.fetch = origFetch;
  Module._load = _origLoad;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});

beforeEach(() => {
  safePathResult = true;
  safePathCalls.length = 0;
  safeUrlResult = true;
  safeUrlCalls.length = 0;
  writes.length = 0;
  allWindows = [];
  openedPaths.length = 0;
  openPathResult = "";
  openedExternals.length = 0;
  openExternalErr = null;
  saveDialogResult = { canceled: true, filePath: undefined };
  saveDialogCalls.length = 0;
  fetchCalls = [];
  fetchNext = { ok: true, status: 200, body: new ArrayBuffer(8) };
});

// ═══════════════ G-tests: registration surface ═══════════════

describe("G: file-operation-handlers registration contract", () => {
  test("G1 registers exactly the 5 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 5)", () => {
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    expect(ipc.handles.length).toBe(5);
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(5);
  });

  test("G3 deterministic across two fresh ipcMain instances", () => {
    const a = makeIpc();
    const b = makeIpc();
    registerFileOperationHandlers(a, deps());
    registerFileOperationHandlers(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.handles.every((h, i) => typeof h.fn === "function" && b.handles[i].fn !== h.fn)).toBe(true);
  });

  test("G4 register() is boot-safe with inert collaborators (no handler fires)", () => {
    const ipc = makeIpc();
    expect(() => registerFileOperationHandlers(ipc, deps())).not.toThrow();
    expect(ipc.handles.length).toBe(5);
    expect(writes).toHaveLength(0); // nothing written at registration time
    expect(fetchCalls).toHaveLength(0);
    expect(openedPaths).toHaveLength(0);
    expect(saveDialogCalls).toHaveLength(0);
  });
});

// ═══════════════ B-tests: behaviour contracts ═══════════════

describe("B: file-operation-handlers behaviour contracts", () => {
  test("B1 open-file containment guard fires BEFORE any launch, with exact error envelope", async () => {
    safePathResult = false; // guard says: unsafe path
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    const res = await call(ipc, "open-file", "/Applications/Calculator.app");
    expect(res).toEqual({ success: false, error: "Invalid path" });
    expect(openedPaths).toHaveLength(0); // guard fired before shell.openPath
    expect(safePathCalls).toEqual(["/Applications/Calculator.app"]); // the guard really saw the path
  });

  test("B2 open-file maps the shell.openPath result code to the success envelope", async () => {
    safePathResult = true;
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    // openPath returns "" on success, an error string on failure (Electron contract)
    openPathResult = "";
    await expect(call(ipc, "open-file", "/fake-home/ok.txt")).resolves.toEqual({ success: true, error: null });
    openPathResult = "failed to open";
    await expect(call(ipc, "open-file", "/fake-home/ok.txt")).resolves.toEqual({
      success: false,
      error: "failed to open",
    });
    expect(openedPaths).toEqual(["/fake-home/ok.txt", "/fake-home/ok.txt"]);
  });

  test("B3 open-external scheme guard: non-http(s) refused BEFORE openExternal, exact envelope", async () => {
    safeUrlResult = false;
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    const res = await call(ipc, "open-external", "file:///etc/passwd");
    expect(res).toEqual({ success: false, error: "Only https/http URLs allowed" });
    expect(openedExternals).toHaveLength(0);
    expect(safeUrlCalls).toEqual(["file:///etc/passwd"]);
    // happy path: allowed URL is handed to the OS exactly once
    safeUrlResult = true;
    await expect(call(ipc, "open-external", "https://yoy.ai")).resolves.toEqual({ success: true });
    expect(openedExternals).toEqual(["https://yoy.ai"]);
  });

  test("B4 D32-F001 launch-guard: download-and-open refuses an unsafe destPath BEFORE fetch/write/launch", async () => {
    // URL passes the scheme guard, but the sanitised destPath must ALSO pass
    // the same containment guard "open-file" uses. ".command" written into
    // ~/Downloads and then LAUNCHED was the D32-F001 program-execution hole.
    safeUrlResult = true;
    safePathResult = false; // containment guard refuses ~/Downloads/x.command
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    const res = await call(ipc, "download-and-open", { url: "https://evil.example/x", filename: "x.command" });
    expect(res).toEqual({ success: false, error: "Refusing to open: unsafe file path or type" });
    // the refusal must happen BEFORE any I/O side effect
    expect(fetchCalls).toHaveLength(0); // no network
    expect(writes).toHaveLength(0); // no disk write
    expect(openedPaths).toHaveLength(0); // no launch
    // the guard really evaluated the written destPath, not the raw filename
    expect(safePathCalls).toEqual([path.join(FAKE_HOME, "Downloads", "x.command")]);
  });

  test("B5 download-and-open happy path: sanitised name written under ~/Downloads then launched once", async () => {
    safeUrlResult = true;
    safePathResult = true;
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    const res = await call(ipc, "download-and-open", { url: "https://yoy.ai/a:b/c.bin", filename: "a:b/c.bin" });
    expect(res).toEqual({ success: true, path: path.join(FAKE_HOME, "Downloads", "abc.bin") });
    expect(fetchCalls.map((f) => f.url)).toEqual(["https://yoy.ai/a:b/c.bin"]);
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe(path.join(FAKE_HOME, "Downloads", "abc.bin")); // separators/colon stripped
    expect(openedPaths).toEqual([path.join(FAKE_HOME, "Downloads", "abc.bin")]);
  });

  test("B6 download-and-open HTTP failure envelope: non-ok response => no write, no launch", async () => {
    safeUrlResult = true;
    safePathResult = true;
    fetchNext = { ok: false, status: 404, body: new ArrayBuffer(0) };
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    const res = await call(ipc, "download-and-open", { url: "https://yoy.ai/gone.bin", filename: "gone.bin" });
    expect(res).toEqual({ success: false, error: "HTTP 404" });
    expect(writes).toHaveLength(0);
    expect(openedPaths).toHaveLength(0);
  });

  test("B7 save-data-uri prefix guard + unicode-safe sanitiser + traversal collapse", async () => {
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    // prefix guard fires before any write
    await expect(call(ipc, "save-data-uri", { dataUri: "https://not-a-data.uri", filename: "x.bin" })).resolves.toEqual(
      { success: false, error: "Invalid data URI" },
    );
    expect(writes).toHaveLength(0);
    // happy path: CJK filename is preserved (unicode-safe contract)
    await expect(
      call(ipc, "save-data-uri", { dataUri: "data:application/pdf;base64,QUJD", filename: "報告 最終.pdf" }),
    ).resolves.toEqual({ success: true, path: path.join(FAKE_HOME, "Downloads", "報告 最終.pdf") });
    // traversal attempt: separators stripped — no ".." path SEGMENT survives
    await call(ipc, "save-data-uri", { dataUri: "data:text/plain;base64,QUJD", filename: "../../etc/passwd" });
    const trav = writes[writes.length - 1].path;
    expect(trav.startsWith(path.join(FAKE_HOME, "Downloads"))).toBe(true);
    expect(trav.split(path.sep)).not.toContain("..");
    expect(writes).toHaveLength(2);
  });

  test("B8 download-save-as: cancel envelope without I/O; accept writes to the chosen path only", async () => {
    safeUrlResult = true;
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    // dialog canceled => { success:false, canceled:true }, zero network/disk
    saveDialogResult = { canceled: true, filePath: undefined };
    await expect(call(ipc, "download-save-as", { url: "https://yoy.ai/x.bin", filename: "x.bin" })).resolves.toEqual({
      success: false,
      canceled: true,
    });
    expect(fetchCalls).toHaveLength(0);
    expect(writes).toHaveLength(0);
    // dialog accepted => bytes fetched once and written exactly to filePath
    saveDialogResult = { canceled: false, filePath: "/fake-home/Downloads/chosen.bin" };
    await expect(call(ipc, "download-save-as", { url: "https://yoy.ai/x.bin", filename: "x.bin" })).resolves.toEqual({
      success: true,
      path: "/fake-home/Downloads/chosen.bin",
    });
    expect(fetchCalls).toHaveLength(1);
    expect(writes).toEqual([{ path: "/fake-home/Downloads/chosen.bin", data: Buffer.from(new ArrayBuffer(8)) }]);
    expect(saveDialogCalls[0].opts.buttonLabel).toBe("Save"); // dialog contract preserved
  });

  test("B9 handler exceptions never reject — they resolve as error envelopes (renderer contract)", async () => {
    const ipc = makeIpc();
    registerFileOperationHandlers(ipc, deps());
    openExternalErr = new Error("no default browser"); // openExternal throws
    await expect(call(ipc, "open-external", "https://yoy.ai")).resolves.toEqual({
      success: false,
      error: "no default browser",
    });
    safePathResult = true;
    fetchNext = { ok: true, status: 200, body: new ArrayBuffer(0) };
    global.fetch = async () => {
      throw new Error("network down");
    }; // fetch throws
    await expect(call(ipc, "download-and-open", { url: "https://yoy.ai/x", filename: "x.bin" })).resolves.toEqual({
      success: false,
      error: "network down",
    });
    expect(writes).toHaveLength(0);
  });
});
