/**
 * IPC critical-path smoke coverage (P3 FinalQA — 2026-11-07)
 *
 * WHY THIS EXISTS
 * P3 coverage census found 27/44 src/ipc modules had ZERO smoke test,
 * carrying ~60% of all registered handlers. This file closes the highest-ROI
 * gaps: the launch-critical, dependency-injected modules that do NOT require
 * 'electron' directly (so they are unit-testable in isolation).
 *
 * SMOKE CONTRACT (not deep behaviour):
 *   1. register() completes without throwing (catches require/export/side-effect crashes)
 *   2. every handler is registered (count > 0, matches expected surface)
 *   3. calling each handler does NOT throw synchronously on a stub dep graph
 *      (catches unguarded destructure / null-deref on the call path).
 *   Long-running async (MCP connect / OAuth polling) is EXPECTED and out of
 *   scope — we do not await it, only guard against unhandled rejections.
 */
const path = require("path");
const SRC = path.join(__dirname, "..", "..", "..");

// ── self-returning stub: callable, property-safe, iterable, non-thenable ──
function stub() {
  const f = function () {
    return stub();
  };
  f[Symbol.toPrimitive] = () => 0;
  f[Symbol.iterator] = function* () {
    yield stub();
  };
  f.toString = () => "[stub]";
  return new Proxy(f, {
    get: (t, k) => (k in t ? t[k] : stub()),
    apply: () => stub(),
    construct: () => stub(),
    getPrototypeOf: () => Object.prototype,
  });
}

function buildIpcMain() {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    on: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: () => {},
    removeAllListeners: () => {},
  };
  return { handlers, ipcMain };
}

function baseDeps() {
  const config = { apiKeys: [], security: { safeMode: false }, advanced: {}, trustedSources: [] };
  return {
    loadConfig: () => config,
    saveConfig: () => ({ success: true }),
    __config: config,
    app: {
      getVersion: () => "test",
      getPath: () => "/tmp",
      getName: () => "yoy-test",
      getAppPath: () => "/tmp",
      relaunch: () => {},
      quit: () => {},
      exit: () => {},
      isPackaged: false,
      whenReady: () => Promise.resolve(),
      requestSingleInstanceLock: () => true,
      setAppUserModelId: () => {},
      on: () => {},
    },
    telemetry: { logEvent: () => {} },
    HQ_CONFIG: {},
    getMemorySystem: stub(),
    getIntegrationManager: stub(),
    getMcpManager: stub(),
    getToolExecutor: stub(),
    integrationManager: stub(),
    oauth: stub(),
    _safetyScanner: stub(),
    // memory-session-handlers dep surface
    loadMemory: stub(),
    searchMemory: stub(),
    memorySystem: stub(),
    getSessionManager: stub(),
    getChatroomRelay: stub(),
    chatroomRelay: stub(),
    checkSecurity: stub(),
    log: stub(),
    dialog: stub(),
    mainWindow: stub(),
    dataDir: "/tmp",
    DATA_DIR: "/tmp",
  };
}

function assertModuleSmoke(name, registerFn, deps, minHandlers) {
  describe(`${name} — IPC smoke`, () => {
    it("registers without throwing", () => {
      const { ipcMain } = buildIpcMain();
      expect(() => registerFn(ipcMain, deps)).not.toThrow();
    });

    it(`registers >= ${minHandlers} handlers`, () => {
      const { handlers, ipcMain } = buildIpcMain();
      registerFn(ipcMain, deps);
      expect(Object.keys(handlers).length).toBeGreaterThanOrEqual(minHandlers);
    });

    it("every handler call does not throw synchronously", () => {
      const { handlers, ipcMain } = buildIpcMain();
      registerFn(ipcMain, deps);
      const names = Object.keys(handlers);
      expect(names.length).toBeGreaterThan(0);
      for (const ch of names) {
        if (deps.__config) deps.__config.trustedSources = []; // reset cross-handler mutation
        const fn = handlers[ch];
        let ret;
        expect(() => {
          ret = fn({}, {});
        }).not.toThrow();
        // swallow async rejections (expected for network/MCP/OAuth stubs)
        if (ret && typeof ret.catch === "function") ret.catch(() => {});
      }
    });
  });
}

// ── 1. security-config-handlers (15 handlers, launch blocker) ──
{
  const { registerSecurityConfigHandlers } = require(path.join(SRC, "src/ipc/security-config-handlers.js"));
  const deps = baseDeps();
  deps.fs = require("fs");
  deps.path = require("path");
  assertModuleSmoke("security-config-handlers", registerSecurityConfigHandlers, deps, 15);
}

// ── 2. channel-connect-handlers (14 handlers, Telegram/channel delivery) ──
{
  const { register } = require(path.join(SRC, "src/ipc/channel-connect-handlers.js"));
  assertModuleSmoke("channel-connect-handlers", register, baseDeps(), 14);
}

// ── 3. plugin-handlers (31 handlers, largest blind spot) ──
{
  const { register } = require(path.join(SRC, "src/ipc/plugin-handlers.js"));
  assertModuleSmoke("plugin-handlers", register, baseDeps(), 31);
}

// ── 4. memory-session-handlers (17 handlers) ──
{
  const { registerMemorySessionHandlers } = require(path.join(SRC, "src/ipc/memory-session-handlers.js"));
  assertModuleSmoke("memory-session-handlers", registerMemorySessionHandlers, baseDeps(), 17);
}

// ── 5. integration-mcp-handlers (27 handlers) ──
{
  const { register } = require(path.join(SRC, "src/ipc/integration-mcp-handlers.js"));
  assertModuleSmoke("integration-mcp-handlers", register, baseDeps(), 27);
}

// ── 6. integration-oauth-handlers (16 handlers) ──
{
  const { registerIntegrationOauthHandlers } = require(path.join(SRC, "src/ipc/integration-oauth-handlers.js"));
  assertModuleSmoke("integration-oauth-handlers", registerIntegrationOauthHandlers, baseDeps(), 16);
}

// ── wave 2: remaining dependency-injected modules (P3 wave-2 census 2026-11-07) ──
{
  const { register } = require(path.join(SRC, "src/ipc/ai-engine-handlers.js"));
  assertModuleSmoke("ai-engine-handlers", register, baseDeps(), 16);
}
{
  // [2026-11-22] autoloop-abort-handlers deleted with deep_work — the channel had no remaining caller.
}
{
  const { register } = require(path.join(SRC, "src/ipc/behaviour-handlers.js"));
  assertModuleSmoke("behaviour-handlers", register, baseDeps(), 2);
}
{
  const { registerTopicHandlers } = require(path.join(SRC, "src/ipc/topic-handlers.js"));
  assertModuleSmoke("topic-handlers", registerTopicHandlers, baseDeps(), 8);
}
{
  const registerPersonalityHandlers = require(path.join(SRC, "src/ipc/personality-handlers.js"));
  assertModuleSmoke("personality-handlers", registerPersonalityHandlers, baseDeps(), 11);
}
{
  const { registerScHandlers } = require(path.join(SRC, "src/ipc/sc-handlers.js"));
  assertModuleSmoke("sc-handlers", registerScHandlers, baseDeps(), 24);
}
{
  const { register } = require(path.join(SRC, "src/ipc/knowledge-handlers.js"));
  assertModuleSmoke("knowledge-handlers", register, baseDeps(), 4);
}
{
  const { registerKbHandlers } = require(path.join(SRC, "src/ipc/kb-handlers.js"));
  const deps = baseDeps();
  deps.BrowserWindow = stub();
  deps.shell = stub();
  assertModuleSmoke("kb-handlers", registerKbHandlers, deps, 17);
}
{
  const { register } = require(path.join(SRC, "src/ipc/memory-skill-handlers.js"));
  assertModuleSmoke("memory-skill-handlers", register, baseDeps(), 6);
}
{
  const { register } = require(path.join(SRC, "src/ipc/update-handlers.js"));
  assertModuleSmoke("update-handlers", register, baseDeps(), 4);
}
{
  const { registerWindowStartupHandlers } = require(path.join(SRC, "src/ipc/window-startup-handlers.js"));
  assertModuleSmoke("window-startup-handlers", registerWindowStartupHandlers, baseDeps(), 9); // was 10; account-navigate-pricing removed with the pricing page (2026-12-12)
}
{
  const { registerRegistryProactiveHandlers } = require(path.join(SRC, "src/ipc/registry-proactive-handlers.js"));
  assertModuleSmoke("registry-proactive-handlers", registerRegistryProactiveHandlers, baseDeps(), 7);
}
