/**
 * P3 IPC smoke — window-startup-handlers (C795 ring 17)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/window-startup-handlers.js and drives the REAL
 * registerWindowStartupHandlers(ipcMain, deps) against a fresh in-memory
 * ipcMain. Registration boundary only — before this knife NO test calling
 * the registrar pinned a single channel name, order, guard, or envelope.
 *
 * Why this module (fresh C795 census 2026-11-09 21:48, real disk bytes):
 *   src/ipc/window-startup-handlers.js — 4,573B / 137 lines /
 *   10 ipcMain.handle / 0 ipcMain.on. Production wiring:
 *   src/main/ipc-wiring.js:84 calls
 *   registerWindowStartupHandlers(ipcMain, { mainWindow: () => ctx.mainWindow,
 *   app, path: require("path"), loadConfig }) — mainWindow is a LIVE GETTER.
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (29 ipc-smoke files in src/tests/unit; window-startup appears only
 *        as a header census note inside kb-handlers-ipc-smoke.test.js:25)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT — the only
 *        invocation anywhere is ipc-critical-smoke.test.js:205-206
 *        assertModuleSmoke(..., 10), which is L3 count-only; no test pins a
 *        single channel name, order, guard, or envelope.
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... PRESENT (10, weak)
 *   => L1+L2 zero with L3 count-only. True-zero queue is EMPTY after C794
 *      (qa-nerve-zone-registration shipped #1499; media-convert-handler
 *      closed by C794's G4 chain pin at its L394 site), so this knife takes
 *      the head of the L1-absent fallback queue: MOST channels (10ch leads
 *      topic-handlers 8ch / registry-proactive 7ch / workspace 6ch / ...).
 *
 * Blast radius: every window control button (minimize/maximize/close/reload),
 * the quit-vs-tray decision on window-close, login-item auto-start writes,
 * the login/pricing account navigation wall, the crash-report persistence
 * pipeline, and the version getter. Contracts pinned: exact 10-channel
 * surface in source order handle-only; deterministic double-boot; inert-deps
 * registration safety; the mainWindow getter-OR-value unwrap (mw()); the
 * window-close minimiseToTray EARLY-RETURN guard (hide, never close, never
 * quit — and tray-without-window still falls through to quit); the
 * loadConfig-throw fail-open-to-close path; set-auto-start openAtLogin
 * mapping to process.execPath + success/error envelope; account-navigate
 * 2-way envelope (loadFile awaited with ../renderer/{index,login}.html
 * / {success:false,error:"No window"} / catch passthrough); submit-crash-report
 * lazy-fs write contract (mkdir-on-miss recursive, `${id}.json` where id is
 * Date.now().toString(36), field defaults Unknown/""/""/0/0, version+platform+
 * memoryUsage stamped, console.error announce) and its fs-failure envelope;
 * get-app-version envelope.
 *
 * Determinism: zero disk (fs intercepted — the module's ONLY lazy require,
 * scoped strictly to requires whose parent is window-startup-handlers.js,
 * house pattern p3-ipc-zero-coverage-call-smoke), zero network, zero spawn,
 * zero electron, zero real timers (the module arms none — verified: zero
 * setTimeout in source). Date.now is stack-scoped stubbed ONLY inside the
 * crash-report tests and restored in finally. deps-param collaborators
 * (mainWindow/app/path/loadConfig) injected directly.
 */
"use strict";

const path = require("path");
// p35: separator-agnostic path comparison (strip drive letter, unify slashes).
// Production uses path.join() -> native separators; this test's literals are
// POSIX. Same assertion semantics (exact path equality), platform-neutral form.
const normPath = (p) =>
  require("path")
    .normalize(p)
    .replace(/^[A-Za-z]:/, "")
    .replace(/\\/g, "/");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "window-startup-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "window-minimize",
  "window-maximize",
  "window-close",
  "reload-app",
  "set-auto-start",
  "account-navigate-main",
  "account-navigate-login",
  "submit-crash-report",
  "get-app-version",
];

// ── fs interception (lazy require inside submit-crash-report) ────────────────
const fsCalls = { existsSync: [], mkdirSync: [], writeFileSync: [] };
let fsExistsImpl = () => false;
let fsWriteImpl = () => {};
const fsMock = {
  existsSync: (p) => {
    fsCalls.existsSync.push(p);
    return fsExistsImpl(p);
  },
  mkdirSync: (p, opts) => {
    fsCalls.mkdirSync.push({ p, opts });
  },
  writeFileSync: (p, data) => {
    fsCalls.writeFileSync.push({ p, data });
    fsWriteImpl(p, data);
  },
};

// Boundary owner mock — since the W3 carve the handler writes through
// runtime/util/boundary-fs, so that module (not raw fs) is the seam to stub.
// Delegates to fsMock so the existing call-record assertions stay exact.
const boundaryMock = {
  exists: (p) => fsMock.existsSync(p),
  mkdir: (p, opts) => fsMock.mkdirSync(p, opts),
  mkdirp: (p) => fsMock.mkdirSync(p, { recursive: true }),
  write: (p, data) => fsMock.writeFileSync(p, data),
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("window-startup-handlers.js")) {
    if (request === "fs") return fsMock;
    if (/boundary-fs$/.test(request)) return boundaryMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerWindowStartupHandlers } = require(MODULE_PATH);

// ── window / app / config mocks (mutable per test) ───────────────────────────
function makeWin() {
  return {
    calls: { minimize: 0, maximize: 0, unmaximize: 0, hide: 0, close: 0, reload: 0, loadFile: [] },
    state: { maximized: false, destroyed: false },
    isMaximized() {
      return this.state.maximized;
    },
    isDestroyed() {
      return this.state.destroyed;
    },
    minimize() {
      this.calls.minimize++;
    },
    maximize() {
      this.calls.maximize++;
    },
    unmaximize() {
      this.calls.unmaximize++;
    },
    hide() {
      this.calls.hide++;
    },
    close() {
      this.calls.close++;
    },
    reload() {
      this.calls.reload++;
    },
    async loadFile(p) {
      this.calls.loadFile.push(p);
    },
  };
}

const appCalls = { quit: 0, setLoginItemSettings: [] };
let appSetLoginThrow = null;
const appMock = {
  getPath: (k) => `/injected/${k}`,
  getVersion: () => "9.9.9-test",
  quit() {
    appCalls.quit++;
  },
  setLoginItemSettings(o) {
    appCalls.setLoginItemSettings.push(o);
    if (appSetLoginThrow) throw appSetLoginThrow;
  },
};

let cfgImpl = () => ({});
let winRef = { current: undefined };
let loadFileReject = null;

/** deps-param injection mirroring production shape (ipc-wiring.js:84-89). */
function deps(overrides) {
  return Object.assign(
    {
      mainWindow: () => winRef.current, // production passes a LIVE GETTER
      app: appMock,
      path, // real pure path module — production injects require("path")
      loadConfig: () => cfgImpl(),
    },
    overrides,
  );
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});

beforeEach(() => {
  fsCalls.existsSync.length = 0;
  fsCalls.mkdirSync.length = 0;
  fsCalls.writeFileSync.length = 0;
  fsExistsImpl = () => false;
  fsWriteImpl = () => {};
  appCalls.quit = 0;
  appCalls.setLoginItemSettings.length = 0;
  appSetLoginThrow = null;
  cfgImpl = () => ({});
  winRef = { current: undefined };
  loadFileReject = null;
});

// ═══════════════ G-tests: registration surface ═══════════════

describe("G: window-startup-handlers registration contract", () => {
  test("G1 registers exactly the 9 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 9)", () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const chans = ipc.handles.map((h) => h.ch);
    expect(new Set(chans).size).toBe(chans.length);
    // [re-anchor 2026-12-12, Brian] 10 -> 9: the "account-navigate-pricing" channel was removed
    // together with the pricing page (no paid plan ships). The count must stay exact.
    expect(chans).toHaveLength(9);
  });

  test("G3 deterministic — two fresh ipcMain yield the identical surface", () => {
    const a = makeIpc();
    const b = makeIpc();
    registerWindowStartupHandlers(a, deps());
    registerWindowStartupHandlers(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.ons).toEqual(b.ons);
  });

  test("G4 inert-deps boot safety — registering with an EMPTY deps object touches nothing", () => {
    // PRODUCTION TRUTH: ipc-wiring.js always passes the deps object; deps
    // destructuring requires an object, so inert = every dep undefined.
    const ipc = makeIpc();
    expect(() => registerWindowStartupHandlers(ipc, {})).not.toThrow();
    expect(ipc.handles).toHaveLength(9);
    expect(appCalls.quit).toBe(0);
    expect(appCalls.setLoginItemSettings).toHaveLength(0);
    expect(fsCalls.writeFileSync).toHaveLength(0);
  });

  test("G5 mainWindow unwrap contract — getter (production) AND plain value both resolve", async () => {
    // production shape: () => ctx.mainWindow
    const winA = makeWin();
    winRef.current = winA;
    const ipcA = makeIpc();
    registerWindowStartupHandlers(ipcA, deps());
    await call(ipcA, "window-minimize");
    expect(winA.calls.minimize).toBe(1);
    // degenerate shape: the window object itself
    const winB = makeWin();
    const ipcB = makeIpc();
    registerWindowStartupHandlers(ipcB, deps({ mainWindow: winB }));
    await call(ipcB, "window-minimize");
    expect(winB.calls.minimize).toBe(1);
  });
});

// ═══════════════ B-tests: behaviour contracts (deps-only, zero I/O) ═══════════════

describe("B: window-startup-handlers behaviour contracts", () => {
  test("B1 window-close minimiseToTray guard — hide ONLY: no close, no quit, early return", async () => {
    const win = makeWin();
    winRef.current = win;
    cfgImpl = () => ({ startup: { minimiseToTray: true } });
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const r = await call(ipc, "window-close");
    expect(r).toBe(true);
    expect(win.calls.hide).toBe(1);
    expect(win.calls.close).toBe(0);
    expect(appCalls.quit).toBe(0); // tray branch NEVER reaches quit
  });

  test("B2 window-close falls open to close+quit when tray off OR loadConfig throws", async () => {
    // tray explicitly off
    let win = makeWin();
    winRef.current = win;
    cfgImpl = () => ({ startup: { minimiseToTray: false } });
    let ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    let r = await call(ipc, "window-close");
    expect(r).toBe(true);
    expect(win.calls.hide).toBe(0);
    expect(win.calls.close).toBe(1);
    expect(appCalls.quit).toBe(1);
    // loadConfig throws → silent catch → still close+quit (fail-open-to-close)
    win = makeWin();
    winRef.current = win;
    cfgImpl = () => {
      throw new Error("config-unreadable");
    };
    ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    r = await call(ipc, "window-close");
    expect(r).toBe(true);
    expect(win.calls.hide).toBe(0);
    expect(win.calls.close).toBe(1);
    expect(appCalls.quit).toBe(2);
  });

  test("B3 window-close tray-true but NO window — still falls through to quit", async () => {
    winRef.current = undefined; // no window at all
    cfgImpl = () => ({ startup: { minimiseToTray: true } });
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const r = await call(ipc, "window-close");
    expect(r).toBe(true);
    expect(appCalls.quit).toBe(1); // tray branch requires a live window too
  });

  test("B4 set-auto-start — openAtLogin mapping to process.execPath + success/error envelope", async () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const origLog = console.log;
    console.log = () => {};
    try {
      let r = await call(ipc, "set-auto-start", true);
      expect(r).toEqual({ success: true });
      r = await call(ipc, "set-auto-start", false);
      expect(r).toEqual({ success: true });
      expect(appCalls.setLoginItemSettings).toEqual([
        { openAtLogin: true, path: process.execPath },
        { openAtLogin: false, path: process.execPath },
      ]);
      // setLoginItemSettings throws → { success:false, error } envelope
      appSetLoginThrow = new Error("login-item-denied");
      r = await call(ipc, "set-auto-start", true);
      expect(r.success).toBe(false);
      expect(r.error).toBe("login-item-denied");
    } finally {
      console.log = origLog;
    }
  });

  test("B5 account-navigate 2-way envelope — awaited loadFile / No window / catch passthrough", async () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const files = {
      "account-navigate-main": "index.html",
      "account-navigate-login": "login.html",
    };
    // 1) with window: each channel awaits loadFile with its own renderer file
    const win = makeWin();
    winRef.current = win;
    for (const [ch, file] of Object.entries(files)) {
      const r = await call(ipc, ch);
      expect(r).toEqual({ success: true });
      expect(win.calls.loadFile).toHaveLength(1);
      expect(win.calls.loadFile[0]).toBe(path.join(path.dirname(MODULE_PATH), "..", "renderer", file));
      win.calls.loadFile.length = 0;
    }
    // 2) without window: { success:false, error:"No window" }, zero loadFile
    winRef.current = undefined;
    for (const ch of Object.keys(files)) {
      const r = await call(ipc, ch);
      expect(r).toEqual({ success: false, error: "No window" });
    }
    expect(win.calls.loadFile).toHaveLength(0);
    // 3) loadFile rejects → catch passthrough { success:false, error }
    const winR = makeWin();
    winR.loadFile = async () => {
      throw new Error("loaderr");
    };
    winRef.current = winR;
    const r = await call(ipc, "account-navigate-main");
    expect(r).toEqual({ success: false, error: "loaderr" });
  });

  test("B6 submit-crash-report write contract — mkdir-on-miss, `${id}.json`, defaults, stamps", async () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const realNow = Date.now;
    Date.now = () => 1234567890;
    const errCalls = [];
    const origErr = console.error;
    console.error = (...a) => errCalls.push(a);
    try {
      // crashData with fields → verbatim
      let r = await call(ipc, "submit-crash-report", {
        error: "CustomError",
        stack: "s1",
        url: "u1",
        line: 11,
        col: 22,
      });
      const expectedId = (1234567890).toString(36);
      expect(r).toEqual({ success: true, id: expectedId });
      expect(fsCalls.existsSync.map(normPath)).toEqual([normPath("/injected/userData/crash-reports")]);
      expect(fsCalls.mkdirSync.map((c) => ({ ...c, p: normPath(c.p) }))).toEqual([
        {
          p: normPath("/injected/userData/crash-reports"),
          opts: { recursive: true },
        },
      ]);
      expect(fsCalls.writeFileSync).toHaveLength(1);
      expect(fsCalls.writeFileSync[0].p).toBe(path.join("/injected/userData/crash-reports", `${expectedId}.json`));
      const entry = JSON.parse(fsCalls.writeFileSync[0].data);
      expect(entry.id).toBe(expectedId);
      expect(entry.error).toBe("CustomError");
      expect(entry.stack).toBe("s1");
      expect(entry.url).toBe("u1");
      expect(entry.line).toBe(11);
      expect(entry.col).toBe(22);
      expect(entry.version).toBe("9.9.9-test");
      expect(entry.platform).toBe(process.platform);
      expect(typeof entry.timestamp).toBe("string");
      expect(entry.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
      expect(typeof entry.memoryUsage).toBe("object");
      expect(typeof entry.memoryUsage.heapUsed).toBe("number");
      expect(errCalls[0][0]).toBe("[CrashReport] Saved:");
      expect(errCalls[0][1]).toBe(expectedId);
      // crashData EMPTY → field defaults Unknown/""/""/0/0; dir exists → NO mkdir
      fsExistsImpl = () => true;
      fsCalls.mkdirSync.length = 0;
      r = await call(ipc, "submit-crash-report", {});
      expect(r.success).toBe(true);
      expect(fsCalls.mkdirSync).toHaveLength(0);
      const entry2 = JSON.parse(fsCalls.writeFileSync[1].data);
      expect(entry2.error).toBe("Unknown");
      expect(entry2.stack).toBe("");
      expect(entry2.url).toBe("");
      expect(entry2.line).toBe(0);
      expect(entry2.col).toBe(0);
    } finally {
      Date.now = realNow;
      console.error = origErr;
    }
  });

  test("B7 submit-crash-report fs failure → { success:false, error } envelope, never throws", async () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const origErr = console.error;
    console.error = () => {};
    fsWriteImpl = () => {
      throw new Error("disk-full");
    };
    try {
      const r = await call(ipc, "submit-crash-report", { error: "X" });
      expect(r).toEqual({ success: false, error: "disk-full" });
    } finally {
      console.error = origErr;
    }
  });

  test("B8 get-app-version envelope — version from injected app.getVersion", async () => {
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    const r = await call(ipc, "get-app-version");
    expect(r).toEqual({ success: true, version: "9.9.9-test" });
  });

  test("B9 window control quadrant — min/max-toggle/reload + no-window inert", async () => {
    const win = makeWin();
    winRef.current = win;
    const ipc = makeIpc();
    registerWindowStartupHandlers(ipc, deps());
    expect(await call(ipc, "window-minimize")).toBe(true);
    expect(win.calls.minimize).toBe(1);
    expect(await call(ipc, "reload-app")).toBe(true);
    expect(win.calls.reload).toBe(1);
    // maximize toggle: not maximized → maximize; maximized → unmaximize
    win.state.maximized = false;
    expect(await call(ipc, "window-maximize")).toBe(true);
    expect(win.calls.maximize).toBe(1);
    expect(win.calls.unmaximize).toBe(0);
    win.state.maximized = true;
    expect(await call(ipc, "window-maximize")).toBe(true);
    expect(win.calls.maximize).toBe(1);
    expect(win.calls.unmaximize).toBe(1);
    // no window: all four controls return true without throwing
    winRef.current = undefined;
    expect(await call(ipc, "window-minimize")).toBe(true);
    win.state.maximized = false;
    expect(await call(ipc, "window-maximize")).toBe(true);
    expect(await call(ipc, "reload-app")).toBe(true);
    expect(await call(ipc, "window-close")).toBe(true);
    expect(appCalls.quit).toBe(1); // close without window still quits
  });
});
