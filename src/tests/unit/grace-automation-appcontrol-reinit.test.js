"use strict";
/**
 * App control — live re-init when the permissions are granted (no restart).
 * ─────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-12-12 audit): the engine was initialised ONCE at app launch,
 * behind two dormancy gates (security.desktopAutomation AND security.appControl).
 * init() returns silently when either is off — not one log line. So a user who
 * enabled both toggles in Settings afterwards had a toggle that looked live
 * while every use_app call failed, until they restarted YOY.
 *
 * [2026-12-13] The second gate is GONE. App control now follows ONE permission —
 * security.desktopAutomation. A fresh install carries no appControl key at all,
 * so the old `if (!sec.appControl) return` kept the engine dormant forever even
 * with full desktop automation granted. See the "engine gates on ONE permission"
 * test below.
 *
 * Two halves, both pinned here:
 *   A) YAR._syncAppControlOnPermissionChange — the re-init itself
 *   B) the save-security IPC handler hands the new security to the live SDK
 */
const path = require("path");

const SDK = path.join(__dirname, "..", "..", "runtime", "sdk", "index.js");
const IPC = path.join(__dirname, "..", "..", "ipc", "security-config-handlers.js");
const ENGINE = path.join(__dirname, "..", "..", "app-control", "index.js");

/** Instance of YAR without running its constructor (which starts a real agent). */
function bareYar(config) {
  delete require.cache[require.resolve(SDK)];
  const { YAR } = require(SDK);
  const yar = Object.create(YAR.prototype);
  yar.config = config;
  yar._dynamicRegistry = { register: vi.fn(), has: () => true, size: () => 1 };
  return yar;
}

/** Replace AppControlEngine.prototype.init for one test; restored in afterEach. */
function stubInit(impl) {
  const { AppControlEngine } = require(ENGINE);
  return vi.spyOn(AppControlEngine.prototype, "init").mockImplementation(impl);
}

const OFF = { desktopAutomation: false, appControl: false };
const tick = () => new Promise((r) => setTimeout(r, 30));

afterEach(() => {
  vi.restoreAllMocks();
  delete global.YOY_GET_RELAY;
});

describe("YAR — re-init app control when a permission is just granted", () => {
  it("_appControlPerms reads the two flags the engine gates on", () => {
    const y = bareYar({ security: { desktopAutomation: true, appControl: false } });
    expect(y._appControlPerms()).toEqual({ desktopAutomation: true, appControl: false });
    y.config = { security: {} };
    expect(y._appControlPerms()).toEqual({ desktopAutomation: false, appControl: false });
  });

  // [2026-12-13] The launch-blocking bug: a fresh install writes NO appControl key,
  // so the old second gate (!sec.appControl) kept the engine dormant forever even
  // with full desktop automation granted. Engine must now gate on desktopAutomation
  // ALONE — no appControl key required.
  it("engine gates on ONE permission — a fresh install with no appControl key still initialises", async () => {
    const { AppControlEngine } = require(ENGINE);
    const engine = new AppControlEngine({ config: { security: { desktopAutomation: true } } });
    expect(engine.config.security.appControl).toBeUndefined(); // fresh install
    const scan = vi.fn(async () => {});
    vi.spyOn(engine, "_scanInstalledApps").mockImplementation(scan);
    vi.spyOn(engine, "_buildHarnesses").mockImplementation(async () => {});
    vi.spyOn(engine, "_registerUseAppTool").mockImplementation(async () => {});
    vi.spyOn(engine, "_saveDiscovery").mockImplementation(async () => {});
    await engine.init({ register: vi.fn(), has: () => true, size: () => 0 });
    expect(scan).toHaveBeenCalledTimes(1); // did NOT return early
    expect(engine._initialized).toBe(true);
  });

  it("engine stays dormant when desktopAutomation itself is off", async () => {
    const { AppControlEngine } = require(ENGINE);
    const engine = new AppControlEngine({
      config: { security: { desktopAutomation: false, appControl: true } },
    });
    const scan = vi.fn(async () => {});
    vi.spyOn(engine, "_scanInstalledApps").mockImplementation(scan);
    await engine.init({ register: vi.fn(), has: () => true, size: () => 0 });
    expect(scan).not.toHaveBeenCalled();
    expect(engine._initialized).toBeFalsy();
  });

  it("does nothing when nothing was granted", async () => {
    const init = stubInit(async function () {
      this._initialized = true;
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    expect(y._syncAppControlOnPermissionChange({ ...OFF })).toBe(false);
    await tick();
    expect(init).not.toHaveBeenCalled();
    expect(y._appControl).toBeUndefined();
  });

  it("does nothing when the engine is already initialised (idempotent)", async () => {
    const init = stubInit(async function () {
      this._initialized = true;
    });
    const y = bareYar({ security: { desktopAutomation: true, appControl: true } });
    y._initializedAppControl = true;
    y._appControl = { tag: "live" };
    expect(y._syncAppControlOnPermissionChange({ desktopAutomation: true, appControl: true })).toBe(false);
    await tick();
    expect(init).not.toHaveBeenCalled();
    expect(y._appControl.tag).toBe("live");
  });

  it("grants both flags → a real engine is built and swapped in, guard flips ON", async () => {
    const init = stubInit(async function () {
      this._initialized = true; // a real init succeeded
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y.config.security = { desktopAutomation: true, appControl: true };
    expect(y._syncAppControlOnPermissionChange({ ...OFF })).toBe(true);
    await tick();
    expect(init).toHaveBeenCalledTimes(1);
    expect(y._appControl).toBeTruthy();
    expect(y._appControl._initialized).toBe(true);
    expect(y._initializedAppControl).toBe(true);
  });

  it("either flag alone is enough to start the re-init path", async () => {
    const init = stubInit(async function () {
      this._initialized = true;
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y.config.security = { desktopAutomation: true, appControl: false };
    expect(y._syncAppControlOnPermissionChange({ ...OFF })).toBe(true);
    await tick();
    expect(init).toHaveBeenCalledTimes(1);
  });

  it("a half-built engine (init swallowed an error) is NOT swapped in", async () => {
    stubInit(async function () {
      this._initialized = false; // init() ate its own error
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y._appControl = { tag: "previous" };
    y.config.security = { desktopAutomation: true, appControl: true };
    y._syncAppControlOnPermissionChange({ ...OFF });
    await tick();
    expect(y._appControl.tag).toBe("previous");
    expect(y._initializedAppControl).toBe(false);
    // the in-flight guard is released, so a later grant can try again
    expect(y._appControlReinitInFlight).toBe(false);
  });

  it("a second grant while the first re-init is in flight does not start a second init", async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const init = stubInit(async function () {
      await gate;
      this._initialized = true;
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y.config.security = { desktopAutomation: true, appControl: true };
    expect(y._syncAppControlOnPermissionChange({ ...OFF })).toBe(true);
    // second grant lands while the first is still running
    expect(y._syncAppControlOnPermissionChange({ ...OFF })).toBe(false);
    release();
    await tick();
    expect(init).toHaveBeenCalledTimes(1);
    expect(y._initializedAppControl).toBe(true);
  });

  it("a rejected init is caught (never an unhandled rejection) and the in-flight flag clears", async () => {
    stubInit(async function () {
      throw new Error("boom");
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y.config.security = { desktopAutomation: true, appControl: true };
    y._syncAppControlOnPermissionChange({ ...OFF });
    await tick();
    expect(y._appControlReinitInFlight).toBe(false);
    expect(y._appControl).toBeUndefined();
    expect(y._initializedAppControl).toBe(false);
  });

  it("updateConfig() triggers the re-init through the real entry point", async () => {
    const init = stubInit(async function () {
      this._initialized = true;
    });
    const y = bareYar({ security: { ...OFF } });
    y._initializedAppControl = false;
    y.updateConfig({ security: { desktopAutomation: true, appControl: true } });
    await tick();
    expect(init).toHaveBeenCalledTimes(1);
    expect(y._appControl).toBeTruthy();
    expect(y.config.security.appControl).toBe(true); // the new security really reached config
  });

  it("updateConfig() with an unrelated change does NOT re-init", async () => {
    const init = stubInit(async function () {
      this._initialized = true;
    });
    const y = bareYar({ security: { ...OFF }, advanced: { a: 1 } });
    y._initializedAppControl = false;
    y.updateConfig({ advanced: { a: 2 } });
    await tick();
    expect(init).not.toHaveBeenCalled();
    expect(y._appControl).toBeUndefined();
  });
});

describe("save-security IPC — hands the new security to the live SDK", () => {
  function fresh(overrides = {}) {
    delete require.cache[require.resolve(IPC)];
    const mod = require(IPC);
    const handlers = new Map();
    const ipc = { handle: (n, f) => handlers.set(n, f), removeHandler: (n) => handlers.delete(n) };
    const cfg = { security: { ...OFF } };
    const deps = {
      loadConfig: vi.fn(() => cfg),
      saveConfig: vi.fn(() => ({ success: true })),
      telemetry: { logEvent: vi.fn() },
      HQ_CONFIG: { name: "T", version: "0", buildId: "t", dataDir: "/tmp" },
      getMemorySystem: vi.fn(() => null),
      fs: require("fs"),
      path: require("path"),
      mainWindow: null,
      ...overrides,
    };
    mod.registerSecurityConfigHandlers(ipc, deps);
    return { h: (n) => handlers.get(n), cfg, deps };
  }

  it("grants → calls relay.yar.updateConfig with the merged security", async () => {
    const updateConfig = vi.fn();
    global.YOY_GET_RELAY = () => ({ config: {}, yar: { updateConfig } });
    const { h, cfg } = fresh();
    // the real handler is `async (event, security) => …` — await it like ipc does
    await h("save-security")(null, { desktopAutomation: true, appControl: true });
    expect(updateConfig).toHaveBeenCalledTimes(1);
    expect(updateConfig.mock.calls[0][0].security).toMatchObject({ desktopAutomation: true, appControl: true });
    // merged, not replaced
    expect(cfg.security.desktopAutomation).toBe(true);
  });

  it("still succeeds when there is no live relay (headless / no SDK yet)", async () => {
    delete global.YOY_GET_RELAY;
    const { h } = fresh();
    await expect(h("save-security")(null, { appControl: true })).resolves.toMatchObject({ success: true });
  });

  it("a throwing updateConfig never fails the save", async () => {
    global.YOY_GET_RELAY = () => ({
      yar: {
        updateConfig: () => {
          throw new Error("sdk down");
        },
      },
    });
    const { h, deps } = fresh();
    const r = await h("save-security")(null, { appControl: true });
    expect(deps.saveConfig).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ success: true });
  });
});
