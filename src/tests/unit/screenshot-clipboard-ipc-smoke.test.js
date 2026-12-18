// screenshot-clipboard-ipc-smoke.test.js — [2026-11-07] P3 smoke gap #2 (C760, Hugo)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (18:45): src/ipc/screenshot-clipboard-handlers.js = 7 handlers,
//   ZERO test coverage (largest remaining gap after email-sync-oauth). These handlers
//   sit on the privacy surface (screen capture + clipboard) and the security gate is
//   the only thing between an AI tool-call and the user's screen — a regression here
//   is silent until someone notices screenshots they never took.
//
// WHAT THIS GUARDS (behaviour, pinned from OUTSIDE — no byte pins):
//   1. Register wiring: exactly the 7 known channels, no extras, no missing
//   2. Security gate: "screenshot"/"take-screenshot" return {blocked:true} when
//      checkSecurity("screenCapture") is false — and never touch desktopCapturer
//   3. Happy path: PNG buffer written under <projects>/screenshots/, timestamped name
//   4. Degradation: 0 sources → null; capturer throw → null (never rejects)
//   5. Clipboard: read passthrough, write String(text||"") coercion + true
//   6. Dialogs: canceled → null, picked → first filePath (both select-directory and -2)
//   7. get-version: full shape incl. HQ_CONFIG fallback + lazy DATA_DIR resolution

const path = require("path");
const fs = require("fs");
const os = require("os");
const Module = require("module");

// ── Mock electron (hoisted — vitest hoists vi.mock/hoisted above module scope) ──
const { electronMock, state } = vi.hoisted(() => {
  const state = {
    // [A4 row 186 2026-12-12] inputControl:true is now REQUIRED for clipboard-read: main gates that channel on
    // checkSecurity("inputControl"), and the 4 clipboard-read tests below assert an ALLOWED read.
    // Screen-capture gating is unchanged.
    security: new Map([
      ["screenCapture", true],
      ["inputControl", true],
    ]),
    sources: [], // desktopCapturer.getSources result
    capturerThrows: null, // error to throw from getSources, or null
    clipValue: "clip-default",
    lastReadFormat: undefined, // records the format arg clipboard.read() was called with
    lastClipboardWrite: null,
    dialogResult: { canceled: false, filePaths: ["/tmp/picked-dir"] },
  };
  const electronMock = {
    desktopCapturer: {
      getSources: async (opts) => {
        if (state.capturerThrows) throw state.capturerThrows;
        if (!opts || opts.types[0] !== "screen") return [];
        return state.sources;
      },
    },
    clipboard: {
      read: (format) => {
        state.lastReadFormat = format;
        return state.clipValue;
      },
      writeText: (t) => {
        state.lastClipboardWrite = t;
      },
    },
    dialog: {
      showOpenDialog: async () => state.dialogResult,
    },
  };
  return { electronMock, state };
});

// Intercept electron for ALL CJS requires in this worker (dynamic require()
// inside handlers included — see boot-require-smoke for the house pattern).
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronMock;
  return __origLoad.call(this, request, parent, isMain);
};

// ── Load target AFTER interception ──
const mod = require("../../ipc/screenshot-clipboard-handlers.js");

// ── Harness ──
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-c760-scb-"));
const handlers = new Map();
const ipcMainStub = { handle: (ch, fn) => handlers.set(ch, fn) };
const calls = { getPath: [], lazyDataDir: 0 };
const deps = {
  mainWindow: { id: 1 },
  DATA_DIR: path.join(tmpBase, "stale-data-dir"),
  getDATA_DIR: () => {
    calls.lazyDataDir++;
    return path.join(tmpBase, "live-data-dir");
  },
  getPath: (key, base) => {
    calls.getPath.push(key);
    return path.join(base, key);
  },
  checkSecurity: (key) => state.security.get(key) === true,
  YOY_RELEASE_VERSION: "9.9.9-test",
  HQ_CONFIG: { displayName: "YOY HQ (test lane)", devMode: true },
};

describe("screenshot-clipboard-handlers — P3 smoke (gap #2)", () => {
  beforeAll(() => {
    mod.register(ipcMainStub, deps);
  });

  // 1 ── register wiring
  it("wires exactly the 7 known channels", () => {
    const expected = [
      "screenshot",
      "take-screenshot",
      "clipboard-read",
      "clipboard-write",
      "select-directory",
      "select-directory-2",
      "get-version",
    ].sort();
    expect([...handlers.keys()].sort()).toEqual(expected);
  });

  // 2 ── security gate (both screenshot channels)
  it("blocks screenshot when screenCapture security is off — capturer never called", async () => {
    state.security.set("screenCapture", false);
    state.sources = [{ thumbnail: { toPNG: () => Buffer.from("png") } }];
    const r = await handlers.get("screenshot")();
    expect(r.blocked).toBe(true);
    expect(r.error).toContain("Screen capture disabled");
    expect(state.sources).toHaveLength(1); // untouched — getSources not reached
  });

  it("blocks take-screenshot identically (compat alias)", async () => {
    const r = await handlers.get("take-screenshot")();
    expect(r.blocked).toBe(true);
  });

  // 3 ── happy path
  it("screenshot: writes PNG under <projects>/screenshots and returns timestamped path", async () => {
    state.security.set("screenCapture", true);
    state.sources = [{ thumbnail: { toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) } }];
    const p = await handlers.get("screenshot")();
    expect(typeof p).toBe("string");
    expect(p).toMatch(/screenshot_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.png$/);
    expect(fs.existsSync(p)).toBe(true);
    expect(p).toContain(path.join("live-data-dir", "projects", "screenshots"));
    expect(fs.readFileSync(p)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it("take-screenshot: happy path works as alias", async () => {
    const p = await handlers.get("take-screenshot")();
    expect(fs.existsSync(p)).toBe(true);
  });

  // 4 ── degradation
  it("screenshot: zero sources → null", async () => {
    state.sources = [];
    expect(await handlers.get("screenshot")()).toBeNull();
  });

  it("screenshot: capturer throw → null (handler never rejects)", async () => {
    state.capturerThrows = new Error("capturer exploded");
    expect(await handlers.get("screenshot")()).toBeNull();
    expect(await handlers.get("take-screenshot")()).toBeNull();
    state.capturerThrows = null;
  });

  // 5 ── clipboard
  it("clipboard-read: passthrough", async () => {
    state.clipValue = "hello-clip";
    expect(await handlers.get("clipboard-read")()).toBe("hello-clip");
  });

  // 5b ── clipboard-read format default (queue row src::launch::src/preload.js::133)
  // Bare getClipboard() must resolve with a sane default, never throw
  // "Insufficient number of arguments" (clipboard.read() with no format).
  it("clipboard-read: bare call (no format) defaults to 'text' instead of throwing", async () => {
    state.clipValue = "bare-ok";
    state.lastReadFormat = "SENTINEL";
    await expect(handlers.get("clipboard-read")()).resolves.toBe("bare-ok");
    expect(state.lastReadFormat).toBe("text");
  });

  it("clipboard-read: explicit format is forwarded verbatim", async () => {
    await handlers.get("clipboard-read")(null, "rtf");
    expect(state.lastReadFormat).toBe("rtf");
  });

  it("clipboard-read: falsy format ('') also coerces to 'text'", async () => {
    await handlers.get("clipboard-read")(null, "");
    expect(state.lastReadFormat).toBe("text");
  });

  it("clipboard-write: writes text, returns true", async () => {
    expect(await handlers.get("clipboard-write")(null, "write-me")).toBe(true);
    expect(state.lastClipboardWrite).toBe("write-me");
  });

  it('clipboard-write: null/undefined coerces to empty string (String(text||""))', async () => {
    await handlers.get("clipboard-write")(null, undefined);
    expect(state.lastClipboardWrite).toBe("");
    await handlers.get("clipboard-write")(null, 0);
    expect(state.lastClipboardWrite).toBe("");
  });

  // 6 ── directory dialogs
  it("select-directory: canceled → null", async () => {
    state.dialogResult = { canceled: true, filePaths: [] };
    expect(await handlers.get("select-directory")()).toBeNull();
  });

  it("select-directory: picked → first filePath", async () => {
    state.dialogResult = { canceled: false, filePaths: ["/a/first", "/b/second"] };
    expect(await handlers.get("select-directory")()).toBe("/a/first");
  });

  it("select-directory-2: mirrors select-directory", async () => {
    state.dialogResult = { canceled: true, filePaths: [] };
    expect(await handlers.get("select-directory-2")()).toBeNull();
    state.dialogResult = { canceled: false, filePaths: ["/c/third"] };
    expect(await handlers.get("select-directory-2")()).toBe("/c/third");
  });

  // 7 ── get-version
  it("get-version: full shape with HQ_CONFIG displayName + devMode + lazy dataRoot", async () => {
    const v = await handlers.get("get-version")();
    expect(v).toEqual({
      version: "9.9.9-test",
      electronVersion: process.versions.electron,
      build: "YOY HQ (test lane)",
      devMode: true,
      dataRoot: path.join(tmpBase, "live-data-dir"),
      platform: process.platform,
    });
  });

  it("get-version: HQ_CONFIG null → build falls back to YOY AI (standard), devMode false", async () => {
    const d2 = { ...deps, HQ_CONFIG: null };
    const h2 = new Map();
    mod.register({ handle: (c, f) => h2.set(c, f) }, d2);
    const v = await h2.get("get-version")();
    expect(v.build).toBe("YOY AI (standard)");
    expect(v.devMode).toBe(false);
  });

  it("lazy DATA_DIR: getDATA_DIR consulted (not the stale DATA_DIR dep)", async () => {
    const before = calls.lazyDataDir;
    await handlers.get("get-version")();
    expect(calls.lazyDataDir).toBeGreaterThan(before);
    expect(calls.getPath.every((k) => k === "projects")).toBe(true);
  });
});
