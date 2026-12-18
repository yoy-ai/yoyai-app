// p3-account-ipc-registration-not-hostage.test.js
// ROW 20 — src/ipc/account-system.js: the account surface must never be a
// partial init. launch 20.0 split Phase 2 (registration) apart from Phase 3
// (fallible boot), so an `accountManager.initialize()` rejection can no longer
// un-register anything. That half is pinned by launch-account-boot-order T1.
//
// What is STILL hostage (this file): Phase 2 itself is ONE try block. A throw
// from _registerAccountIpc (line 67) skips lines 68-75 → hq:daily-report,
// diagnostics:export-local AND account:boot-state are never registered, so the
// renderer cannot even read back that the boot degraded.
//
// Contract pinned here (all app-level, no model in the loop):
//   T1  accountManager.initialize rejects => every named channel STILL registered
//       (Charles' literal acceptance; already fixed by launch 20.0 — guards the
//        regression) + catch records WHICH step failed
//   T2  registerAccountHandlers throws (=> _registerAccountIpc throws) =>
//       hq:daily-report / diagnostics:export-local / account:boot-state must
//       STILL be registered, and the failure must name the failing step
//   T3  the degraded state stays readable through account:boot-state even when
//       account-handler wiring failed (single owner for the degraded flag)
//
// Faithfulness note: beta-feedback-ipc-handlers is loaded as the REAL module
// (only `electron` is stubbed), so the four channel names below are the
// product's own strings — not a mirror that can drift.
const Module = require("module");

const { state } = vi.hoisted(() => ({
  state: {
    accountInitReject: null,
    registerAccountThrows: null,
    handles: [], // every ipcMain.handle(channel) call, in order
    registered: [], // which registration helpers actually ran
  },
}));

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getVersion: () => "1.0.0-test", isPackaged: false, getPath: () => "/tmp/row20" },
      ipcMain: {
        handle: (ch) => {
          state.handles.push(ch);
        },
        removeHandler: () => {},
      },
      BrowserWindow: { getAllWindows: () => [] },
      screen: { getPrimaryDisplay: () => ({ size: { width: 1, height: 1 } }) },
    };
  }
  if (request === "../account/account-manager") {
    return {
      AccountManager: class {
        constructor() {}
        async initialize() {
          if (state.accountInitReject) throw state.accountInitReject;
          return { loggedIn: false };
        }
      },
    };
  }
  if (request === "../account/billing-manager") {
    return {
      BillingManager: class {
        constructor() {}
        async initialize() {}
        reconcileOnLaunch() {
          return Promise.resolve();
        }
      },
    };
  }
  if (request === "../account/main-ipc-handlers") {
    // The seam that makes _registerAccountIpc throw (account-system.js:67 -> :3).
    return {
      registerAccountHandlers: () => {
        if (state.registerAccountThrows) throw state.registerAccountThrows;
        state.registered.push("account");
      },
    };
  }
  if (request === "../account/billing-ipc-handlers") {
    return { registerBillingHandlers: () => state.registered.push("billing") };
  }
  if (request === "../account/entitlement-ipc-handlers") {
    return { registerEntitlementHandlers: () => state.registered.push("entitlement") };
  }
  if (request === "../account/pro-heartbeat-boot") {
    return { startProHeartbeat: () => {} };
  }
  if (request === "../account/telemetry-client") {
    return { initInstallTelemetry: () => Promise.resolve() };
  }
  if (request === "../account/admin-launch-readiness") {
    return { registerAdminHandlers: () => ({ ok: true }) };
  }
  if (request === "../account/beta-feedback") {
    return {
      BetaFeedback: class {
        async initialize() {}
      },
    };
  }
  if (request === "../account/feedback-router") {
    return { FeedbackRouter: class {} };
  }
  if (request === "../account/referral-bridge-wiring.js") {
    return {
      attachReferralBridge: () => ({ ok: true }),
      registerReferralBridgeHandlers: () => state.registered.push("refBridge"),
      getSharedBridge: () => ({}),
    };
  }
  if (request === "../account/referral-intake-wiring.js") {
    return { registerReferralIntakeHandlers: () => state.registered.push("refIntake") };
  }
  if (request === "../runtime/runtime-config-reader") {
    return { readConfig: () => ({}) };
  }
  return __origLoad.apply(this, arguments);
};

const HOST = {
  app: { getVersion: () => "1.0.0-test", isPackaged: false },
  ipcMain: {
    handle: (ch) => {
      state.handles.push(ch);
    },
    removeHandler: () => {},
  },
  DATA_DIR: "/tmp/row20-data",
  loadConfig: () => ({}),
  getToolExecutor: () => undefined,
  getMainWindow: () => null,
};

// Charles named these four; account:boot-state is the degraded-state reader.
const REQUIRED = ["beta:stats", "beta:submit", "hq:daily-report", "diagnostics:export-local"];
const ALL = [...REQUIRED, "account:boot-state"];

beforeEach(() => {
  state.accountInitReject = null;
  state.registerAccountThrows = null;
  state.handles = [];
  state.registered = [];
  vi.resetModules();
});

describe("ROW 20 — account IPC registration is never hostage", () => {
  test("T1: accountManager.initialize rejects => all four channels still registered + step named", async () => {
    state.accountInitReject = new Error("corrupt session.json (simulated)");
    const mod = require("../../ipc/account-system.js");
    const session = await mod.initAccountSystem(HOST);

    for (const ch of ALL) {
      expect(state.handles).toContain(ch);
    }
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.some((s) => s.startsWith("account-initialize:"))).toBe(true);
    expect(session.bootState.failedSteps.join(" | ")).toContain("corrupt session.json (simulated)");
  });

  test("T2: registerAccountHandlers throws => hq/diagnostics/boot-state STILL registered", async () => {
    state.registerAccountThrows = new Error("account handler wiring blew up (simulated)");
    const mod = require("../../ipc/account-system.js");
    const session = await mod.initAccountSystem(HOST);

    // hq:daily-report + diagnostics:export-local must NOT be collateral damage
    expect(state.handles).toContain("hq:daily-report");
    expect(state.handles).toContain("diagnostics:export-local");
    // beta handlers live in Phase 3 — they must survive too
    expect(state.handles).toContain("beta:stats");
    expect(state.handles).toContain("beta:submit");
    // and the failure must be recorded with the failing step, not swallowed
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.length).toBeGreaterThan(0);
    expect(session.bootState.failedSteps.join(" | ")).toContain("simulated");
  });

  test("T3: account:boot-state still answers (degraded is readable) after wiring failure", async () => {
    state.registerAccountThrows = new Error("account handler wiring blew up (simulated)");
    const mod = require("../../ipc/account-system.js");
    await mod.initAccountSystem(HOST);

    expect(state.handles).toContain("account:boot-state");
    const viaModule = mod.accountSystemState.bootState;
    expect(viaModule.ok).toBe(false);
    expect(viaModule.failedSteps.join(" | ")).toContain("simulated");
  });
});
