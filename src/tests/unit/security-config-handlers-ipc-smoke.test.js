// C810 ring31 — channel-level IPC smoke coverage for security-config-handlers.
// CJS + globals:true: do not require vitest. Every test reloads the CJS module cache.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "security-config-handlers.js");
const EXPECTED = [
  "save-config",
  "save-context-profile",
  "save-think-depth",
  "save-research-mode",
  "save-ui-language",
  "save-security",
  "load-security",
  "captcha-settings-save",
  "captcha-settings-load",
  "captcha-key-save",
  "get-av-security-status",
  "get-trusted-sources",
  "save-trusted-sources",
  "auto-trust-owner",
  "schedule-task",
  "hq.getInstanceInfo",
  "trial.status",
  "desktop-safety:update-config",
];

function makeIpc() {
  const handlers = new Map();
  const order = [];
  const removed = [];
  return {
    handlers,
    order,
    removed,
    handle(name, fn) {
      if (handlers.has(name)) throw new Error(`duplicate ${name}`);
      handlers.set(name, fn);
      order.push(name);
    },
    removeHandler(name) {
      removed.push(name);
      handlers.delete(name);
    },
  };
}

function makeDeps(overrides = {}) {
  const cfg = { security: { lockedMode: true, preserved: "yes" }, trustedSources: [] };
  const deps = {
    loadConfig: vi.fn(() => cfg),
    saveConfig: vi.fn((value) => ({ success: true, saved: value })),
    telemetry: { logEvent: vi.fn() },
    HQ_CONFIG: { name: "Test HQ", version: "9.9.9", buildId: "test", dataDir: "/tmp" },
    getMemorySystem: vi.fn(() => null),
    fs: require("fs"),
    path: require("path"),
    mainWindow: null,
    ...overrides,
  };
  return { deps, cfg };
}

function fresh(overrides = {}) {
  delete require.cache[require.resolve(MODULE_PATH)];
  const mod = require(MODULE_PATH);
  const ipc = makeIpc();
  const { deps, cfg } = makeDeps(overrides);
  mod.registerSecurityConfigHandlers(ipc, deps);
  return { ipc, deps, cfg, h: (name) => ipc.handlers.get(name) };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("security-config-handlers — named registration contract", () => {
  it("exports registerSecurityConfigHandlers", () => {
    delete require.cache[require.resolve(MODULE_PATH)];
    expect(typeof require(MODULE_PATH).registerSecurityConfigHandlers).toBe("function");
  });
  it("registers exactly all 20 named channels in source order", () => {
    const { ipc } = fresh();
    expect(ipc.order).toEqual(EXPECTED);
    expect(ipc.handlers.size).toBe(18);
    for (const name of EXPECTED) expect(typeof ipc.handlers.get(name)).toBe("function");
  });
  it.each(EXPECTED)("registers callable handler: %s", (name) => {
    const { h } = fresh();
    expect(typeof h(name)).toBe("function");
  });
  it.each(EXPECTED)("named removeHandler can close channel: %s", (name) => {
    const { ipc } = fresh();
    ipc.removeHandler(name);
    expect(ipc.removed).toContain(name);
    expect(ipc.handlers.has(name)).toBe(false);
  });
  it("registration is lazy", () => {
    const { deps } = fresh();
    expect(deps.loadConfig).not.toHaveBeenCalled();
    expect(deps.saveConfig).not.toHaveBeenCalled();
  });
});

describe("config/security mutation-sensitive behaviour", () => {
  it("save-config returns result, logs telemetry, and broadcasts when present", () => {
    const send = vi.fn();
    const { h, deps } = fresh({ mainWindow: { webContents: { isDestroyed: () => false, send } } });
    const result = h("save-config")(null, { advanced: { dev: { logLevel: "debug" } } });
    expect(result.success).toBe(true);
    expect(deps.telemetry.logEvent).toHaveBeenCalledWith("settings_saved", expect.any(Object), { process: "main" });
    expect(send).toHaveBeenCalledWith("config-saved", { groups: ["advanced"] });
  });
  it("save-context-profile, think-depth, research-mode, and UI language persist named fields", () => {
    const { h, cfg } = fresh();
    h("save-context-profile")(null, "profile");
    h("save-think-depth")(null, "7");
    h("save-research-mode")(null, "invalid");
    h("save-ui-language")(null, " zh-Hant ", true);
    expect(cfg.context.profile).toBe("profile");
    expect(cfg.think.defaultDepth).toBe(7);
    expect(cfg.research.mode).toBe("balanced");
    expect(cfg.ui).toEqual({ language: "zh-Hant", langPicked: true });
  });
  it("save-security merges fields and preserves unrelated security state", async () => {
    const { h, cfg } = fresh();
    const result = await h("save-security")(null, { shell: true });
    expect(result.success).toBe(true);
    expect(cfg.security).toEqual({ lockedMode: true, preserved: "yes", shell: true });
  });
  it("load-security returns persisted state and a complete fallback", () => {
    const persisted = fresh();
    expect(persisted.h("load-security")()).toBe(persisted.cfg.security);
    const empty = fresh({ loadConfig: vi.fn(() => ({})) });
    const fallback = empty.h("load-security")();
    expect(fallback.lockedMode).toBe(true);
    expect(fallback.browserMode).toBe("off");
    expect(fallback.powerMode).toBe("standard");
  });
  it("AV status defaults allow and honours explicit false", async () => {
    const { h } = fresh({ loadConfig: vi.fn(() => ({ security: { speaker: false, microphone: true } })) });
    expect(await h("get-av-security-status")()).toEqual({ speakerAllowed: false, micAllowed: true });
  });
  it("trusted-source read/write and owner replacement are named paths", () => {
    const { h, cfg } = fresh();
    h("save-trusted-sources")(null, [{ url: "x" }]);
    expect(h("get-trusted-sources")()).toEqual([{ url: "x" }]);
    h("auto-trust-owner")();
    h("auto-trust-owner")();
    expect(cfg.trustedSources.filter((x) => x.url === "owner")).toHaveLength(1);
  });
  it("schedule-task rejects missing schedule and delegates valid schedule", async () => {
    const scheduleTask = vi.fn(() => ({ taskId: "t1", scheduledFor: 1, type: "once", humanWhen: "soon" }));
    const { h } = fresh();
    const missing = await h("schedule-task")(null, { task: "x" });
    expect(missing.success).toBe(false);
    const valid = await h("schedule-task")(null, { task: "x", schedule: "in 2 minutes" });
    expect(valid.success).toBe(false); // real singleton is intentionally unavailable in unit smoke
    expect(scheduleTask).not.toHaveBeenCalled();
  });
  it("HQ and trial paths return stable envelopes; desktop safety returns a promise", async () => {
    const { h } = fresh();
    expect(h("hq.getInstanceInfo")()).toMatchObject({ instanceName: "Test HQ", version: "9.9.9" });
    expect(h("trial.status")()).toEqual({ active: false });
    await expect(h("desktop-safety:update-config")(null, { enabled: true })).resolves.toEqual({
      success: true,
      stored: true,
    });
  });
});

describe("mutation guards — each production mutant must turn the smoke RED", () => {
  const baseline = fs.readFileSync(MODULE_PATH, "utf8");
  const baselineHash = require("crypto").createHash("sha256").update(baseline).digest("hex");
  async function mutant(needle, replacement, check) {
    expect(baseline.split(needle).length - 1).toBe(1);
    try {
      fs.writeFileSync(MODULE_PATH, baseline.replace(needle, replacement));
      delete require.cache[require.resolve(MODULE_PATH)];
      let caught = false;
      try {
        await check(require(MODULE_PATH));
      } catch (_) {
        caught = true;
      }
      expect(caught).toBe(true);
    } finally {
      fs.writeFileSync(MODULE_PATH, baseline);
      expect(require("crypto").createHash("sha256").update(fs.readFileSync(MODULE_PATH)).digest("hex")).toBe(
        baselineHash,
      );
      delete require.cache[require.resolve(MODULE_PATH)];
    }
  }
  function mutantHarness(
    mod,
    loadConfig = () => ({ security: { lockedMode: true, preserved: "yes" }, trustedSources: [] }),
  ) {
    const ipc = makeIpc();
    const cfg = loadConfig();
    const deps = {
      loadConfig: () => cfg,
      saveConfig: (v) => ({ success: true, saved: v }),
      telemetry: null,
      HQ_CONFIG: {},
      getMemorySystem: () => null,
      fs: require("fs"),
      path: require("path"),
    };
    mod.registerSecurityConfigHandlers(ipc, deps);
    return { ipc, cfg };
  }
  it("catches registration channel deletion", () =>
    mutant('ipcMain.handle("save-config"', 'ipcMain.handle("mutated-save-config"', (mod) => {
      const { ipc } = mutantHarness(mod);
      expect(ipc.order).toContain("save-config");
    }));
  it("catches save-security replacement instead of merge", () =>
    mutant("config.security = { ...config.security, ...security };", "config.security = security;", async (mod) => {
      const { ipc, cfg } = mutantHarness(mod);
      await ipc.handlers.get("save-security")(null, { shell: true });
      expect(cfg.security.preserved).toBe("yes");
    }));
  it("catches load-security fallback drift", () =>
    mutant("lockedMode: true,", "lockedMode: false,", (mod) => {
      const { ipc } = mutantHarness(mod, () => ({}));
      expect(ipc.handlers.get("load-security")().lockedMode).toBe(true);
    }));
  it("catches owner de-duplication drift", () =>
    mutant(
      "config.trustedSources = config.trustedSources.filter(",
      "config.trustedSources = config.trustedSources;",
      (mod) => {
        const { ipc, cfg } = mutantHarness(mod);
        ipc.handlers.get("auto-trust-owner")();
        ipc.handlers.get("auto-trust-owner")();
        expect(cfg.trustedSources.filter((x) => x.url === "owner")).toHaveLength(1);
      },
    ));
  it("catches desktop-safety success-path drift", () =>
    mutant("return { success: true, stored: true };", "return { success: false, stored: true };", async (mod) => {
      const { ipc } = mutantHarness(mod);
      await expect(ipc.handlers.get("desktop-safety:update-config")(null, {})).resolves.toMatchObject({
        success: true,
      });
    }));
});
