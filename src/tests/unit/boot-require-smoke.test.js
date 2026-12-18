// boot-require-smoke.test.js — [2026-10-14] Boot-crash class guard (Charles deep review)
//
// WHY THIS EXISTS:
//   Oct 13 boot crashes: registerEmailHandlers threw at main.js require-time
//   (unregistered getPath("data") key) then a second crash (bare `dataDir`
//   identifier) — 2,023 unit tests never caught either because NO test loads
//   ipc handler modules (they need `electron`, which tests never mock).
//
// WHAT THIS GUARDS:
//   Every src/ipc/*.js handler module must (a) load under a mocked electron,
//   and (b) if it exports register*(...) functions, calling them with stub
//   deps must not throw ReferenceError / SyntaxError / TypeError-on-undefined —
//   the classes that kill main.js at require time (boot = black screen).
//
//   Other error types (fs paths missing under stubs etc.) are logged but do
//   NOT fail — env-dependent failures would make this suite flaky. Only the
//   boot-crash classes fail hard. If a module is genuinely broken it will
//   re-surface here with a ReferenceError just like production.

const path = require("path");
const fs = require("fs");
// vitest globals (describe/it/expect/vi) are enabled via vitest.config.js globals:true


// ── Mock electron (minimal main-process surface) ────────────────────────────
// vi.mock factories are HOISTED above module scope — the mock object must be
// built inside vi.hoisted() or the factory closes over undefined.
const { electronMock } = vi.hoisted(() => {
  function makeChainableStub(name = "stub") {
    const fn = function () {
      return chainable;
    };
    const chainable = new Proxy(fn, {
      get(target, prop) {
        if (prop === Symbol.toPrimitive) return () => `[${name}]`;
        if (prop === "then") return undefined; // not a thenable
        return chainable;
      },
      apply() {
        return chainable;
      },
      construct() {
        return chainable;
      },
    });
    return chainable;
  }

  const electronMock = {
  app: {
    getPath: (k) => require("path").join(require("os").tmpdir(), "yoy-smoke", k),
    getName: () => "YOY AI",
    setName: () => {},
    isReady: () => true,
    whenReady: () => Promise.resolve(),
    on: () => {},
    once: () => {},
    emit: () => {},
    commandLine: { appendSwitch: () => {} },
    getVersion: () => "0.0.0-smoke",
    quit: () => {},
    getUserAgent: () => "yoy-smoke",
    requestSingleInstanceLock: () => true,
  },
  ipcMain: {
    handle: () => {},
    on: () => {},
    removeHandler: () => {},
    once: () => {},
  },
  BrowserWindow: makeChainableStub("BrowserWindow"),
  dialog: makeChainableStub("dialog"),
  shell: makeChainableStub("shell"),
  nativeTheme: makeChainableStub("nativeTheme"),
  clipboard: makeChainableStub("clipboard"),
  Menu: Object.assign(() => makeChainableStub("menu"), {
    buildFromTemplate: () => makeChainableStub("menu"),
    setApplicationMenu: () => {},
    getApplicationMenu: () => null,
  }),
  Tray: makeChainableStub("Tray"),
  screen: { getPrimaryDisplay: () => ({ bounds: {}, workArea: {} }), getAllDisplays: () => [] },
  session: { defaultSession: makeChainableStub("session") },
  net: makeChainableStub("net"),
  protocol: makeChainableStub("protocol"),
  Notification: Object.assign(function () {}, { isSupported: () => false }),
  crashReporter: { start: () => {} },
  powerMonitor: { on: () => {} },
  systemPreferences: makeChainableStub("systemPreferences"),
  contextBridge: { exposeInMainWorld: () => {} },
  webContents: makeChainableStub("webContents"),
  globalShortcut: makeChainableStub("globalShortcut"),
  nativeImage: makeChainableStub("nativeImage"),
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from([]), decryptString: () => "" },
  utilityProcess: makeChainableStub("utilityProcess"),
};
  return { electronMock };
});

// Intercept electron for ALL CJS requires in the process (dynamic require()
// inside the test body is NOT intercepted by vi.mock — Module._load patch is).
const nodeModule = require("module");
const _origLoad = nodeModule._load;
const __deps = { electronMock };
nodeModule._load = function (request, ...rest) {
  if (request === "electron") return __deps.electronMock;
  return _origLoad.call(this, request, ...rest);
};

// Module-scope stub builder for deps (hoisted block above is closed over by the factory only)
function makeChainableStub(name = "stub") {
  const fn = function () {
    return chainable;
  };
  const chainable = new Proxy(fn, {
    get(target, prop) {
      if (prop === Symbol.toPrimitive) return () => `[${name}]`;
      if (prop === "then") return undefined; // not a thenable
      return chainable;
    },
    apply() {
      return chainable;
    },
    construct() {
      return chainable;
    },
  });
  return chainable;
}

const IPC_DIR = path.join(__dirname, "..", "..", "ipc");

function isBootCrashClass(err) {
  return (
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    /Unknown key/i.test(String(err && err.message)) || // paths.js registry throw — killed boot Oct 13
    (err instanceof TypeError &&
      /is not a function|Cannot read propert(y|ies) 'undefined'|of undefined|of null/i.test(
        String(err && err.message),
      ))
  );
}

// Universal stub: known-good functions for common keys, chainable for the rest.
// Works in any argument position (deps / ipcMain / options).
function makeDepsStub() {
  const stub = makeChainableStub("deps");
  const { getPath: realGetPath } = require("../../runtime/paths.js");
  const known = {
    handle: () => {},
    on: () => {},
    once: () => {},
    removeHandler: () => {},
    getPath: realGetPath, // REAL registry — unknown keys throw like production
    loadConfig: () => ({}),
    saveConfig: () => true,
    mainWindow: () => stub,
  };
  return new Proxy(known, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "then") return undefined; // not a thenable
      return stub;
    },
  });
}

describe("boot require-smoke — every ipc module must load under mocked electron", () => {
  const files = fs
    .readdirSync(IPC_DIR)
    .filter((f) => f.endsWith(".js") && !f.endsWith(".test.js"))
    .sort();

  it("found the ipc surface (37 modules as of Oct 2026)", () => {
    // sanity: the ipc dir has the modules we expect
    expect(files.length).toBeGreaterThanOrEqual(30);
  });

  for (const f of files) {
    it(`loads + registers: ${f}`, () => {
      const modPath = path.join(IPC_DIR, f);
      let mod;
      // (a) require must not throw boot-crash-class errors
      try {
        // eslint-disable-next-line global-require
        mod = require(modPath);
      } catch (err) {
        if (isBootCrashClass(err)) {
          throw new Error(`BOOT CRASH CLASS in require(${f}): ${err.message}`);
        }
        console.warn(`[boot-smoke] require(${f}) non-fatal env error: ${err.message}`);
        return;
      }

      // (b) exported register* functions must survive a stubbed call.
      // Covers BOTH shapes: { register } / { registerX } exports AND
      // `module.exports = function registerX(...)` (e.g. email-handlers.js).
      const fns = [];
      if (typeof mod === "function") fns.push([mod.name || "module.exports(fn)", mod]);
      for (const [name, v] of Object.entries(mod || {})) {
        if (typeof v === "function" && (/^register/i.test(name) || name === "default")) {
          fns.push([name, v]);
        }
      }
      for (const [name, fn] of fns) {
        try {
          // signatures vary: (deps), (ipcMain, deps), (ipcMain, {...}, more)
          const s = makeDepsStub();
          fn(s, s, s);
        } catch (err) {
          if (isBootCrashClass(err)) {
            throw new Error(`BOOT CRASH CLASS in ${f} → ${name}(): ${err.message}`);
          }
          console.warn(`[boot-smoke] ${f} → ${name}() non-fatal env error: ${err.message}`);
        }
      }
    });
  }
});


// T-016: restore the process-wide Module._load patch so this suite cannot leak
// into other test files (_origLoad restored after all tests in this file run).
afterAll(() => {
  nodeModule._load = _origLoad;
});
