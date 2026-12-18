/**
 * [C801 ring 22] P3 IPC smoke — src/ipc/behaviour-handlers.js
 *
 * CENSUS (disk, HEAD ec5de5b92 on main):
 *   L1 (*-ipc-smoke.test.js naming this module): ABSENT — first L1-absent
 *   module in the fallback lane (memory-session / channel-connect /
 *   cliany-ollama / knowledge / ai-engine all L1-covered by earlier rings).
 *   L2 pins exist but are narrow: w1109-behaviour-handlers-silent-catch.test.js
 *   covers the W1109 warn-trail contract only (4 tests, no channel-surface /
 *   order / toggle-matrix / auto-launch / error-path pins);
 *   ipc-critical-smoke.test.js entry is count-only (NOT coverage).
 *
 * KNIFE (this file): drive REAL register(ipcMain, deps) against a fresh
 * in-memory ipcMain. Pin exact channel surface + registration order,
 * envelopes, toggle coercion, OS-call guards, warn-once sites, error paths.
 * Determinism: no network (auto-launch stubbed via Module._load), no electron
 * (app injected), no fs (config deps injected), no real timers.
 *
 * NOTE: repo vitest config is globals:true — describe/it/expect/vi are global.
 * Do NOT require("vitest") from a CommonJS test file (breaks file load).
 */
const path = require("path");
const Module = require("module");

const SRC = path.join(__dirname, "..", "..", "..");
const MODULE = path.join(SRC, "src", "ipc", "behaviour-handlers.js");
// The success trail is emitted through runtime/logger (logger.debug), not
// console.log — spy the owner so the pin holds wherever the console route moves.
const logger = require(path.join(SRC, "src", "runtime", "logger.js"));

/** Fresh module instance per harness (module-level `_warnedSites` Set must not
 *  leak between tests). C800 lesson: vi.resetModules() alone does NOT refresh
 *  an absolute-path require() — delete the cache entry too. Probe test below
 *  pins that this actually yields a pristine instance. */
function loadFresh() {
  vi.resetModules();
  delete require.cache[require.resolve(MODULE)];
  return require(MODULE);
}

/** In-memory ipcMain that records registration order. */
function makeIpcMain() {
  const order = [];
  const handlers = {};
  return {
    order,
    handlers,
    ipcMain: {
      handle(channel, fn) {
        order.push(channel);
        handlers[channel] = fn;
      },
    },
  };
}

/** Stub host-coupled `auto-launch` via Module._load — restored in finally. */
function withAutoLaunchStub(impl) {
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "auto-launch") return impl;
    return origLoad.apply(this, arguments);
  };
  return function restore() {
    Module._load = origLoad;
  };
}

function makeAutoLaunchClass() {
  const al = {
    instances: [],
    enableCalls: 0,
    disableCalls: 0,
    lastOpts: null,
  };
  const Cls = function AutoLaunch(opts) {
    al.lastOpts = opts;
    al.instances.push(opts);
    this.enable = async () => {
      al.enableCalls++;
    };
    this.disable = async () => {
      al.disableCalls++;
    };
  };
  al.Class = Cls;
  return al;
}

function makeAutoLaunchThrowing(message) {
  const al = makeAutoLaunchClass();
  al.Class = function AutoLaunch(opts) {
    al.lastOpts = opts;
    al.instances.push(opts);
    this.enable = async () => {
      throw new Error(message);
    };
    this.disable = async () => {
      throw new Error(message);
    };
  };
  return al;
}

function harness(appOverrides = {}, preConfig) {
  const { order, handlers, ipcMain } = makeIpcMain();
  const config = preConfig || { startup: {} };
  const saves = [];
  const app = Object.assign({ setLoginItemSettings: vi.fn() }, appOverrides);
  const loadConfig = vi.fn(() => config);
  // [2026-11-23 grace] stub must mirror the PRODUCTION contract: config-store.saveConfig()
  // returns {success:true} / {success:false,error}. It used to return saves.push()'s number,
  // which made the handler's new `saved` fact read false in every test — a fixture lie, not a bug.
  const saveConfig = vi.fn((c) => {
    saves.push(JSON.parse(JSON.stringify(c)));
    return { success: true };
  });
  const { register } = loadFresh();
  register(ipcMain, { app, loadConfig, saveConfig });
  return { order, handlers, config, saves, app, loadConfig, saveConfig };
}

let warnSpy;
let logSpy;
let errorSpy;
beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  logSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
  logSpy.mockRestore();
  errorSpy.mockRestore();
  vi.restoreAllMocks();
});

describe("behaviour-handlers IPC smoke (C801 ring 22)", () => {
  describe("contract", () => {
    it("registers exactly 2 channels in exact order", () => {
      const { order } = harness();
      expect(order).toEqual(["app:set-behaviour", "save-startup-setting"]);
    });

    it("module exports exactly { register }", () => {
      const mod = loadFresh();
      expect(Object.keys(mod).sort()).toEqual(["register"]);
      expect(typeof mod.register).toBe("function");
    });

    it("register returns undefined (no handle map leak)", () => {
      const { ipcMain } = makeIpcMain();
      const { register } = loadFresh();
      expect(register(ipcMain, { app: {}, loadConfig: () => ({}), saveConfig: () => {} })).toBeUndefined();
    });
  });

  describe("app:set-behaviour", () => {
    it("happy: startWithWindows+startMinimised → OS login item + config persisted", async () => {
      const { handlers, config, saves, app } = harness();
      const res = await handlers["app:set-behaviour"]({}, { startWithWindows: true, startMinimised: true });

      expect(res).toEqual({ success: true });
      expect(app.setLoginItemSettings).toHaveBeenCalledTimes(1);
      expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, openAsHidden: true });
      expect(config.startup.autoLaunch).toBe(true);
      expect(config.startup.startMinimised).toBe(true);
      expect(saves).toHaveLength(1);
      expect(saves[0].startup).toEqual({ autoLaunch: true, startMinimised: true });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("tray/notification toggles persist and skip the OS login call entirely", async () => {
      const { handlers, config, saves, app } = harness();
      const res = await handlers["app:set-behaviour"]({}, { minimiseToTray: true, notifications: false });

      expect(res).toEqual({ success: true });
      expect(app.setLoginItemSettings).not.toHaveBeenCalled();
      expect(config.startup.minimiseToTray).toBe(true);
      expect(config.startup.notifications).toBe(false);
      expect(saves).toHaveLength(1);
    });

    it("startWithWindows:false → openAtLogin:false, openAsHidden falls back to stored startMinimised", async () => {
      const { handlers, app } = harness({}, { startup: { startMinimised: true } });
      const res = await handlers["app:set-behaviour"]({}, { startWithWindows: false });

      expect(res).toEqual({ success: true });
      expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false, openAsHidden: true });
    });

    it("coercion: truthy non-boolean startWithWindows still lands as boolean autoLaunch", async () => {
      const { handlers, config, app } = harness();
      await handlers["app:set-behaviour"]({}, { startWithWindows: "yes" });

      expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, openAsHidden: false });
      expect(config.startup.autoLaunch).toBe(true);
    });

    it("success logs one [AppBehaviour] Saved trail with the startup payload", async () => {
      const { handlers } = harness();
      await handlers["app:set-behaviour"]({}, { minimiseToTray: true });

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy.mock.calls[0][0]).toContain("[AppBehaviour] Saved:");
      expect(logSpy.mock.calls[0][1]).toContain('"minimiseToTray":true');
    });

    it("degraded: OS login call throws ⇒ success envelope, config still saved, ONE warn trail", async () => {
      const { handlers, config, saves } = harness({
        setLoginItemSettings: () => {
          throw new Error("not supported in this build");
        },
      });
      const res = await handlers["app:set-behaviour"]({}, { startWithWindows: true });

      expect(res).toEqual({
        success: false,
        code: "OS_LOGIN_ITEM_FAILED",
        error: "not supported in this build",
        saved: true,
      });
      expect(config.startup.autoLaunch).toBe(true);
      expect(saves).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain("[AppBehaviour]");
      expect(String(warnSpy.mock.calls[0][1])).toContain("not supported in this build");
    });

    it("warn-once: repeated failing OS calls log exactly one trail for the site", async () => {
      const { handlers } = harness({
        setLoginItemSettings: () => {
          throw new Error("boom");
        },
      });
      await handlers["app:set-behaviour"]({}, { startWithWindows: true });
      await handlers["app:set-behaviour"]({}, { startWithWindows: false });
      await handlers["app:set-behaviour"]({}, { startWithWindows: true });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it("error path: loadConfig throws ⇒ {success:false, error} + console.error trail", async () => {
      const { handlers, saves } = (() => {
        const h = harness();
        h.loadConfig.mockImplementation(() => {
          throw new Error("cfg unreadable");
        });
        return h;
      })();
      const res = await handlers["app:set-behaviour"]({}, { minimiseToTray: true });

      expect(res).toEqual({ success: false, error: "cfg unreadable" });
      expect(saves).toHaveLength(0);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toContain("[AppBehaviour] Error:");
    });

    it("error path: saveConfig throws ⇒ {success:false, error} (nothing persisted)", async () => {
      const h = harness();
      h.saveConfig.mockImplementation(() => {
        throw new Error("disk full");
      });
      const res = await h.handlers["app:set-behaviour"]({}, { minimiseToTray: true });
      expect(res).toEqual({ success: false, error: "disk full" });
    });
  });

  describe("save-startup-setting", () => {
    it("non-autoLaunch setting: persisted as boolean, no auto-launch involvement", async () => {
      const al = makeAutoLaunchClass();
      const restore = withAutoLaunchStub(al.Class);
      try {
        const { handlers, config, saves } = harness();
        const res = await handlers["save-startup-setting"]({}, { setting: "minimiseToTray", enabled: true });

        // [2026-11-23 grace] envelope upgraded by the auto-launch truthfulness change:
        // "saved" (disk) and "osApplied" (OS registration) are now two separate facts.
        expect(res).toMatchObject({
          success: true,
          saved: true,
          osApplied: true,
          level: "success",
          message: "YOY will start with your computer.",
        });
        expect(res.error).toBeUndefined();
        expect(config.startup.minimiseToTray).toBe(true);
        expect(saves).toHaveLength(1);
        expect(al.instances).toHaveLength(0);
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        restore();
      }
    });

    it("enabled:false coerces to a stored false", async () => {
      const { handlers, config } = harness();
      const res = await handlers["save-startup-setting"]({}, { setting: "startMinimised", enabled: 0 });
      expect(res).toMatchObject({
        success: true,
        saved: true,
        osApplied: true,
        level: "success",
        message: "YOY will no longer start with your computer.",
      });
      expect(config.startup.startMinimised).toBe(false);
    });

    it("autoLaunch enable: AutoLaunch('YOY AI') constructed + enable() awaited + config saved", async () => {
      const al = makeAutoLaunchClass();
      const restore = withAutoLaunchStub(al.Class);
      try {
        const { handlers, config, saves } = harness();
        const res = await handlers["save-startup-setting"]({}, { setting: "autoLaunch", enabled: true });

        expect(res).toMatchObject({
          success: true,
          saved: true,
          osApplied: true,
          level: "success",
          message: "YOY will start with your computer.",
        });
        expect(al.instances).toEqual([{ name: "YOY AI" }]);
        expect(al.enableCalls).toBe(1);
        expect(al.disableCalls).toBe(0);
        expect(config.startup.autoLaunch).toBe(true);
        expect(saves).toHaveLength(1);
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        restore();
      }
    });

    it("autoLaunch disable: disable() path, config stores false", async () => {
      const al = makeAutoLaunchClass();
      const restore = withAutoLaunchStub(al.Class);
      try {
        const { handlers, config } = harness();
        await handlers["save-startup-setting"]({}, { setting: "autoLaunch", enabled: false });

        expect(al.enableCalls).toBe(0);
        expect(al.disableCalls).toBe(1);
        expect(config.startup.autoLaunch).toBe(false);
      } finally {
        restore();
      }
    });

    it("autoLaunch throws ⇒ success envelope, setting still persisted, ONE warn trail", async () => {
      const al = makeAutoLaunchThrowing("no policies allowed");
      const restore = withAutoLaunchStub(al.Class);
      try {
        const { handlers, config, saves } = harness();
        const res = await handlers["save-startup-setting"]({}, { setting: "autoLaunch", enabled: true });

        // OS refused ⇒ still saved, but the UI must be able to say so.
        expect(res).toMatchObject({
          success: false,
          code: "OS_LOGIN_ITEM_FAILED",
          saved: true,
          osApplied: false,
          level: "warning",
        });
        expect(res.message).toContain("your system refused");
        expect(res.error).toBe("no policies allowed");
        expect(config.startup.autoLaunch).toBe(true);
        expect(saves).toHaveLength(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain("auto-launch enable");
        expect(String(warnSpy.mock.calls[0][1])).toContain("no policies allowed");
      } finally {
        restore();
      }
    });

    it("pre-existing startup keys survive the write (no clobber)", async () => {
      const { handlers, config } = harness({}, { startup: { notifications: true, minimiseToTray: false } });
      await handlers["save-startup-setting"]({}, { setting: "startMinimised", enabled: true });
      expect(config.startup).toEqual({ notifications: true, minimiseToTray: false, startMinimised: true });
    });

    it("error path: loadConfig throws ⇒ {success:false, error} with NO console.error trail (as-is asymmetry)", async () => {
      const h = harness();
      h.loadConfig.mockImplementation(() => {
        throw new Error("cfg gone");
      });
      const res = await h.handlers["save-startup-setting"]({}, { setting: "minimiseToTray", enabled: true });
      expect(res).toEqual({ success: false, error: "cfg gone" });
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("error path: saveConfig throws ⇒ {success:false, error}", async () => {
      const h = harness();
      h.saveConfig.mockImplementation(() => {
        throw new Error("readonly");
      });
      const res = await h.handlers["save-startup-setting"]({}, { setting: "minimiseToTray", enabled: true });
      expect(res).toEqual({ success: false, error: "readonly" });
    });
  });

  describe("module state freshness (C800 lesson probe)", () => {
    it("fresh load yields a pristine _warnedSites: the same site can warn again", async () => {
      const first = harness({
        setLoginItemSettings: () => {
          throw new Error("first round");
        },
      });
      await first.handlers["app:set-behaviour"]({}, { startWithWindows: true });
      expect(warnSpy).toHaveBeenCalledTimes(1);

      // second, FRESH instance — same site must be able to warn again
      const second = harness({
        setLoginItemSettings: () => {
          throw new Error("second round");
        },
      });
      await second.handlers["app:set-behaviour"]({}, { startWithWindows: true });
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(String(warnSpy.mock.calls[1][1])).toContain("second round");
    });

    it("await-import freshness parity: resetModules + import() also yields pristine state", async () => {
      vi.resetModules();
      delete require.cache[require.resolve(MODULE)];
      const modA = await import(/* @vite-ignore */ "file://" + MODULE);
      const order = [];
      const handlers = {};
      const ipcMain = {
        handle: (ch, fn) => {
          order.push(ch);
          handlers[ch] = fn;
        },
      };
      modA.register(ipcMain, {
        app: {
          setLoginItemSettings: () => {
            throw new Error("import round");
          },
        },
        loadConfig: () => ({ startup: {} }),
        saveConfig: () => {},
      });
      await handlers["app:set-behaviour"]({}, { startWithWindows: true });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][1])).toContain("import round");
    });
  });
});
