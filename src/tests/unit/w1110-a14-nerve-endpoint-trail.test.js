/**
 * W1110-A14 — "the nerve bus could not report its own death"
 *
 * Five expected-path catches in nerve-endpoints-groups.js destroyed their error
 * outright: the desktop notify, the TTS status probe, the extraction-router
 * require, the extraction health probe and the integration-drift check. The
 * consequence was invisible, not loud: an endpoint stops answering forever and
 * nothing in any log says why — the exact shape of the 25-day silent extraction
 * starvation (8/24→9/18) that this module was written to make impossible.
 *
 * Contract pinned here:
 *   A14-1  nerve-status UI death reaches the log (not the void)
 *   A14-2  …but only ONCE per process — a 60s/1h/6h tick must not flood
 *   A14-3  voice probe throw is reported AND the OS-voice heartbeat is unchanged
 *   A14-4  a missing extraction router is reported (heal chain can only say
 *          "router unavailable" otherwise)
 *   A14-5  a throwing health probe is reported and NEVER faked into a heartbeat
 *          (a starving pipeline must not be able to look fresh)
 *   A14-6  an hourly drift throw is reported once
 *   A14-7  happy path stays silent (noise floor = 0 new warns)
 *   A14-8  _trailOnce dedupe/count contract
 *
 * Hermetic: Module._load is intercepted for electron / nerve-bus / logger /
 * router / health-drift. No network, no real Electron, no real bus.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import path from "node:path";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GROUPS = path.resolve(__dirname, "../../chatroom/nerve-endpoints-groups.js");

// ── stubs ───────────────────────────────────────────────────────────────
const warns = [];
const stubLogger = {
  warn: (...a) => warns.push(a.map((x) => (x && x.message) || String(x)).join(" ")),
  debug: () => {},
  info: () => {},
  error: () => {},
  log: () => {},
};
const heartbeats = [];
const errorEvents = [];
const warnEvents = [];
const registers = {};
const handlers = {};
const stubBus = {
  register: (name, cfg) => {
    registers[name] = cfg;
  },
  heartbeat: (name, meta) => heartbeats.push([name, meta]),
  warn: (name, msg, meta) => warnEvents.push([name, msg, meta]),
  error: (name, msg, meta) => errorEvents.push([name, msg, meta]),
  on: (ev, fn) => {
    (handlers[ev] = handlers[ev] || []).push(fn);
  },
};
const electronHolder = { BrowserWindow: { getAllWindows: () => [] } };
const routerHolder = { mod: null, throwOnRequire: false };
const driftHolder = { mod: null };

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronHolder;
  if (request === "./nerve-bus") {
    return { nerveBus: stubBus, STATUS: { HEALTHY: "healthy", DEGRADED: "degraded", FAILED: "failed" } };
  }
  if (request === "../runtime/logger.js" || request === "../runtime/logger") return stubLogger;
  if (request.includes("internal-provider-router")) {
    if (routerHolder.throwOnRequire) throw new Error("simulated missing native dep");
    return routerHolder.mod;
  }
  if (request.includes("integrations/health-drift")) return driftHolder.mod;
  return origLoad.call(this, request, parent, isMain);
};

const groups = nodeRequire(GROUPS);

function reset() {
  warns.length = 0;
  heartbeats.length = 0;
  errorEvents.length = 0;
  warnEvents.length = 0;
  for (const k of Object.keys(registers)) delete registers[k];
  for (const k of Object.keys(handlers)) delete handlers[k];
  groups._trailReset();
  routerHolder.mod = null;
  routerHolder.throwOnRequire = false;
  driftHolder.mod = null;
  electronHolder.BrowserWindow = { getAllWindows: () => [] };
}

beforeEach(() => {
  reset();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  Module._load = origLoad;
});

const DEAD_NOTIFY = () => {
  throw new Error("Object has been destroyed (webContents)");
};

describe("W1110-A14 — nerve endpoint wiring deaths become visible (bounded)", () => {
  it("A14-1 nerve-status UI death reaches the log instead of vanishing", () => {
    groups.wireNotificationBridge({ _notifyDesktop: DEAD_NOTIFY });
    const onStatus = handlers["status-change"][0];
    expect(typeof onStatus).toBe("function");

    onStatus({ name: "extraction", from: "healthy", to: "degraded", error: "silent 3d" });

    const hit = warns.filter((w) => /nerve-status UI notify dropped/.test(w));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatch(/webContents/); // the REASON survives, not just the fact
  });

  it("A14-2 …is bounded to ONE warn per process while failures keep counting", () => {
    groups.wireNotificationBridge({ _notifyDesktop: DEAD_NOTIFY });
    const onStatus = handlers["status-change"][0];

    for (let i = 0; i < 6; i++) {
      onStatus({ name: "extraction", from: "healthy", to: "degraded", error: `e${i}` });
    }

    expect(warns.filter((w) => /nerve-status UI notify dropped/.test(w))).toHaveLength(1);
    expect(groups._trailState().counts["notify-status"]).toBe(6);
  });

  it("A14-3 voice probe throw is reported AND the OS-voice heartbeat is unchanged", async () => {
    electronHolder.BrowserWindow = {
      getAllWindows: () => [
        {
          webContents: {
            executeJavaScript: () => {
              throw new Error("ipc unavailable");
            },
          },
        },
      ],
    };

    groups.wireVoiceEndpoint({});
    await vi.advanceTimersByTimeAsync(60_000);

    const hit = warns.filter((w) => /voice probe threw/.test(w));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatch(/ipc unavailable/);

    // Behaviour preserved byte-for-byte: OS voice is still reported ready.
    const readyBeat = heartbeats.find(([n, m]) => n === "voice" && m && m.state === "ready" && m.engine === "os-voice");
    expect(readyBeat).toBeTruthy();
  });

  it("A14-4 a missing extraction router is reported (heal chain would be a no-op)", () => {
    routerHolder.throwOnRequire = true;

    groups.wireExtractEndpoint({});

    const hit = warns.filter((w) => /extraction router unavailable/.test(w));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatch(/simulated missing native dep/);
    // Endpoint still registers — registration behaviour is unchanged.
    expect(registers["extraction"]).toBeTruthy();
  });

  it("A14-5 throwing health probe is reported and NEVER faked into a heartbeat", () => {
    routerHolder.mod = {
      getExtractionHealth: () => {
        throw new Error("router booting");
      },
    };

    groups.wireExtractEndpoint({});

    expect(warns.filter((w) => /extraction health probe threw/.test(w))).toHaveLength(1);
    // A starving pipeline must not be able to look fresh.
    expect(heartbeats.filter(([n]) => n === "extraction")).toHaveLength(0);
    expect(registers["extraction"].heartbeatTimeoutMs).toBe(3 * 86400_000);
  });

  it("A14-6 hourly integration-drift throw is reported once", async () => {
    driftHolder.mod = {
      checkIntegrationHealth: () => {},
      getIntegrationHealthStatus: () => {
        throw new Error("drift offline");
      },
    };

    groups.wireIntegrationDriftEndpoint({
      integrationManager: { getConfiguredIntegrationIds: () => ["slack"] },
    });

    await vi.advanceTimersByTimeAsync(3600_000);
    await vi.advanceTimersByTimeAsync(3600_000);

    const hit = warns.filter((w) => /connector drift unobservable/.test(w));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatch(/drift offline/);
  });

  it("A14-7 happy path emits zero new warns (noise floor)", async () => {
    routerHolder.mod = { getExtractionHealth: () => ({ healthy: true, silentDays: 0 }) };
    driftHolder.mod = {
      checkIntegrationHealth: () => {},
      getIntegrationHealthStatus: () => ({ slack: { status: "ok" } }),
    };
    electronHolder.BrowserWindow = {
      getAllWindows: () => [{ webContents: { executeJavaScript: async () => ({}) } }],
    };

    groups.wireNotificationBridge({ _notifyDesktop: () => {} });
    handlers["status-change"][0]({ name: "voice", from: "healthy", to: "healthy", error: null });
    groups.wireExtractEndpoint({});
    groups.wireVoiceEndpoint({});
    groups.wireIntegrationDriftEndpoint({
      integrationManager: { getConfiguredIntegrationIds: () => ["slack"] },
    });

    await vi.advanceTimersByTimeAsync(3600_000);

    expect(warns).toHaveLength(0);
    expect(heartbeats.some(([n]) => n === "extraction")).toBe(true);
    expect(heartbeats.some(([n]) => n === "voice")).toBe(true);
    expect(heartbeats.some(([n, m]) => n === "integration-drift" && m && m.allHealthy === true)).toBe(true);
  });

  it("A14-8 _trailOnce contract: first true, then false, counts every occurrence", () => {
    expect(groups._trailOnce("k")).toBe(true);
    expect(groups._trailOnce("k")).toBe(false);
    expect(groups._trailOnce("k")).toBe(false);
    expect(groups._trailState().counts.k).toBe(3);
    expect(groups._trailState().seen).toContain("k");
    groups._trailReset();
    expect(groups._trailState().counts.k).toBeUndefined();
    expect(groups._trailOnce("k")).toBe(true);
  });
});
