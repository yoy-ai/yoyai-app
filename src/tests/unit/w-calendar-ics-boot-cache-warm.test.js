import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Guard — the ICS calendar event cache MUST be warmed at boot.
 *
 * DEFECT this pins (found 2026-12-24):
 *   A user with ONLY a secret ICS feed (config.calendar.icsUrl, no OAuth, no
 *   connector) had:
 *     - boot hydration working (whenready-init-core assigns global + inits
 *       calendar-intelligence with the config), and
 *     - the ICS feed itself reachable (2 real events fetched live),
 *   but the events cache was EMPTY after every restart (peekCachedEvents() = []).
 *   getCalendarSituation() answers "" on a cold cache — the first prompt /
 *   briefing after a restart therefore showed NO calendar line at all.
 *   The existing CalendarDriveSync boot warm is a no-op for ICS-only users
 *   because getCalendarSync() returns null (no connector).
 *
 * CONTRACT (non-fatal — startup must always continue):
 *   - when isConnected() is true, getUpcomingEvents() is called once in the
 *     background right after init;
 *   - when isConnected() is false, it is never called;
 *   - a rejecting / throwing getUpcomingEvents never breaks boot.
 *
 * Behavioural, not screenshot-of-source: the real module is executed with the
 * sibling require surface stubbed through Module._load (same harness as
 * w-drive-sync-boot-warm.test.js).
 */

const nodeRequire = createRequire(import.meta.url);
const Module = nodeRequire("node:module");
const TARGET = path.resolve(__dirname, "../../main/whenready-init-core.js");

const calendarStub = {
  initCalendarIntelligence: vi.fn(),
  isConnected: vi.fn(() => true),
  getUpcomingEvents: vi.fn(async () => ({ success: true, events: [] })),
};

const stub = {
  "../calendar/calendar-intelligence": calendarStub,
  "../config-store": {
    loadConfig: () => ({ calendar: { icsUrl: "https://calendar.example/secret.ics" } }),
  },
  "../runtime/data-migration": { runMigration: () => {} },
  "../ai/session-manager": {
    SessionManager: class {
      startSession() {}
      getStatus() {
        return { sessionId: "tok-ics-warm" };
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
  const dataDir = path.join(os.tmpdir(), "yoy-icswarm-" + process.pid + "-no-such-dir");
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

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const globalsSnapshot = {
  _memoryReady: global._memoryReady,
  mcpManager: global.mcpManager,
  pluginSlotManager: global.pluginSlotManager,
  calendarIntelligence: global.calendarIntelligence,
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
  vi.clearAllMocks();
  calendarStub.isConnected.mockImplementation(() => true);
  calendarStub.getUpcomingEvents.mockImplementation(async () => ({ success: true, events: [] }));
  global._memoryReady = globalsSnapshot._memoryReady;
  if (globalsSnapshot.mcpManager === undefined) delete global.mcpManager;
  else global.mcpManager = globalsSnapshot.mcpManager;
  if (globalsSnapshot.pluginSlotManager === undefined) delete global.pluginSlotManager;
  else global.pluginSlotManager = globalsSnapshot.pluginSlotManager;
  if (globalsSnapshot.calendarIntelligence === undefined) delete global.calendarIntelligence;
  else global.calendarIntelligence = globalsSnapshot.calendarIntelligence;
});

function loadFactory() {
  delete nodeRequire.cache[nodeRequire.resolve(TARGET)];
  return nodeRequire(TARGET);
}

describe("ICS calendar cache warm at boot", () => {
  it("warms the upcoming-events cache once when the calendar is connected", async () => {
    installRequireStubs();
    await expect(loadFactory()(makeCtx())()).resolves.toBeUndefined();
    await tick();

    expect(calendarStub.initCalendarIntelligence).toHaveBeenCalled();
    expect(calendarStub.getUpcomingEvents).toHaveBeenCalledTimes(1);
    expect(calendarStub.getUpcomingEvents).toHaveBeenCalledWith({ daysAhead: 14, maxResults: 5 });
  });

  it("does not warm when no calendar is connected", async () => {
    calendarStub.isConnected.mockImplementation(() => false);
    installRequireStubs();
    await expect(loadFactory()(makeCtx())()).resolves.toBeUndefined();
    await tick();

    expect(calendarStub.getUpcomingEvents).not.toHaveBeenCalled();
  });

  it("non-fatal when the warm rejects — boot still resolves", async () => {
    calendarStub.getUpcomingEvents.mockImplementation(async () => {
      throw new Error("ics fetch failed");
    });
    installRequireStubs();
    await expect(loadFactory()(makeCtx())()).resolves.toBeUndefined();
    await tick();
    expect(calendarStub.getUpcomingEvents).toHaveBeenCalledTimes(1);
  });

  it("source pin: the ICS warm block is connected-guarded and fully caught", () => {
    const SRC = fs.readFileSync(TARGET, "utf8");
    expect(SRC).toMatch(/ICS CACHE WARM/);
    expect(SRC).toMatch(/getUpcomingEvents\(\s*\{\s*daysAhead:\s*14,\s*maxResults:\s*5\s*\}\s*\)/);
    expect(SRC).toMatch(/boot cache warm skipped/);
  });
});
