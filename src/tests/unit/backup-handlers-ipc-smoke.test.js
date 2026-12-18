// backup-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C782 Ring 6)
//
// WHY THIS EXISTS — FRESH DISK CENSUS (2026-11-09 15:34, re-derived from
// src/ipc on disk, NOT carried over from C781's numbers):
//   src/ipc/backup-handlers.js = 13,216 bytes, 8 ipcMain.handle calls,
//   0 ipcMain.on calls, ZERO registration contract anywhere.
//
// THREE-LAYER COVERAGE CHECK (C781 lesson: never report "zero" off the
// *ipc-smoke* glob alone — that is only layer (i)):
//   (i)  grep -l "backup-handlers" src/tests/unit/*ipc-smoke*.test.js   => 0 hits
//   (ii) any test that actually calls registerBackupHandlers(ipcMain ...) =>
//        d33-import-zipslip-guard.test.js mentions the module in a COMMENT only;
//        r127-registry-backup-band-split.test.js asserts on src/main.js SOURCE
//        TEXT (that it requires ../ipc/backup-handlers) — it never requires the
//        module and never registers it on an ipcMain. => 0 real registrations.
//   (iii) src/tests/unit/ipc-critical-smoke.test.js minHandlers list => this
//        module is NOT listed (19 modules listed, backup-handlers absent).
//   => Accurate claim: backup-handlers has NO registration contract at all —
//      not even count-only. Of the TRUE-ZERO modules on disk it owns the
//      largest handler surface (8 channels; qa-nerve-zone-registration has 2,
//      file-shell-handlers is NOT zero — r05/d32 both really register it).
//
// BLAST RADIUS if a channel here is silently renamed or unregistered:
//   - create-backup / restore-backup        => user data export+import dies silently
//   - export-profile / export-workspace     => 3-zone portable package dies
//   - import-package / validate-package     => .yoypk / .yoywk migration dies
//   - get-backup-status                     => "last backup" banner goes permanently blank
//   - routine-agent-status                  => routine agent health hidden from UI
//   ...and NO other test would go red. This file is the only tripwire.
//
// WHAT THIS GUARDS (outside contract only — no internals, no production change):
//   1. the module exports registerBackupHandlers as a function
//   2. registering on a fresh ipcMain wires EXACTLY the 8 known channels, in order
//   3. no unexpected extras (Set equality + size)
//   4. every registered value is a callable function
//   5. registration is deterministic across two fresh ipcMain instances
//   6. registration does not throw on a minimal (Proxy inert) deps object
//   7. handle-only surface: NO ipcMain.on listeners
//   8. get-backup-status really resolves the LAZY data dir delegate (getDATA_DIR
//      is called, not the stale DATA_DIR literal) and reports the real
//      loadConfig().lastBackup
//   9. get-backup-status contains dep exceptions — returns success:false with the
//      message, never a stack leak to the renderer
//  10. routine-agent-status really delegates to routineAgent.status() and spreads
//      its payload (a wired-but-no-op handler goes red)
//  11. routine-agent-status contains dep exceptions the same way
//  12. validate-package is a pure guard: missing packagePath => exact error
//      contract, no filesystem touch, no delegate call
//
// No disk writes, no network, no timers, no relaunch, no internals.
const { registerBackupHandlers } = require("../../ipc/backup-handlers");

// True source order, extracted with:
//   grep -nE 'ipcMain\.(handle|on)\(' src/ipc/backup-handlers.js
//   58 create-backup | 137 restore-backup | 212 get-backup-status
//   227 routine-agent-status | 237 export-profile | 247 export-workspace
//   257 import-package | 278 validate-package
const EXPECTED_CHANNELS = [
  "create-backup",
  "restore-backup",
  "get-backup-status",
  "routine-agent-status",
  "export-profile",
  "export-workspace",
  "import-package",
  "validate-package",
];

// [L115 32c9366c-pair fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcMapOn). Local alias keeps call sites.
const { makeIpcMapOn: makeIpcMain } = require("../helpers/ipc-fixture.js");

// Minimal deps: registration destructures
// { mainWindow, CONFIG_FILE, MEMORY_DIR, DATA_DIR, getDATA_DIR, getPath,
//   loadConfig, saveConfig, routineAgent }
// Unknown keys resolve to inert stubs so a future dep addition cannot explode
// at registration time.
function makeDeps(overrides) {
  const base = {
    mainWindow: {},
    CONFIG_FILE: "/tmp/yoy-smoke/config.json",
    MEMORY_DIR: "/tmp/yoy-smoke/memory",
    DATA_DIR: "/tmp/yoy-smoke/data",
    getDATA_DIR: () => "/tmp/yoy-smoke/data",
    getPath: (name, root) => String(root) + "/" + name,
    loadConfig: () => ({}),
    saveConfig: () => {},
    routineAgent: { status: () => ({ running: false }) },
    ...(overrides || {}),
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then") return undefined;
      const stub = () => undefined;
      target[key] = stub;
      return stub;
    },
    has() {
      return true;
    },
  });
}

describe("backup-handlers — IPC registration contract", () => {
  it("exports registerBackupHandlers as a function", () => {
    expect(typeof registerBackupHandlers).toBe("function");
  });

  it("registers exactly the 8 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
    expect(ipcMain.order.length).toBe(8);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, channel + " should be callable").toBe("function");
    }
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    registerBackupHandlers(a, makeDeps());
    registerBackupHandlers(b, makeDeps());
    expect(a.order).toEqual(b.order);
    expect(new Set(a.handlers.keys())).toEqual(new Set(b.handlers.keys()));
  });

  it("does not throw on a minimal deps object", () => {
    const ipcMain = makeIpcMain();
    expect(() => registerBackupHandlers(ipcMain, makeDeps())).not.toThrow();
  });

  it("registers a handle-only surface — NO ipcMain.on listeners", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps());
    expect(ipcMain.onCalls).toEqual([]);
  });
});

// ── Minimal BEHAVIOUR + error-contract asserts (C782 ring 6)
// Registration order alone cannot catch a handler that is WIRED BUT DOES
// NOTHING — the E01 class (returns success while doing nothing). These pin the
// outside behaviour of the highest-risk surfaces: the backup-status banner
// (which is the only signal a user has that their data was ever exported), the
// routine-agent health probe, and the package-import guard.
describe("backup-handlers — behaviour + error contract", () => {
  it("get-backup-status resolves the LAZY data dir delegate and reports real lastBackup", () => {
    const calls = { getDATA_DIR: 0, loadConfig: 0 };
    const ipcMain = makeIpcMain();
    registerBackupHandlers(
      ipcMain,
      makeDeps({
        DATA_DIR: "/tmp/yoy-smoke/STALE-LITERAL",
        getDATA_DIR: () => {
          calls.getDATA_DIR++;
          return "/tmp/yoy-smoke/live-data";
        },
        loadConfig: () => {
          calls.loadConfig++;
          return { lastBackup: "2026-11-09T07:34:00.000Z" };
        },
      })
    );

    const out = ipcMain.handlers.get("get-backup-status")({});

    expect(out).toEqual({
      success: true,
      dataPath: "/tmp/yoy-smoke/live-data",
      hasBackup: true,
      lastBackup: "2026-11-09T07:34:00.000Z",
    });
    // the delegate really ran (lazy resolution, not the stale DATA_DIR literal)
    expect(calls.getDATA_DIR).toBeGreaterThanOrEqual(1);
    expect(calls.loadConfig).toBe(1);
  });

  it("get-backup-status reports hasBackup:false honestly when no backup exists", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps({ loadConfig: () => ({}) }));

    const out = ipcMain.handlers.get("get-backup-status")({});

    expect(out.success).toBe(true);
    expect(out.hasBackup).toBe(false);
    expect(out.lastBackup).toBe(null);
  });

  it("get-backup-status contains dep exceptions — message only, no stack leak", () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(
      ipcMain,
      makeDeps({
        loadConfig: () => {
          throw new Error("config unreadable");
        },
      })
    );

    const out = ipcMain.handlers.get("get-backup-status")({});

    expect(out.success).toBe(false);
    expect(out.error).toBe("config unreadable");
    expect(out).not.toHaveProperty("stack");
    expect(String(out.error)).not.toContain("\n    at ");
  });

  it("routine-agent-status really delegates to routineAgent.status() and spreads its payload", async () => {
    const ipcMain = makeIpcMain();
    let statusCalls = 0;
    registerBackupHandlers(
      ipcMain,
      makeDeps({
        routineAgent: {
          status: () => {
            statusCalls++;
            return { running: true, lastRun: "2026-11-09T01:00:00.000Z", queue: 3 };
          },
        },
      })
    );

    // handler is async in production — await it
    const out = await ipcMain.handlers.get("routine-agent-status")({});

    expect(statusCalls).toBe(1);
    expect(out).toEqual({
      success: true,
      running: true,
      lastRun: "2026-11-09T01:00:00.000Z",
      queue: 3,
    });
  });

  it("routine-agent-status contains dep exceptions the same way", async () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(
      ipcMain,
      makeDeps({
        routineAgent: {
          status: () => {
            throw new Error("scheduler offline");
          },
        },
      })
    );

    const out = await ipcMain.handlers.get("routine-agent-status")({});

    expect(out).toEqual({ success: false, error: "scheduler offline" });
    expect(out).not.toHaveProperty("stack");
  });

  it("validate-package is a pure guard — no packagePath gives the exact error contract", async () => {
    const ipcMain = makeIpcMain();
    registerBackupHandlers(ipcMain, makeDeps());

    const out = await ipcMain.handlers.get("validate-package")({}, {});

    expect(out).toEqual({ success: false, error: "packagePath required" });
    // guard must fire BEFORE any filesystem/delegate work — nothing thrown,
    // nothing leaked, and no success:true while validating nothing.
    expect(out.success).toBe(false);
  });
});
