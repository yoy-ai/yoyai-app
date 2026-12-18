// account-system-boot-ipc-smoke.test.js — [2026-11-08] P3 smoke gap #2 (Hugo, C776)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (22:20): src/ipc/account-system.js = 16.6KB boot module,
//   ZERO coverage. This is the ACCOUNT/BILLING boot surface — AccountManager +
//   BillingManager init, Stripe key resolution, entitlement-gate bridge, referral
//   bridge + nudge clocks, beta-feedback + feedback-router wiring. A regression
//   here either kills the app at boot or silently drops billing/entitlements.
//
// WHAT THIS GUARDS (outside contract only — no internals):
//   G1 never-kills-app: happy init returns session; AccountManager throw →
//      {loggedIn:false}, never propagates; handlers still registered when not
//      logged in (billing init/reconcile correctly skipped)
//   G2 Stripe key precedence: env STRIPE_KEY > cfg.stripeKey > ""
//   G3 lazy host getters: entitlement gate fn → null when executor absent /
//      missing _getEntitlementGate; real gate passed through when present
//   G4 telemetry fail-soft: require-throw AND promise-reject never break boot
//   G5 beta-feedback / feedback-router fail-soft: require-throw → skipped, boot OK
//   G6 accountSystemState: getters expose live instances after init; null after
//      failed init

const path = require("path");
const Module = require("module");

const { state, mocks } = vi.hoisted(() => {
  const state = {
    session: { loggedIn: true, user: { email: "boss@yoyai.io" } },
    failRequire: new Set(),     // request strings that should throw on require
    telemetryReject: false,
    accountCtorArgs: [],
    billingCtorArgs: [],
    billingInitialized: [],
    reconciled: [],
    handlersRegistered: [],     // "account" | "billing" | "entitlement" | "refBridge" | ...
    heartbeatArgs: null,
    gateFn: null,
    telemetryCfg: null,
    betaInit: [],
    routerOpts: null,
    nudgeSend: null,
  };
  const mocks = {
    loadConfig: () => ({
      telemetry: { optIn: true },
      stripeKey: "cfg-stripe-key",
    }),
  };
  return { state, mocks };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getVersion: () => "1.0.0-test", isPackaged: false },
      ipcMain: { handle: () => {}, removeHandler: () => {} },
      screen: { getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }) },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  if (state.failRequire.has(request)) throw new Error("mock require boom: " + request);
  if (request === "../account/account-manager") {
    return {
      AccountManager: class {
        constructor(dataDir) { state.accountCtorArgs.push(dataDir); }
        async initialize() { return state.session; }
      },
    };
  }
  if (request === "../account/billing-manager") {
    return {
      BillingManager: class {
        constructor(_account, key) { state.billingCtorArgs.push(key); }
        async initialize() { state.billingInitialized.push(true); }
        reconcileOnLaunch() { state.reconciled.push(true); return Promise.resolve(); }
      },
    };
  }
  if (request === "../account/main-ipc-handlers") {
    return { registerAccountHandlers: (m) => { state.handlersRegistered.push("account:" + (m ? "live" : "null")); } };
  }
  if (request === "../account/billing-ipc-handlers") {
    return { registerBillingHandlers: (m) => { state.handlersRegistered.push("billing:" + (m ? "live" : "null")); } };
  }
  if (request === "../account/entitlement-ipc-handlers") {
    return { registerEntitlementHandlers: (fn) => { state.gateFn = fn; state.handlersRegistered.push("entitlement"); } };
  }
  if (request === "../account/pro-heartbeat-boot") {
    return { startProHeartbeat: (x) => { state.heartbeatArgs = x; } };
  }
  if (request === "../account/telemetry-client") {
    return {
      initInstallTelemetry: (cfg) => {
        state.telemetryCfg = cfg;
        return state.telemetryReject ? Promise.reject(new Error("telemetry net down")) : Promise.resolve({});
      },
    };
  }
  if (request === "../account/referral-bridge-wiring.js") {
    return {
      attachReferralBridge: () => ({ ok: true, attached: true }),
      registerReferralBridgeHandlers: () => { state.handlersRegistered.push("refBridge"); },
      getSharedBridge: () => ({}),
    };
  }
  if (request === "../account/nudge-scheduler.js") {
    return { attachNudgeScheduler: (_g, io) => { state.nudgeSend = io && io.send; return { attached: true, intervalMs: 600000 }; } };
  }
  if (request === "../account/referral-award-nudge-trigger.js") {
    return { attachReferralAwardNudge: () => ({ attached: true }) };
  }
  if (request === "../account/referral-transports.js") {
    return { attachReferralTransports: () => ({ attached: true, transports: ["email"] }) };
  }
  if (request === "../account/beta-feedback-ipc-handlers") {
    return {
      BetaFeedback: class {
        async initialize() { state.betaInit.push(true); }
      },
      registerBetaFeedbackHandlers: () => { state.handlersRegistered.push("betaFeedback"); },
      registerHQTriageHandlers: () => { state.handlersRegistered.push("hqTriage"); },
      registerDiagnosticsHandlers: () => { state.handlersRegistered.push("diagnostics"); },
    };
  }
  if (request === "../account/beta-feedback") {
    return {
      BetaFeedback: class {
        async initialize() { state.betaInit.push(true); }
      },
    };
  }
  if (request === "../account/feedback-router") {
    return {
      FeedbackRouter: class {
        constructor(opts) { state.routerOpts = opts; }
      },
    };
  }
  if (request === "../runtime/runtime-config-reader") {
    return { readConfig: () => ({ from: "mock-config-reader" }) };
  }
  return __origLoad.apply(this, arguments);
};

let boot; // re-required fresh per-test in beforeEach (module-level state isolation)

function freshHost(overrides) {
  return Object.assign(
    {
      app: { getVersion: () => "1.0.0-test", isPackaged: false },
      ipcMain: { handle: () => {}, removeHandler: () => {} },
      DATA_DIR: "/tmp/mock-data-dir",
      loadConfig: mocks.loadConfig,
      getToolExecutor: () => ({ _getEntitlementGate: () => ({ gate: true }) }),
      getMainWindow: () => null,
    },
    overrides || {},
  );
}

function resetState() {
  state.failRequire = new Set();
  state.telemetryReject = false;
  state.accountCtorArgs = [];
  state.billingCtorArgs = [];
  state.billingInitialized = [];
  state.reconciled = [];
  state.handlersRegistered = [];
  state.heartbeatArgs = null;
  state.gateFn = null;
  state.telemetryCfg = null;
  state.betaInit = [];
  state.routerOpts = null;
  state.nudgeSend = null;
  state.session = { loggedIn: true, user: { email: "boss@yoyai.io" } };
}

beforeEach(() => {
  // Purge + re-require the boot module so its module-level state (betaFeedback,
  // feedbackRouter, managers) is fresh per test — the real app boots once per
  // process, so cross-test leakage there is a test artifact, not source behaviour.
  const bootPath = path.join(__dirname, "..", "..", "ipc", "account-system.js");
  delete require.cache[require.resolve(bootPath)];
  boot = require(bootPath);
  resetState();
});

describe("[G1] never-kills-app boot contract", () => {
  test("happy path: returns session, managers live, handlers registered", async () => {
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(true);
    expect(session.user.email).toBe("boss@yoyai.io");
    expect(state.accountCtorArgs.length).toBe(1);
    expect(state.billingInitialized.length).toBe(1);
    expect(state.reconciled.length).toBe(1);
    expect(state.heartbeatArgs.account).toBeTruthy();
    expect(state.heartbeatArgs.billing).toBeTruthy();
    expect(state.handlersRegistered.some((h) => h === "account:live")).toBe(true);
    expect(state.handlersRegistered.some((h) => h === "billing:live")).toBe(true);
    expect(state.handlersRegistered).toContain("entitlement");
    expect(state.betaInit.length).toBe(1);
    expect(state.routerOpts).toBeTruthy();
  });

  test("AccountManager.initialize throws → {loggedIn:false}, NEVER propagates", async () => {
    state.session = null; // make await accountManager.initialize() impossible to fulfill cleanly
    state.failRequire.add("../account/account-manager"); // force class-level require throw
    const session = await boot.initAccountSystem(freshHost());
    // launch 20.0: the contract is a degraded envelope, not a one-key object —
    // loggedIn stays false and bootState names WHICH step failed.
    expect(session).toMatchObject({ loggedIn: false });
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.join(" | ")).toContain("construct:");
  });

  test("not logged in: billing init + reconcile skipped, account handlers still registered", async () => {
    state.session = { loggedIn: false, user: null };
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(false);
    expect(state.billingInitialized.length).toBe(0);
    expect(state.reconciled.length).toBe(0);
    expect(state.handlersRegistered.some((h) => h === "account:live")).toBe(true);
    expect(state.handlersRegistered.some((h) => h === "billing:live")).toBe(true);
  });

  test("pro-heartbeat require throw → session survives, bootState degraded", async () => {
    state.failRequire.add("../account/pro-heartbeat-boot");
    const session = await boot.initAccountSystem(freshHost());
    // launch 20.0: every fallible step has its OWN guard — a heartbeat-boot throw
    // no longer collapses the boot to loggedIn:false. It degrades and records why.
    expect(session.loggedIn).toBe(true);
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.join(" | ")).toContain("billing-and-heartbeat:");
  });
});

describe("[G2] Stripe key precedence", () => {
  test("env STRIPE_KEY wins over config", async () => {
    process.env.STRIPE_KEY = "env-stripe-key";
    try {
      await boot.initAccountSystem(freshHost());
      expect(state.billingCtorArgs[0]).toBe("env-stripe-key");
    } finally {
      delete process.env.STRIPE_KEY;
    }
  });

  test("no env → cfg.stripeKey", async () => {
    delete process.env.STRIPE_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    await boot.initAccountSystem(freshHost());
    expect(state.billingCtorArgs[0]).toBe("cfg-stripe-key");
  });

  test("no env, config without stripeKey → empty string (never crashes)", async () => {
    delete process.env.STRIPE_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    const host = freshHost({ loadConfig: () => ({}) });
    await boot.initAccountSystem(host);
    expect(state.billingCtorArgs[0]).toBe("");
  });
});

describe("[G3] entitlement gate — lazy host getters guarded", () => {
  test("executor present with gate → gate passed through", async () => {
    await boot.initAccountSystem(freshHost());
    expect(typeof state.gateFn).toBe("function");
    expect(state.gateFn()).toEqual({ gate: true });
  });

  test("host WITHOUT getToolExecutor → gate fn returns null, no throw", async () => {
    const host = freshHost();
    delete host.getToolExecutor;
    await boot.initAccountSystem(host);
    expect(typeof state.gateFn).toBe("function");
    expect(state.gateFn()).toBeNull();
  });

  test("executor without _getEntitlementGate → null", async () => {
    const host = freshHost({ getToolExecutor: () => ({ noGate: true }) });
    await boot.initAccountSystem(host);
    expect(state.gateFn()).toBeNull();
  });

  test("getToolExecutor itself throws → null (guarded)", async () => {
    const host = freshHost({ getToolExecutor: () => { throw new Error("executor boom"); } });
    await boot.initAccountSystem(host);
    expect(state.gateFn()).toBeNull();
  });
});

describe("[G4] telemetry fail-soft", () => {
  test("initInstallTelemetry promise rejection never breaks boot", async () => {
    state.telemetryReject = true;
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(true);
    expect(state.telemetryCfg.channel).toBe("dev"); // unpackaged → dev channel
  });

  test("telemetry-client require throw → boot continues", async () => {
    state.failRequire.add("../account/telemetry-client");
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(true);
    expect(state.billingInitialized.length).toBe(1); // later stages still ran
  });
});

describe("[G5] beta-feedback + feedback-router fail-soft", () => {
  test("beta-feedback class require throw → skipped, boot OK (fail-soft)", async () => {
    state.failRequire.add("../account/beta-feedback");
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(true);
    expect(state.betaInit.length).toBe(0);
  });

  test("beta-feedback HANDLERS require throw → construct phase aborts → degraded {loggedIn:false}", async () => {
    // beta-feedback-ipc-handlers is required in the CONSTRUCT try (Phase 1) —
    // intentionally NOT individually fail-soft; that guard owns the contract.
    state.failRequire.add("../account/beta-feedback-ipc-handlers");
    const session = await boot.initAccountSystem(freshHost());
    expect(session).toMatchObject({ loggedIn: false });
    expect(session.bootState.ok).toBe(false);
    expect(session.bootState.failedSteps.join(" | ")).toContain("construct:");
  });

  test("feedback-router require throw → skipped, boot OK", async () => {
    state.failRequire.add("../account/feedback-router");
    const session = await boot.initAccountSystem(freshHost());
    expect(session.loggedIn).toBe(true);
    expect(state.routerOpts).toBeNull();
  });

  test("router getConfig wires through runtime-config-reader", async () => {
    await boot.initAccountSystem(freshHost());
    expect(state.routerOpts.getConfig()).toEqual({ from: "mock-config-reader" });
  });
});

describe("[G6] accountSystemState getters", () => {
  test("expose live instances after successful init", async () => {
    await boot.initAccountSystem(freshHost());
    const st = boot.accountSystemState;
    expect(st.accountManager).toBeTruthy();
    expect(st.billingManager).toBeTruthy();
    expect(st.betaFeedback).toBeTruthy();
    expect(st.feedbackRouter).toBeTruthy();
  });

  test("failed RE-init keeps previous live manager (no mid-boot null-out)", async () => {
    // First boot establishes the live instance; a later failed boot must not
    // erase it, because the running app can still serve through the old manager.
    await boot.initAccountSystem(freshHost());
    const previousManager = boot.accountSystemState.accountManager;
    expect(previousManager).toBeTruthy();

    state.failRequire.add("../account/account-manager");
    const failed = await boot.initAccountSystem(freshHost());
    expect(failed).toMatchObject({ loggedIn: false });
    expect(failed.bootState.ok).toBe(false);
    expect(boot.accountSystemState.accountManager).toBe(previousManager);
  });
});
