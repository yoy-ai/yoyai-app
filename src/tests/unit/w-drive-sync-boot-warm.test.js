import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Guard — the calendar/drive incremental sync engine MUST be warmed at boot.
 *
 * DEFECT this pins (found 2026-12-23):
 *   CalendarDriveSync (src/calendar/calendar-drive-sync.js) is only ever built
 *   lazily from a connector's calendarSyncProvider — i.e. the first time the
 *   LLM actually reads calendar/drive data. Consequence:
 *     - after every restart the cache state file
 *       (calendar-drive-sync-state.json) does not exist yet,
 *     - the very first read pays a full API round-trip, and
 *     - the user-situation registry has zero calendar/drive facts to report.
 *
 * CONTRACT (non-fatal — startup must always continue):
 *   - initWhenreadyCore() resolves even if getCalendarSync()/syncCalendar()/
 *     syncDrive() throws;
 *   - when a connector IS present, the warm runs once in the background;
 *   - when a connector is NOT present (null), its sync is never called with a
 *     null connector (syncCalendar throws "calendar connector required").
 *
 * Behavioural, not screenshot-of-source: the real module is executed with the
 * sibling require surface stubbed through Module._load (same harness as
 * w1110-a130-whenready-healthdrift-init-failure.test.js).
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
        return { sessionId: "tok-boot-warm" };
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
  "../integrations/health-drift": { initIntegrationHealthDrift: () => ({ started: true }) },
};

function makeCtx(overrides = {}) {
  const dataDir = path.join(os.tmpdir(), "yoy-bootwarm-" + process.pid + "-no-such-dir");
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

// flush setImmediate + the fire-and-forget async warm block
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const globalsSnapshot = {
  _memoryReady: global._memoryReady,
  mcpManager: global.mcpManager,
  pluginSlotManager: global.pluginSlotManager,
};

let restoreLoad = null;

function installRequireStubs() {
  const original = Module._load;
  restoreLoad = () => {
    Module._load = original;
  };
  Module._load = function (request, parent, isMain) {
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

describe("calendar/drive cache warm at boot", () => {
  it("warms calendar + drive once after boot", async () => {
    installRequireStubs();
    const seen = [];
    const engine = {
      calendar: { id: "gcalendar" },
      drive: { id: "google-drive" },
      syncCalendar: vi.fn(async (opts) => {
        seen.push(["cal", opts]);
        return {};
      }),
      syncDrive: vi.fn(async (opts) => {
        seen.push(["drive", opts]);
        return {};
      }),
    };
    const ctx = makeCtx({
      integrationManager: { list: () => [], getCalendarSync: () => engine },
    });

    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    await tick();

    expect(engine.syncCalendar).toHaveBeenCalledTimes(1);
    expect(engine.syncDrive).toHaveBeenCalledTimes(1);
    expect(seen[0][1]).toMatchObject({ lookbackDays: 30 });
  });

  it("never calls a sync for a connector that is not connected", async () => {
    installRequireStubs();
    const engine = {
      calendar: null,
      drive: { id: "google-drive" },
      syncCalendar: vi.fn(async () => ({})),
      syncDrive: vi.fn(async () => ({})),
    };
    const ctx = makeCtx({
      integrationManager: { list: () => [], getCalendarSync: () => engine },
    });

    await loadFactory()(ctx)();
    await tick();

    expect(engine.syncCalendar).not.toHaveBeenCalled();
    expect(engine.syncDrive).toHaveBeenCalledTimes(1);
  });

  it("non-fatal when a sync throws — boot resolves, the other sync still runs", async () => {
    installRequireStubs();
    const engine = {
      calendar: { id: "gcalendar" },
      drive: { id: "google-drive" },
      syncCalendar: vi.fn(async () => {
        throw new Error("calendar connector required");
      }),
      syncDrive: vi.fn(async () => ({})),
    };
    const ctx = makeCtx({
      integrationManager: { list: () => [], getCalendarSync: () => engine },
    });

    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    await tick();

    expect(engine.syncDrive).toHaveBeenCalledTimes(1);
  });

  it("non-fatal when getCalendarSync itself throws — boot still resolves", async () => {
    installRequireStubs();
    const ctx = makeCtx({
      integrationManager: {
        list: () => [],
        getCalendarSync: () => {
          throw new Error("engine unavailable");
        },
      },
    });

    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    await tick();
  });

  it("no integrationManager at all — boot still resolves", async () => {
    installRequireStubs();
    const ctx = makeCtx({ integrationManager: null });
    await expect(loadFactory()(ctx)()).resolves.toBeUndefined();
    await tick();
  });

  it("source pin: the warm block is connector-guarded and fully caught", () => {
    const SRC = fs.readFileSync(TARGET, "utf8");
    expect(SRC).toMatch(/CALENDAR \/ DRIVE CACHE WARM/);
    expect(SRC).toMatch(/typeof _im\.getCalendarSync !== "function"/);
    expect(SRC).toMatch(/syncCalendar\(\s*\{\s*lookbackDays:\s*30\s*\}\s*\)/);
    expect(SRC).toMatch(/syncDrive\(\)/);
  });
});
