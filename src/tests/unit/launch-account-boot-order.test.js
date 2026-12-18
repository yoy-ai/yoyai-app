// launch-account-boot-order.test.js — debt row 186 (score 20.0, LAUNCH BLOCKER)
//
// ROOT CAUSE under test: initAccountSystem wrapped fallible boot (billing
// initialize = Stripe network; account initialize = session-file I/O) in the
// SAME big try as IPC registration. One throw => the catch logged e.message and
// EVERY account/billing/beta/diagnostics handler stayed unregistered — renderer
// buttons died with "Error: No handler registered for 'beta:stats'".
//
// Contract pinned here:
//   T1  account-initialize throws => handlers STILL registered + bootState
//       records WHICH step failed (acceptance a+c of debt row 186)
//   T2  billing-initialize (Stripe network) throws => degrade, later boot steps
//       still run (per-step guards, no shared try)
//   T3  beta handlers receive the LIVE instance (old code passed null while
//       betaFeedback was still null => registerBetaFeedbackHandlers(null)
//       early-returned => beta:* dead even on HEALTHY boots)
//   T4  healthy boot => ok:true, every channel registered, bootState rides the
//       return AND account:boot-state + accountSystemState expose it
const path = require("path");
const Module = require("module");

const { state } = vi.hoisted(() => {
  const state = {
    accountInitReject: null,
    billingInitReject: null,
    ipcHandles: {},
    registered: [],
    betaInstances: [],
    heartbeat: 0,
    betaInitTried: 0,
    routerTried: 0,
    gateFn: null,
    sessionLoggedIn: false, // T2 knob: opens the pre-existing session.loggedIn gate so billing init actually runs
  };
  return { state };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getVersion: () => "1.0.0-test", isPackaged: false },
      ipcMain: { handle: (ch, fn) => { state.ipcHandles[ch] = fn; }, removeHandler: () => {} },
      screen: { getPrimaryDisplay: () => ({ size: { width: 1, height: 1 } }) },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  if (request === "../account/account-manager") {
    return {
      AccountManager: class {
        constructor() {}
        async initialize() {
          if (state.accountInitReject) throw state.accountInitReject;
          return { loggedIn: !!state.sessionLoggedIn };
        }
      },
    };
  }
  if (request === "../account/billing-manager") {
    return {
      BillingManager: class {
        constructor() {}
        async initialize() {
          if (state.billingInitReject) throw state.billingInitReject;
        }
        reconcileOnLaunch() { return Promise.resolve(); }
      },
    };
  }
  if (request === "../account/main-ipc-handlers") {
    return { registerAccountHandlers: () => { state.registered.push("account"); state.ipcHandles["account-sign-in"] = async () => ({}); } };
  }
  if (request === "../account/billing-ipc-handlers") {
    return { registerBillingHandlers: () => { state.registered.push("billing"); state.ipcHandles["billing-get-plans"] = async () => ({}); } };
  }
  if (request === "../account/entitlement-ipc-handlers") {
    return { registerEntitlementHandlers: (fn) => { state.gateFn = fn; state.registered.push("entitlement"); } };
  }
  if (request === "../account/pro-heartbeat-boot") {
    return { startProHeartbeat: () => { state.heartbeat++; } };
  }
  if (request === "../account/telemetry-client") {
    return { initInstallTelemetry: () => Promise.resolve() };
  }
  if (request === "../account/beta-feedback-ipc-handlers") {
    return {
      // MIRROR of the real module's contract: null => skip registration.
      // That mirror is what makes T3 (live instance, not null) meaningful.
      registerBetaFeedbackHandlers: (bf) => {
        if (!bf) return;
        state.registered.push("beta");
        state.betaInstances.push(bf);
        state.ipcHandles["beta:stats"] = async () => ({});
        state.ipcHandles["beta:submit"] = async () => ({});
      },
      registerHQTriageHandlers: () => { state.registered.push("hq"); state.ipcHandles["hq:daily-report"] = async () => ({}); },
      registerDiagnosticsHandlers: () => { state.registered.push("diag"); state.ipcHandles["diagnostics:export-local"] = async () => ({}); },
    };
  }
  if (request === "../account/admin-launch-readiness") {
    return { registerAdminHandlers: () => ({ ok: true }) };
  }
  if (request === "../account/beta-feedback") {
    return { BetaFeedback: class { async initialize() { state.betaInitTried++; } } };
  }
  if (request === "../account/feedback-router") {
    return { FeedbackRouter: class { constructor() { state.routerTried++; } } };
  }
  if (request === "../account/referral-bridge-wiring.js") {
    return {
      attachReferralBridge: () => ({ ok: true }),
      registerReferralBridgeHandlers: () => { state.registered.push("refBridge"); },
      getSharedBridge: () => ({}),
    };
  }
  if (request === "../runtime/runtime-config-reader") {
    return { readConfig: () => ({}) };
  }
  return __origLoad.apply(this, arguments);
};

const HOST = {
  app: { getVersion: () => "1.0.0-test", isPackaged: false },
  ipcMain: { handle: (ch, fn) => { state.ipcHandles[ch] = fn; }, removeHandler: () => {} },
  DATA_DIR: "/tmp/launch-20-test-data",
  loadConfig: () => ({}),
  getToolExecutor: () => undefined,
  getMainWindow: () => null,
};

const CHANNELS = ["beta:stats", "beta:submit", "hq:daily-report", "diagnostics:export-local", "account:boot-state"];

beforeEach(() => {
  state.accountInitReject = null;
  state.billingInitReject = null;
  state.ipcHandles = {};
  state.registered = [];
  state.betaInstances = [];
  state.heartbeat = 0;
  state.betaInitTried = 0;
  state.routerTried = 0;
  state.gateFn = null;
  vi.resetModules();
});

describe("launch 20.0 — account boot order (debt row 186)", () => {
  test("T1: account-initialize throws => ALL handlers registered + WHICH step recorded", async () => {
    state.accountInitReject = new Error("corrupt session.json (simulated)");
    const mod = require("../../ipc/account-system.js");
    const session = await mod.initAccountSystem(HOST);

    expect(session.loggedIn).toBe(false);
    for (const name of ["account", "billing", "entitlement", "beta", "hq", "diag"]) {
      expect(state.registered).toContain(name);
    }
    for (const ch of CHANNELS) {
      expect(typeof state.ipcHandles[ch]).toBe("function");
    }
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.some((s) => s.startsWith("account-initialize:"))).toBe(true);
    expect(session.bootState.failedSteps.join(" | ")).toContain("corrupt session.json (simulated)");
  });

  test("T2: billing initialize (Stripe network) throws => degraded, later steps still run", async () => {
    state.billingInitReject = new Error("stripe timeout (simulated)");
    state.sessionLoggedIn = true; // pre-existing gate (HEAD had it too): billing init only runs when logged in
    const mod = require("../../ipc/account-system.js");
    const session = await mod.initAccountSystem(HOST);

    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.some((s) => s.startsWith("billing-and-heartbeat:"))).toBe(true);
    // per-step guards: the boot steps AFTER the failed one still ran
    expect(state.betaInitTried).toBe(1);
    expect(state.routerTried).toBe(1);
    expect(state.registered).toContain("beta");
  });

  test("T3: beta handlers get the LIVE instance — never the null skip", async () => {
    const mod = require("../../ipc/account-system.js");
    await mod.initAccountSystem(HOST);
    expect(state.registered).toContain("beta");
    expect(state.betaInstances.length).toBe(1);
    expect(state.betaInstances[0]).not.toBe(null);
    expect(state.betaInstances[0]).not.toBe(undefined);
  });

  test("T4: healthy boot => ok:true, bootState exposed 3 ways", async () => {
    const mod = require("../../ipc/account-system.js");
    const session = await mod.initAccountSystem(HOST);

    expect(session.bootState.ok).toBe(true);
    expect(session.bootState.failedSteps).toEqual([]);
    for (const ch of CHANNELS) {
      expect(typeof state.ipcHandles[ch]).toBe("function");
    }
    // account:boot-state channel returns the same shape
    const viaIpc = await state.ipcHandles["account:boot-state"]();
    expect(viaIpc.ok).toBe(true);
    // accountSystemState getter
    expect(mod.accountSystemState.bootState.ok).toBe(true);
  });
});
