import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * w1110-a130 — AME W1110 silent-catch sweep, finding A130
 *
 * DEFECT (src/main/whenready-init-core.js, health-drift section)
 * -------------------------------------------------------------
 *   try {
 *     const { initIntegrationHealthDrift } = require("../integrations/health-drift");
 *     initIntegrationHealthDrift({...});
 *   } catch (_) {}
 *
 * "Wire Integration Health Drift — Midnight Review Phase D" tests configured
 * integrations every 7 days and surfaces failures in the morning brief. The
 * catch was EMPTY, so if the module failed to load (renamed file), or the
 * init threw on a bad dataDir / scheduler wiring, the 7-day test NEVER ran and
 * the morning brief quietly lost its integration-health section — with zero
 * trace in logs, toasts, or any status surface. Two very different worlds
 * ("drift never scheduled" vs "drift ran, nothing wrong") were indistinguishable.
 *
 * CONTRACT AFTER FIX (non-fatal by design — startup must always continue)
 * -----------------------------------------------------------------------
 *  - initWhenreadyCore() must NEVER reject because of a health-drift init throw.
 *  - exactly one console.warn naming the consequence (7-day checks will not run)
 *  - ctx.integrationHealthDriftInitFailed === true  (machine-readable)
 *  - on success the flag is explicitly false, so a probe can tell the two apart
 *  - the catch reads NO field off the thrown value (A128 lesson: a hostile
 *    getter on the error re-throws from inside the handler)
 *
 * Behavioural, not screenshot-of-source: the real module is executed with the
 * whole sibling require surface stubbed through Module._load, so the factory
 * body really runs and really hits the try/catch under test.
 */

const nodeRequire = createRequire(import.meta.url);
const Module = nodeRequire("node:module");
const TARGET = path.resolve(__dirname, "../../main/whenready-init-core.js");

const stub = {
  "../runtime/data-migration": { runMigration: () => {} },
  "../ai/session-manager": {
    SessionManager: class {
      startSession() {}
      getStatus() {
        return { sessionId: "tok-a130" };
      }
    },
  },
  "../mcp/mcp-manager": {
    MCPManager: class {
      constructor() {
        this.servers = new Map();
      }
      initialize() {
        return Promise.resolve();
      }
      on() {}
    },
  },
  "../mcp/plugin-slot-manager": {
    PluginSlotManager: class {
      syncWithMCPManager() {}
    },
  },
  "../mcp/skill-installer": { seedStarterPack: () => ({ installed: 0, skipped: 0 }) },
  "../mcp/open-plugin-layer": {
    OpenPluginLayer: class {
      verifyBoundary() {
        return { status: "OK", issues: [] };
      }
      getStats() {
        return { validPlugins: 0, byType: {} };
      }
    },
  },
  "../capability-probe": { runProbe: () => Promise.resolve() },
};

function makeCtx(overrides = {}) {
  const dataDir = path.join(os.tmpdir(), "yoy-a130-" + process.pid + "-no-such-dir");
  return {
    DATA_DIR: dataDir,
    getPath: () => path.join(dataDir, "mcp"),
    HQ_CONFIG: null,
    initMemorySystem: async () => {},
    initToolExecutor: () => {},
    projectRoot: path.resolve(__dirname, "../../.."),
    memorySystem: { ready: true },
    integrationManager: { list: () => [] },
    initIntegrations: () => {},
    mainWindow: null,
    ...overrides,
  };
}

const globalsSnapshot = {
  _memoryReady: global._memoryReady,
  mcpManager: global.mcpManager,
  pluginSlotManager: global.pluginSlotManager,
};

let restoreLoad = null;

function installRequireStubs(healthDriftFactory) {
  const original = Module._load;
  restoreLoad = () => {
    Module._load = original;
  };
  Module._load = function (request, parent, isMain) {
    if (request === "../integrations/health-drift") {
      return healthDriftFactory();
    }
    if (Object.prototype.hasOwnProperty.call(stub, request)) return stub[request];
    return original.apply(this, arguments);
  };
}

afterEach(() => {
  if (restoreLoad) restoreLoad();
  restoreLoad = null;
  vi.restoreAllMocks();
  global._memoryReady = globalsSnapshot._memoryReady;
  if (globalsSnapshot.mcpManager === undefined) delete global.mcpManager;
  else global.mcpManager = globalsSnapshot.mcpManager;
  if (globalsSnapshot.pluginSlotManager === undefined) delete global.pluginSlotManager;
  else global.pluginSlotManager = globalsSnapshot.pluginSlotManager;
});

function loadFactory() {
  delete nodeRequire.cache[nodeRequire.resolve(TARGET)];
  return nodeRequire(TARGET);
}

describe("A130 — integration health drift init failure is observable, never silent", () => {
  it("A130-1 module load throws: init resolves, warns once with the consequence, flag=true", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installRequireStubs(() => {
      throw new Error("Cannot find module '../integrations/health-drift'");
    });
    const ctx = makeCtx();
    const initWhenreadyCore = loadFactory()(ctx);

    // Contract: non-fatal. A drift-init failure must never abort startup.
    await expect(initWhenreadyCore()).resolves.toBeUndefined();

    const drift = warn.mock.calls.filter((c) => /health drift NOT started/i.test(String(c[0])));
    expect(drift).toHaveLength(1);
    const line = String(drift[0][0]);
    expect(line).toMatch(/7-day integration checks will not run/i);
    expect(line).toMatch(/non-fatal/i);
    expect(ctx.integrationHealthDriftInitFailed).toBe(true);
  });

  it("A130-2 init function throws: same guarantee (load OK, wiring throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installRequireStubs(() => ({
      initIntegrationHealthDrift: () => {
        throw new TypeError("dataDir must be a string");
      },
    }));
    const ctx = makeCtx();
    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    expect(warn.mock.calls.filter((c) => /health drift NOT started/i.test(String(c[0])))).toHaveLength(1);
    expect(ctx.integrationHealthDriftInitFailed).toBe(true);
  });

  it("A130-3 hostile thrown value (getters throw): handler must not re-throw, still warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const hostile = {
      get message() {
        throw new Error("hostile message getter");
      },
      get code() {
        throw new Error("hostile code getter");
      },
      get stack() {
        throw new Error("hostile stack getter");
      },
      toString() {
        throw new Error("hostile toString");
      },
    };
    installRequireStubs(() => ({
      initIntegrationHealthDrift: () => {
        throw hostile;
      },
    }));
    const ctx = makeCtx();
    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    expect(ctx.integrationHealthDriftInitFailed).toBe(true);
    // and the warn itself must not have touched the value
    expect(() => JSON.stringify(warn.mock.calls)).not.toThrow();
  });

  it("A130-4 success path: flag explicitly false, zero health-drift warnings, init called once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = [];
    installRequireStubs(() => ({
      initIntegrationHealthDrift: (opts) => {
        calls.push(opts);
        return { started: true };
      },
    }));
    const ctx = makeCtx();
    await loadFactory()(ctx)();
    expect(calls).toHaveLength(1);
    expect(calls[0].integrationManager).toBe(ctx.integrationManager);
    expect(calls[0].dataDir).toBe(ctx.DATA_DIR);
    expect(ctx.integrationHealthDriftInitFailed).toBe(false);
    expect(warn.mock.calls.filter((c) => /health drift/i.test(String(c[0])))).toHaveLength(0);
  });

  it("A130-5 precondition missing: module never required, nothing fabricated, no warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let required = 0;
    installRequireStubs(() => {
      required += 1;
      return { initIntegrationHealthDrift: () => {} };
    });
    const ctx = makeCtx({ integrationManager: null });
    await loadFactory()(ctx)();
    expect(required).toBe(0);
    expect(ctx.integrationHealthDriftInitFailed).toBeUndefined();
    expect(warn.mock.calls.filter((c) => /health drift/i.test(String(c[0])))).toHaveLength(0);
  });

  it("A130-6 source pin: health-drift catch is never empty and never rethrows", () => {
    const src = fs.readFileSync(TARGET, "utf8");
    const start = src.indexOf("Wire Integration Health Drift");
    expect(start).toBeGreaterThan(-1);
    const zone = src.slice(start, start + 1800);

    // the exact defect shape must be gone
    expect(zone).not.toMatch(/catch\s*\(\s*_?\w*\s*\)\s*\{\s*\}/);
    // the handler surface must be present
    expect(zone).toMatch(/console\.warn\(/);
    expect(zone).toMatch(/integrationHealthDriftInitFailed = true/);
    expect(zone).toMatch(/integrationHealthDriftInitFailed = false/);
    // fire-and-forget startup path: a rethrow here would abort boot
    expect(zone).not.toMatch(/\bthrow\b\s+_e\b/);
  });
});
