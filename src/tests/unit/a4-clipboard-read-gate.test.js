"use strict";
/**
 * [A4 row 186 / 2026-12-12 Fay] The clipboard READ IPC channels lost their security gate.
 *
 * DEFECT (main @ 00586b170, ledger rows 98 / 146 / 147 / 186):
 *   ff02b1235 (2026-08-06) extracted the IPC handlers out of src/main.js into
 *   src/ipc/*.js and dropped the `checkSecurity("inputControl")` gate for every
 *   clipboard channel. Before that commit both read channels were gated
 *   (main.js@ff02b1235^ lines 7325-7335 and 9042-9050):
 *
 *     ipcMain.handle("clipboard-read", async () => {
 *       if (!checkSecurity("inputControl")) {
 *         console.log("[SECURITY] clipboard-read BLOCKED");
 *         return "";
 *       }
 *       ...
 *     });
 *     ipcMain.handle("native-clipboard-get", async () => {
 *       if (!checkSecurity("inputControl")) {
 *         console.log("[SECURITY] native-clipboard-get BLOCKED");
 *         return { success: false, error: "🔒 Clipboard access disabled." };
 *       }
 *       ...
 *     });
 *
 *   Measured on main (row 186): with inputControl=false AND with lockedMode=true,
 *   both channels still read the clipboard and never ask checkSecurity
 *   (18 of 18 probe rows, checkSecurityCalls == 0). The renderer Web API path
 *   (navigator.clipboard.readText) IS gated (window-init.js permission handlers),
 *   so the IPC path is a side door around that gate.
 *
 * CONTRACT PINNED HERE (real handler modules, fake ipcMain, stubbed electron):
 *   1. Denied:  checkSecurity("inputControl") === false  -> neither channel touches
 *               electron.clipboard, and the answer is the pre-ff02b1235 denial shape
 *               (clipboard-read -> "" ; native-clipboard-get -> { success:false, error })
 *   2. Allowed: checkSecurity("inputControl") === true   -> both channels still read,
 *               exactly as before (passthrough / { success:true, text })
 *   3. The gate asks for the "inputControl" permission specifically, and asks it
 *               before any clipboard access.
 *
 * The WRITE side (clipboard-write, native-clipboard-set, set-clipboard,
 * clipboard-write-powershell) is deliberately NOT pinned here: gating it is a
 * separate product decision (option B) and is out of scope for this fix.
 */

const path = require("path");
const Module = require("module");

const SCB_MODULE = path.join(__dirname, "..", "..", "ipc", "screenshot-clipboard-handlers.js");
const SHELL_MODULE = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

// ── Stub electron for every CJS require in this worker (the handlers require it
//    lazily inside each handler body, so the cache stub alone is not enough).
//    Same technique as screenshot-clipboard-ipc-smoke.test.js.
const __origLoad = Module._load;
const clip = {
  readCalls: [], // format arg of every clipboard.read()
  readTextCalls: 0, // count of clipboard.readText()
  writeCalls: [], // every clipboard.writeText()
};
const electronMock = {
  clipboard: {
    read: (format) => {
      clip.readCalls.push(format);
      return "SECRET-clipboard-read";
    },
    readText: () => {
      clip.readTextCalls += 1;
      return "SECRET-native-clipboard-get";
    },
    writeText: (t) => {
      clip.writeCalls.push(t);
    },
  },
  desktopCapturer: {
    getSources: async () => {
      throw new Error("screenshot channels are not under test here");
    },
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
};
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronMock;
  return __origLoad.call(this, request, parent, isMain);
};

/** Fake ipcMain that records every registered handler. */
function makeIpcMain() {
  const handlers = new Map();
  return {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: (channel) => handlers.delete(channel),
    handlers,
  };
}

/**
 * Register BOTH real modules with one checkSecurity spy.
 * Returns { handlers, asked } — `asked` lists every permission name the handlers
 * queried, in call order, so a test can assert WHICH permission gated the read.
 */
function mount(inputControl) {
  const asked = [];
  const checkSecurity = (permission) => {
    asked.push(permission);
    return permission === "inputControl" ? inputControl : true;
  };
  const handlers = new Map();
  for (const [modulePath, deps] of [
    [
      SCB_MODULE,
      {
        mainWindow: { id: 1 },
        DATA_DIR: "/tmp/a4-clipboard-gate-data",
        getDATA_DIR: () => "/tmp/a4-clipboard-gate-data",
        getPath: (key, base) => path.join(base, key),
        checkSecurity,
        YOY_RELEASE_VERSION: "0.0.0-test",
        HQ_CONFIG: { displayName: "YOY AI (test)", devMode: true },
      },
    ],
    [SHELL_MODULE, { checkSecurity, loadConfig: () => ({}) }],
  ]) {
    delete require.cache[require.resolve(modulePath)];
    require(modulePath).register(
      { handle: (c, f) => handlers.set(c, f), removeHandler: (c) => handlers.delete(c) },
      deps,
    );
  }
  clip.readCalls.length = 0;
  clip.readTextCalls = 0;
  clip.writeCalls.length = 0;
  return { handlers, asked };
}

const READ_CHANNELS = [
  ["clipboard-read", "string"],
  ["native-clipboard-get", "object"],
];

describe('A4 row 186 — clipboard READ IPC channels are gated by checkSecurity("inputControl")', () => {
  describe.each(READ_CHANNELS)("%s", (channel) => {
    it("is registered by its module (the channel under test still exists)", () => {
      const { handlers } = mount(true);
      expect(typeof handlers.get(channel)).toBe("function");
    });

    it('DENIED: asks checkSecurity("inputControl") first and never touches electron.clipboard', async () => {
      const { handlers, asked } = mount(false);
      const res = await handlers.get(channel)();

      expect(asked.length).toBeGreaterThan(0);
      expect(asked[0]).toBe("inputControl");
      // The whole point of the gate: a denied read must not reach the clipboard.
      expect(clip.readCalls).toEqual([]);
      expect(clip.readTextCalls).toBe(0);
      // Denial is a value, never a rejection: an ipcMain.handle throw becomes an
      // uncaught renderer rejection with no user feedback.
      expect(res).not.toBeInstanceOf(Error);
    });

    it("DENIED: answers the pre-ff02b1235 denial shape (empty result, no secret)", async () => {
      const { handlers } = mount(false);
      const res = await handlers.get(channel)();

      expect(JSON.stringify(res)).not.toContain("SECRET");
      if (channel === "clipboard-read") {
        expect(res).toBe("");
      } else {
        expect(res).toMatchObject({ success: false });
        expect(typeof res.error).toBe("string");
        expect(res.error.length).toBeGreaterThan(0);
      }
    });

    it("ALLOWED: still reads the clipboard and returns it (behaviour unchanged)", async () => {
      const { handlers, asked } = mount(true);
      const res = await handlers.get(channel)();

      expect(asked[0]).toBe("inputControl");
      if (channel === "clipboard-read") {
        expect(clip.readCalls).toEqual(["text"]); // bare call still defaults to "text"
        expect(res).toBe("SECRET-clipboard-read");
      } else {
        expect(clip.readTextCalls).toBe(1);
        expect(res).toEqual({ success: true, text: "SECRET-native-clipboard-get" });
      }
    });
  });

  it("ALLOWED: clipboard-read forwards an explicit format verbatim (existing contract kept)", async () => {
    const { handlers } = mount(true);
    await handlers.get("clipboard-read")({}, "rtf");
    expect(clip.readCalls).toEqual(["rtf"]);
  });

  it("SCOPE: the write channels are untouched by this fix — they do not ask for inputControl", async () => {
    const { handlers, asked } = mount(true);
    clip.readCalls.length = 0;

    expect(await handlers.get("clipboard-write")({}, "written-by-test")).toBe(true);
    expect(await handlers.get("native-clipboard-set")({}, "written-by-test")).toEqual({ success: true });
    expect(await handlers.get("set-clipboard")({}, "written-by-test")).toEqual({ success: true });
    expect(await handlers.get("clipboard-write-powershell")({}, "written-by-test")).toEqual({ success: true });

    expect(clip.writeCalls).toEqual(Array(4).fill("written-by-test"));
    // No write channel queried any permission (option B would change this).
    expect(asked).toEqual([]);
  });
});
