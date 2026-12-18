// account-system-ipc-smoke.test.js — [2026-11-08] P3 smoke gap #2 (Hugo, C776)
//
// SCOPE (deduplicated against account-system-boot-ipc-smoke.test.js, 768161637):
//   Teammate's file owns the FAIL-SOFT surface (never-kills-app, Stripe precedence,
//   entitlement edge shapes, telemetry/feedback require-throw fail-soft, re-init).
//   THIS file owns the surfaces NOBODY else covers:
//   R1 pro-heartbeat instance wiring          R4 gate-absent referral path
//   R2 telemetry VALUES (channel/screen/optIn) R5 referral intake (argv)
//   R3 referral chain (bridge + 3 nudges +    R6 admin ipcMain identity +
//      transports + getBridge relay)             BetaFeedback supabase wiring +
//                                                registration surface names

const path = require("path");
const Module = require("module");

const { state, mocks, electronMock } = vi.hoisted(() => {
  const state = {
    session: { loggedIn: true, user: { email: "boss@yoyai.io" } },
    isPackaged: false,
    telemetryCfg: {},
    executorMode: "gate",        // "gate" | "null" | "throw"
    gate: { __gate: true },
    argvCode: null,
    amCtorArgs: [],
    bmInstances: [],
    heartbeatArgs: [],
    telemetryCalls: [],
    regCalls: [],
    entitlementGetter: null,
    attachedGates: [],
    referralHandlers: null,
    sharedBridgeCalls: [],
    nudges: [],
    transportsAttached: [],
    intakeCalls: [],
    adminIpcMain: null,
    bfCtorArgs: [],
  };

  const mocks = {
    AccountManager: class {
      constructor(dataDir) { state.amCtorArgs.push(dataDir); this.client = { supabase: true }; }
      async initialize() { return state.session; }
    },
    BillingManager: class {
      constructor(accountManager, stripeKey) { this.args = [accountManager, stripeKey]; state.bmInstances.push(this); }
      async initialize() {}
      reconcileOnLaunch() { return Promise.resolve(); }
    },
    BetaFeedback: class {
      constructor(opts) { state.bfCtorArgs.push(opts); }
      async initialize() {}
    },
    FeedbackRouter: class { constructor() {} },
    ipcMain: { handle: () => {}, removeHandler: () => {} },
  };

  mocks.registerAccountHandlers = (am) => state.regCalls.push(["account", am]);
  mocks.registerBillingHandlers = (bm) => state.regCalls.push(["billing", bm]);
  mocks.registerEntitlementHandlers = (fn) => { state.entitlementGetter = fn; };
  mocks.registerBetaFeedbackHandlers = (bf) => state.regCalls.push(["betaFeedback", bf]);
  mocks.registerDiagnosticsHandlers = (dir) => state.regCalls.push(["diagnostics", dir]);
  mocks.registerHQTriageHandlers = () => state.regCalls.push(["hqTriage", null]);
  mocks.initInstallTelemetry = (cfg) => { state.telemetryCalls.push(cfg); return Promise.resolve(); };
  mocks.startProHeartbeat = (opts) => { state.heartbeatArgs.push(opts); };
  mocks.attachReferralBridge = ({ gate }) => { state.attachedGates.push(gate); return { ok: true }; };
  mocks.getSharedBridge = ({ gate }) => { state.sharedBridgeCalls.push(gate); return { shared: true, gate }; };
  mocks.registerReferralBridgeHandlers = (o) => { state.referralHandlers = o; };
  mocks.attachDeepTaskNudge = ({ send }) => { state.nudges.push(["deepTask", null, typeof send]); return { attached: true }; };
  mocks.attachNudgeScheduler = (_g, { send }) => { state.nudges.push(["scheduler", null, typeof send]); return { attached: true, intervalMs: 60000 }; };
  mocks.attachReferralAwardNudge = ({ referral, send }) => { state.nudges.push(["award", referral, typeof send]); return { attached: true }; };
  mocks.attachReferralTransports = (g, opts) => { state.transportsAttached.push({ gate: g, hasEnv: !!opts?.env }); return { attached: true, transports: ["email"] }; };
  mocks.intake = {
    captureFromArgv: (argv, opts) => {
      state.intakeCalls.push({ argvSame: argv === process.argv, hasGateFn: typeof opts?.gate === "function" });
      if (state.argvCode) return { ok: true, code: state.argvCode, applied: false };
      return { ok: false };
    },
    applyTo: () => ({ applied: false }),
  };
  mocks.registerAdminHandlers = (_a, opts) => { state.adminIpcMain = opts?.ipcMain; return { ok: true }; };

  const electronMock = {
    app: { getVersion: () => "9.9.9-test" },
    ipcMain: mocks.ipcMain,
    BrowserWindow: { getAllWindows: () => [] },
    screen: { getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
  };
  Object.defineProperty(electronMock.app, "isPackaged", {
    get: () => state.isPackaged, configurable: true,
  });

  return { state, mocks, electronMock };
});

const MOD_MAP = {
  "electron": electronMock,
  "../account/account-manager": { AccountManager: mocks.AccountManager },
  "../account/billing-manager": { BillingManager: mocks.BillingManager },
  "../account/main-ipc-handlers": { registerAccountHandlers: mocks.registerAccountHandlers },
  "../account/billing-ipc-handlers": { registerBillingHandlers: mocks.registerBillingHandlers },
  "../account/beta-feedback-ipc-handlers": {
    registerBetaFeedbackHandlers: mocks.registerBetaFeedbackHandlers,
    registerHQTriageHandlers: mocks.registerHQTriageHandlers,
    registerDiagnosticsHandlers: mocks.registerDiagnosticsHandlers,
  },
  "../account/telemetry-client": { initInstallTelemetry: mocks.initInstallTelemetry },
  "../account/pro-heartbeat-boot": { startProHeartbeat: mocks.startProHeartbeat },
  "../account/entitlement-ipc-handlers": { registerEntitlementHandlers: mocks.registerEntitlementHandlers },
  "../account/referral-bridge-wiring.js": {
    attachReferralBridge: mocks.attachReferralBridge,
    registerReferralBridgeHandlers: mocks.registerReferralBridgeHandlers,
    getSharedBridge: mocks.getSharedBridge,
  },
  "../account/referral-transports.js": { attachReferralTransports: mocks.attachReferralTransports },
  "../account/deep-task-nudge-trigger.js": { attachDeepTaskNudge: mocks.attachDeepTaskNudge },
  "../account/nudge-scheduler.js": { attachNudgeScheduler: mocks.attachNudgeScheduler },
  "../account/referral-award-nudge-trigger.js": { attachReferralAwardNudge: mocks.attachReferralAwardNudge },
  "../account/referral-intake.js": { getSharedIntake: () => mocks.intake },
  "../account/admin-launch-readiness": { registerAdminHandlers: mocks.registerAdminHandlers },
  "../account/beta-feedback": { BetaFeedback: mocks.BetaFeedback },
  "../account/feedback-router": { FeedbackRouter: mocks.FeedbackRouter },
};

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(MOD_MAP, request)) return MOD_MAP[request];
  return __origLoad.apply(this, arguments);
};

const { initAccountSystem, accountSystemState } = require(
  path.join(__dirname, "..", "..", "ipc", "account-system.js"),
);

function makeHost() {
  return {
    app: electronMock.app,
    ipcMain: mocks.ipcMain,
    DATA_DIR: "/tmp/ame-c776-account-smoke",
    loadConfig: () => ({ telemetry: state.telemetryCfg, stripeKey: "" }),
    getToolExecutor: () => {
      if (state.executorMode === "throw") throw new Error("executor not ready");
      if (state.executorMode === "null") return null;
      return { _getEntitlementGate: () => state.gate };
    },
    getMainWindow: () => null,
  };
}

function resetState() {
  state.session = { loggedIn: true, user: { email: "boss@yoyai.io" } };
  state.isPackaged = false;
  state.telemetryCfg = {};
  state.executorMode = "gate";
  state.argvCode = null;
  for (const k of ["amCtorArgs", "bmInstances", "heartbeatArgs", "telemetryCalls", "regCalls",
    "attachedGates", "sharedBridgeCalls", "nudges", "transportsAttached", "intakeCalls",
    "bfCtorArgs"]) state[k] = [];
  state.entitlementGetter = null; state.referralHandlers = null; state.adminIpcMain = null;
}

async function boot() { return initAccountSystem(makeHost()); }

describe("[R1] pro-heartbeat instance wiring", () => {
  beforeEach(resetState);
  test("started once with the live {account, billing} instances", async () => {
    await boot();
    expect(state.heartbeatArgs.length).toBe(1);
    expect(state.heartbeatArgs[0].account).toBeInstanceOf(mocks.AccountManager);
    expect(state.heartbeatArgs[0].billing).toBe(state.bmInstances[0]);
  });
});

describe("[R2] telemetry VALUES", () => {
  beforeEach(resetState);
  test("dev channel + screen + default optIn for unpackaged builds", async () => {
    await boot();
    expect(state.telemetryCalls.length).toBe(1);
    const t = state.telemetryCalls[0];
    expect(t.appVersion).toBe("9.9.9-test");
    expect(t.channel).toBe("dev");
    expect(t.screen).toBe("1920x1080");
    expect(t.optIn).toBe(true);
    expect(t.devOptIn).toBe(false);
  });

  test("optIn:false passed through (user opt-out respected)", async () => {
    state.telemetryCfg = { optIn: false };
    await boot();
    expect(state.telemetryCalls[0].optIn).toBe(false);
  });
});

describe("[R3] referral chain — gate present", () => {
  beforeEach(resetState);
  test("bridge attached sync with gate; 3 nudge placements + transports wired; getBridge relays shared bridge", async () => {
    await boot();
    expect(state.attachedGates).toEqual([state.gate]);
    const kinds = state.nudges.map(([k]) => k);
    expect(kinds).toEqual(expect.arrayContaining(["deepTask", "scheduler", "award"]));
    for (const [, , sendKind] of state.nudges) expect(sendKind).toBe("function");
    expect(state.transportsAttached.length).toBe(1);
    expect(state.transportsAttached[0].gate).toBe(state.gate);
    expect(state.transportsAttached[0].hasEnv).toBe(true);
    expect(typeof state.referralHandlers.getBridge).toBe("function");
    const bridge = state.referralHandlers.getBridge();
    expect(bridge).toEqual({ shared: true, gate: state.gate });
  });

  test("award nudge receives referral=null when gate has no _getReferral (display-only contract)", async () => {
    await boot();
    const award = state.nudges.find(([k]) => k === "award");
    expect(award[1]).toBe(null);
  });
});

describe("[R4] referral chain — gate absent", () => {
  beforeEach(resetState);
  test("no synchronous attach; bridge handlers still registered; boot completes", async () => {
    state.executorMode = "null";
    await boot();
    expect(state.attachedGates.length).toBe(0);
    expect(state.nudges.length).toBe(0);
    expect(typeof state.referralHandlers.getBridge).toBe("function");
    expect(state.regCalls.some(([n]) => n === "account")).toBe(true);
  });
});

describe("[R5] referral intake (argv)", () => {
  beforeEach(resetState);
  test("captureFromArgv receives the live process.argv + gate fn; staged code reports ok", async () => {
    state.argvCode = "REF-XYZ";
    await boot();
    expect(state.intakeCalls.length).toBe(1);
    expect(state.intakeCalls[0].argvSame).toBe(true);
    expect(state.intakeCalls[0].hasGateFn).toBe(true);
  });

  test("no code in argv → ok:false path, boot still completes", async () => {
    await boot();
    expect(state.intakeCalls.length).toBe(1);
    expect(state.regCalls.some(([n]) => n === "account")).toBe(true);
  });
});

describe("[R6] admin + BetaFeedback wiring + registration surface", () => {
  beforeEach(resetState);
  test("admin handlers receive the SAME ipcMain instance", async () => {
    await boot();
    expect(state.adminIpcMain).toBe(mocks.ipcMain);
  });

  test("BetaFeedback wired with accountManager.client as supabase + live accountManager", async () => {
    await boot();
    const o = state.bfCtorArgs[0];
    expect(o.dataDir).toBe("/tmp/ame-c776-account-smoke");
    expect(o.supabase).toEqual({ supabase: true });
    expect(o.accountManager).toBeInstanceOf(mocks.AccountManager);
    expect(accountSystemState.betaFeedback).toBeInstanceOf(mocks.BetaFeedback);
  });

  test("betaFeedback + diagnostics(DATA_DIR) + HQ triage all registered", async () => {
    await boot();
    const names = state.regCalls.map(([n]) => n);
    expect(names).toEqual(expect.arrayContaining(["betaFeedback", "diagnostics", "hqTriage"]));
    expect(state.regCalls.find(([n]) => n === "diagnostics")?.[1]).toBe("/tmp/ame-c776-account-smoke");
    expect(accountSystemState.feedbackRouter).toBeDefined();
  });
});
