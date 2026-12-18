/**
 * P3 IPC smoke — registry-proactive-handlers (C798 ring 19)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/registry-proactive-handlers.js and drives the REAL
 * registerRegistryProactiveHandlers(ipcMain, deps) against a fresh in-memory
 * ipcMain. Before this knife NO test calling the registrar pinned a single
 * channel name, order, guard, or envelope for this module.
 *
 * Why this module (fresh disk census 2026-11-09 23:2x, HEAD e9206b669 =
 * C797 ship / PR #1590):
 *   src/ipc/registry-proactive-handlers.js — 118 lines / 7 real
 *   ipcMain.handle / 0 ipcMain.on. Real registrations L9-L117.
 *   Production wiring: src/main/registry-backup-band.js:46 calls
 *   registerRegistryProactiveHandlers(ipcMain, { _yoyRegistry, loadConfig,
 *   saveConfig }) — a plain object, NOT a getter. The register-time
 *   destructure is `{ _yoyRegistry, loadConfig, saveConfig } = deps`, so the
 *   inert shape is `{}` (all three undefined) and undefined deps would crash
 *   destructuring, which is NOT a production shape.
 *   The module makes exactly TWO internal require() calls:
 *     1. `require("../runtime/routine-agent")` at L44 — INSIDE the register
 *        function but OUTSIDE any try, so a resolution failure throws at
 *        registration, not at call time. routine-agent is a 32KB always-on
 *        scheduler wrapper (real timers, disk config) — stubbed via
 *        Module._load so this file stays deterministic.
 *     2. `require("../ai/registry-loader")` at L33 — INSIDE the
 *        registry.getAuthUrl handler AND inside its try, so a loader failure
 *        is a {success:false,url:null} envelope, never a rejection.
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (a test that really calls the registrar) ... ABSENT —
 *        ipc-critical-smoke.test.js:209-210 is the only invocation, and it is
 *        L3 count-only: assertModuleSmoke(..., baseDeps(), 7). No test pins a
 *        single channel name, order, guard, or envelope.
 *   Layer 3 (ipc-critical-smoke minHandlers) ........... PRESENT (7, weak)
 *   => head of the L1-absent fallback queue (topic 8ch shipped #1590).
 *
 * Blast radius: the Settings → API provider list + model dropdown (every
 * registry render), the provider OAuth/API-key "get auth URL" button, and the
 * whole Proactive AI panel — config get/save/toggle persistence, morning
 * briefing manual trigger, and the status badge.
 *
 * Contracts pinned:
 *   - exact 8-channel surface in exact source order, handle-only (7 + registry.refresh, #4970)
 *   - deterministic double-boot (identical channel list AND identical fn text)
 *   - inert-deps `{}` boot safety
 *   - registration hard-requires ../runtime/routine-agent (stub-throw proves it)
 *   - registration performs NO setConfig / no config or registry I/O as a side effect
 *   - registry.getAllVisible happy + warn "[Registry IPC] getAllVisible error:" → []
 *   - registry.getModelsByProvider: no-provider short-circuit (same reference),
 *     idPrefix split("/")[0] match, m.provider field match, neither → filtered
 *     out, error → warn + []
 *   - registry.getAuthUrl: success envelope; loader-throw → {success:false,url:null}
 *     + warn "[Registry IPC] getAuthUrl error:" (loader resolved at CALL time,
 *     not register time)
 *   - proactive-config: loadConfig() runs OUTSIDE the try for this channel —
 *     a loadConfig throw therefore REJECTS the handler (pinned asymmetry vs
 *     proactive-status, whose loadConfig() is INSIDE its try and returns a
 *     {success:false} envelope)
 *   - proactive-config get → config.proactive || {} ; save → spread merge,
 *     saveConfig once then routineAgent.setConfig once with the SAME object
 *   - proactive-config save/toggle: routineAgent.setConfig throw is NON-FATAL
 *     (config already persisted, still {success:true}, warn carries the
 *     "(non-fatal)" marker and the phase name save/toggle)
 *   - proactive-config toggle coerces !!args.enabled, creates config.proactive
 *     when absent, returns the coerced enabled
 *   - proactive-config unknown action → {success:false,error:"Unknown action"}
 *     and NO saveConfig/setConfig call
 *   - proactive-config undefined args → caught TypeError envelope, not rejection
 *   - proactive-config saveConfig throw → console.error "[Proactive] Config error:"
 *     + {success:false,error}
 *   - proactive-monitors: list → {success:true,monitors:[]}; anything else →
 *     the "Smart Monitors removed" tombstone message verbatim
 *   - proactive-morning-briefing: {success:true, ...result} spread order
 *     (result can shadow success — pinned as-is)
 *   - proactive-status: coerced booleans, taskCount defaults to 0, uses
 *     tasks.length when present
 *
 * Determinism: zero disk, zero network, zero spawn, zero electron, zero real
 * timers (the module arms none, and routine-agent is stubbed). Module._load is
 * patched strictly inside withStubs() and restored in finally. console.warn
 * and console.error are stack-scoped captured. A process-level
 * unhandledRejection watchdog fails the file on leaks.
 */
"use strict";

const path = require("path");
const Module = require("module");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "registry-proactive-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "registry.getAllVisible",
  "registry.getModelsByProvider",
  "registry.refresh", // [2026-12-06 #4970] apply a registry merge to a running agent without a restart
  "registry.getAuthUrl",
  "proactive-config",
  "proactive-monitors",
  "proactive-morning-briefing",
  "proactive-status",
];

const WARN_REGISTRY = "[Registry IPC]";
const WARN_SETCONFIG = "routineAgent.setConfig failed";
const ERR_CONFIG = "[Proactive] Config error:";
const ERR_BRIEFING = "[Proactive] Morning briefing trigger error:";
const TOMBSTONE = "Smart Monitors removed — use scheduled tasks via chatroom instead.";

// ── mutable stubs for the module's two internal require() targets ────────────
const routineAgentStub = {
  setConfigCalls: [],
  briefingCalls: 0,
  setConfigImpl: null,
  briefingImpl: null,
  setConfig(config) {
    this.setConfigCalls.push(config);
    if (typeof this.setConfigImpl === "function") return this.setConfigImpl(config);
    return undefined;
  },
  async triggerMorningBriefing() {
    this.briefingCalls++;
    if (typeof this.briefingImpl === "function") return this.briefingImpl();
    return { briefing: "stub" };
  },
};

// NOTE: the handler destructures `{ getAuthUrl }` and calls it as a BARE
// function, so the stub must not depend on `this` — state lives in closure.
const registryLoaderState = { calls: [], impl: null };
const registryLoaderStub = {
  getAuthUrl(providerId) {
    registryLoaderState.calls.push(providerId);
    if (typeof registryLoaderState.impl === "function") return registryLoaderState.impl(providerId);
    return "https://auth.example/" + providerId;
  },
};
const registryLoaderStubRefs = registryLoaderState;

const STUB_TABLE = {
  "../runtime/routine-agent": { routineAgent: routineAgentStub },
  "../ai/registry-loader": registryLoaderStub,
};

const _realLoad = Module._load;

/** Patch Module._load for the module's internal requires, restore in finally. */
function withStubs(fn, overrides) {
  const table = Object.assign({}, STUB_TABLE, overrides || {});
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(table, request)) {
      const v = table[request];
      if (v instanceof Error) throw v;
      return v;
    }
    return _realLoad.apply(this, arguments);
  };
  try {
    return fn();
  } finally {
    Module._load = _realLoad;
  }
}

const { makeIpc, call } = require("../helpers/ipc-fixture.js");

// ── console capture (stack-scoped) ───────────────────────────────────────────
const _realConsoleWarn = console.warn;
const _realConsoleError = console.error;
const warns = [];
const errs = [];
async function withConsoleCaptured(fn) {
  warns.length = 0;
  errs.length = 0;
  console.warn = (...a) => warns.push(a.join(" "));
  console.error = (...a) => errs.push(a.join(" "));
  try {
    return await fn();
  } finally {
    console.warn = _realConsoleWarn;
    console.error = _realConsoleError;
  }
}

// ── deps mock mirroring production shape (main/registry-backup-band.js:46) ───
function makeState(overrides) {
  const state = {
    config: { proactive: { enabled: true, morningBriefing: false, tasks: [{ id: "a" }, { id: "b" }] } },
    loadConfigCalls: 0,
    saveConfigCalls: [],
    loadConfigImpl: null,
    saveConfigImpl: null,
    loadConfig() {
      state.loadConfigCalls++;
      if (typeof state.loadConfigImpl === "function") return state.loadConfigImpl();
      return state.config;
    },
    saveConfig(config) {
      state.saveConfigCalls.push(config);
      if (typeof state.saveConfigImpl === "function") return state.saveConfigImpl(config);
      return undefined;
    },
    _yoyRegistry: {
      getVisibleCalls: 0,
      getVisibleImpl: null,
      async getVisible() {
        state._yoyRegistry.getVisibleCalls++;
        if (typeof state._yoyRegistry.getVisibleImpl === "function") {
          return state._yoyRegistry.getVisibleImpl();
        }
        return [{ id: "openai/gpt-4o", provider: "openai" }];
      },
    },
  };
  return Object.assign(state, overrides || {});
}

let state = makeState();

/** deps exactly as production passes them. */
function deps(overrides) {
  return Object.assign(
    { _yoyRegistry: state._yoyRegistry, loadConfig: state.loadConfig, saveConfig: state.saveConfig },
    overrides || {},
  );
}

/** Register against a fresh ipcMain and return it (routine-agent stubbed). */
function boot(overrides) {
  const ipc = makeIpc();
  withStubs(() => registerRegistryProactiveHandlers(ipc, deps(overrides)));
  return ipc;
}

const { registerRegistryProactiveHandlers } = require(MODULE_PATH);

/** Call a registered handler with a fake event, module stubs active for the
 *  invocation (registry-loader is require()d at CALL time, not register time).
 *  Unstubbed callers use the owner call() from ../helpers/ipc-fixture.js. */
async function callStubbed(ipc, ch, ...args) {
  return withStubs(() => call(ipc, ch, ...args));
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _realLoad;
  console.warn = _realConsoleWarn;
  console.error = _realConsoleError;
  if (unhandled.length) throw new Error("unhandled rejections: " + unhandled.length);
});
beforeEach(() => {
  state = makeState();
  routineAgentStub.setConfigCalls.length = 0;
  routineAgentStub.briefingCalls = 0;
  routineAgentStub.setConfigImpl = null;
  routineAgentStub.briefingImpl = null;
  registryLoaderState.calls.length = 0;
  registryLoaderState.impl = null;
  warns.length = 0;
  errs.length = 0;
});

describe("G: registry-proactive-handlers registration contract", () => {
  test("G1 exact 8-channel surface in source order, handle-only", () => {
    const ipc = boot();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only: no ipcMain.on anywhere
    for (const h of ipc.handles) expect(typeof h.fn).toBe("function");
  });

  test("G2 no dupes, no extras (set identity)", () => {
    const ipc = boot();
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(8); // 7 + registry.refresh (#4970)
  });

  test("G3 deterministic double-boot: two fresh ipcMain -> identical surface", () => {
    const a = boot();
    const b = boot();
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.handles.map((h) => h.fn.toString())).toEqual(b.handles.map((h) => h.fn.toString()));
  });

  test("G4 inert-deps boot safety: registerRegistryProactiveHandlers(ipc, {}) never throws", () => {
    // PRODUCTION TRUTH: deps is destructured at register time — production
    // ALWAYS passes the object (registry-backup-band.js:46); undefined deps
    // would crash destructuring, which is not a production shape.
    const ipc = makeIpc();
    expect(() => withStubs(() => registerRegistryProactiveHandlers(ipc, {}))).not.toThrow();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
  });

  test("G5 routine-agent is a HARD register-time require (outside any try)", () => {
    const ipc = makeIpc();
    const boom = new Error("Cannot find module '../runtime/routine-agent'");
    expect(() =>
      withStubs(() => registerRegistryProactiveHandlers(ipc, deps()), { "../runtime/routine-agent": boom }),
    ).toThrow(/routine-agent/);
  });

  test("G6 registration has NO side effects: no setConfig, no config I/O, no registry I/O", () => {
    boot();
    expect(routineAgentStub.setConfigCalls).toEqual([]);
    expect(routineAgentStub.briefingCalls).toBe(0);
    expect(state.loadConfigCalls).toBe(0);
    expect(state.saveConfigCalls).toEqual([]);
    expect(state._yoyRegistry.getVisibleCalls).toBe(0);
    expect(registryLoaderState.calls).toEqual([]);
  });
});

describe("R: registry handlers", () => {
  test("R1 getAllVisible returns the registry's own await result", async () => {
    const models = [
      { id: "openai/gpt-4o", provider: "openai" },
      { id: "zai/glm-5.3", provider: "zai" },
    ];
    state._yoyRegistry.getVisibleImpl = () => models;
    const ipc = boot();
    const res = await call(ipc, "registry.getAllVisible");
    expect(res).toBe(models); // same reference, no clone/copy
    expect(state._yoyRegistry.getVisibleCalls).toBe(1);
  });

  test("R2 getAllVisible error -> warn prefix + []", async () => {
    state._yoyRegistry.getVisibleImpl = () => {
      throw new Error("registry corrupt");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "registry.getAllVisible"));
    expect(res).toEqual([]);
    expect(
      warns.some((m) => m.includes(WARN_REGISTRY + " getAllVisible error:") && m.includes("registry corrupt")),
    ).toBe(true);
  });

  test("R3 getModelsByProvider with no provider -> all models (same reference, no filter)", async () => {
    const models = [{ id: "openai/gpt-4o" }, { id: "zai/glm-5.3" }];
    state._yoyRegistry.getVisibleImpl = () => models;
    const ipc = boot();
    expect(await call(ipc, "registry.getModelsByProvider")).toBe(models);
    expect(await call(ipc, "registry.getModelsByProvider", "")).toBe(models);
    expect(await call(ipc, "registry.getModelsByProvider", null)).toBe(models);
  });

  test("R4 getModelsByProvider filters on id prefix (split '/' first segment)", async () => {
    state._yoyRegistry.getVisibleImpl = () => [
      { id: "openai/gpt-4o" },
      { id: "openai/gpt-4o-mini" },
      { id: "zai/glm-5.3" },
      { id: "anthropic/claude" },
    ];
    const ipc = boot();
    const res = await call(ipc, "registry.getModelsByProvider", "openai");
    expect(res.map((m) => m.id)).toEqual(["openai/gpt-4o", "openai/gpt-4o-mini"]);
  });

  test("R5 getModelsByProvider also matches the m.provider field (id with no slash)", async () => {
    state._yoyRegistry.getVisibleImpl = () => [
      { id: "bare-id", provider: "zai" },
      { id: "other/thing", provider: "zai" },
      { id: "bare-id-2", provider: "openai" },
    ];
    const ipc = boot();
    const res = await call(ipc, "registry.getModelsByProvider", "zai");
    expect(res.map((m) => m.id)).toEqual(["bare-id", "other/thing"]);
  });

  test("R6 getModelsByProvider excludes models matching neither prefix nor provider", async () => {
    state._yoyRegistry.getVisibleImpl = () => [
      { id: "weird", provider: "nope" },
      { id: undefined, provider: undefined },
    ];
    const ipc = boot();
    expect(await call(ipc, "registry.getModelsByProvider", "openai")).toEqual([]);
  });

  test("R7 getModelsByProvider error -> warn prefix + []", async () => {
    state._yoyRegistry.getVisibleImpl = () => {
      throw new Error("boom");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "registry.getModelsByProvider", "openai"));
    expect(res).toEqual([]);
    expect(warns.some((m) => m.includes("getModelsByProvider error:"))).toBe(true);
  });

  test("R8 getAuthUrl success envelope; loader is resolved at CALL time", async () => {
    const ipc = boot();
    expect(registryLoaderState.calls).toEqual([]); // nothing at register time
    const res = await callStubbed(ipc, "registry.getAuthUrl", "openai");
    expect(res).toEqual({ success: true, url: "https://auth.example/openai" });
    expect(registryLoaderState.calls).toEqual(["openai"]);
  });

  test("R9 getAuthUrl loader throw -> {success:false,url:null} + warn (never rejects)", async () => {
    registryLoaderState.impl = () => {
      throw new Error("no such provider");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => callStubbed(ipc, "registry.getAuthUrl", "ghost"));
    expect(res).toEqual({ success: false, url: null });
    expect(warns.some((m) => m.includes(WARN_REGISTRY + " getAuthUrl error:") && m.includes("no such provider"))).toBe(
      true,
    );
  });

  test("R10 getAuthUrl tolerates a null url from the loader", async () => {
    registryLoaderState.impl = () => null;
    const ipc = boot();
    expect(await callStubbed(ipc, "registry.getAuthUrl", "local")).toEqual({ success: true, url: null });
  });
});

describe("P: proactive handlers", () => {
  test("P1 proactive-config get -> {success:true, config: config.proactive}", async () => {
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "get" });
    expect(res).toEqual({ success: true, config: state.config.proactive });
    expect(state.loadConfigCalls).toBe(1);
    expect(state.saveConfigCalls).toEqual([]);
  });

  test("P2 proactive-config get with no proactive block -> empty object", async () => {
    state.config = {};
    const ipc = boot();
    expect(await call(ipc, "proactive-config", { action: "get" })).toEqual({ success: true, config: {} });
  });

  test("P3 proactive-config save -> spread merge, saveConfig once, setConfig once with the SAME object", async () => {
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "save", config: { enabled: false, extra: 7 } });
    expect(res).toEqual({ success: true });
    expect(state.config.proactive).toEqual({
      enabled: false,
      morningBriefing: false,
      tasks: [{ id: "a" }, { id: "b" }],
      extra: 7,
    });
    expect(state.saveConfigCalls.length).toBe(1);
    expect(state.saveConfigCalls[0]).toBe(state.config);
    expect(routineAgentStub.setConfigCalls.length).toBe(1);
    expect(routineAgentStub.setConfigCalls[0]).toBe(state.config);
  });

  test("P4 proactive-config save: setConfig throw is NON-FATAL (persisted first, still success)", async () => {
    routineAgentStub.setConfigImpl = () => {
      throw new Error("agent down");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "proactive-config", { action: "save", config: { a: 1 } }));
    expect(res).toEqual({ success: true });
    expect(state.saveConfigCalls.length).toBe(1); // persisted BEFORE the agent call
    expect(warns.some((m) => m.includes(WARN_SETCONFIG) && m.includes("(non-fatal)") && m.includes("save"))).toBe(true);
    expect(errs).toEqual([]);
  });

  test("P5 proactive-config toggle true coerces !! and returns the coerced value", async () => {
    state.config = { proactive: { enabled: false } };
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "toggle", enabled: 1 });
    expect(res).toEqual({ success: true, enabled: true });
    expect(state.config.proactive.enabled).toBe(true);
    expect(state.saveConfigCalls.length).toBe(1);
    expect(routineAgentStub.setConfigCalls.length).toBe(1);
  });

  test("P6 proactive-config toggle false on an existing block", async () => {
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "toggle", enabled: undefined });
    expect(res).toEqual({ success: true, enabled: false });
    expect(state.config.proactive.enabled).toBe(false);
  });

  test("P7 proactive-config toggle creates config.proactive when absent", async () => {
    state.config = {};
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "toggle", enabled: true });
    expect(res).toEqual({ success: true, enabled: true });
    expect(state.config.proactive).toEqual({ enabled: true });
  });

  test("P8 proactive-config toggle: setConfig throw is NON-FATAL and warn names the toggle phase", async () => {
    routineAgentStub.setConfigImpl = () => {
      throw new Error("boom");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "proactive-config", { action: "toggle", enabled: true }));
    expect(res).toEqual({ success: true, enabled: true });
    expect(warns.some((m) => m.includes(WARN_SETCONFIG) && m.includes("toggle"))).toBe(true);
  });

  test("P9 proactive-config unknown action -> error envelope, NO persistence", async () => {
    const ipc = boot();
    const res = await call(ipc, "proactive-config", { action: "nuke" });
    expect(res).toEqual({ success: false, error: "Unknown action" });
    expect(state.saveConfigCalls).toEqual([]);
    expect(routineAgentStub.setConfigCalls).toEqual([]);
  });

  test("P10 proactive-config undefined args -> caught TypeError envelope, not a rejection", async () => {
    const ipc = boot();
    await expect(call(ipc, "proactive-config")).resolves.toMatchObject({ success: false });
    await expect(call(ipc, "proactive-config")).resolves.toHaveProperty("error");
  });

  test("P11 proactive-config: loadConfig throw REJECTS (it sits OUTSIDE the try)", async () => {
    state.loadConfigImpl = () => {
      throw new Error("config unreadable");
    };
    const ipc = boot();
    await expect(call(ipc, "proactive-config", { action: "get" })).rejects.toThrow("config unreadable");
  });

  test("P12 proactive-config: saveConfig throw -> console.error '[Proactive] Config error:' + error envelope", async () => {
    state.saveConfigImpl = () => {
      throw new Error("EACCES");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "proactive-config", { action: "save", config: { a: 1 } }));
    expect(res).toEqual({ success: false, error: "EACCES" });
    expect(errs.some((m) => m.includes(ERR_CONFIG) && m.includes("EACCES"))).toBe(true);
    expect(routineAgentStub.setConfigCalls).toEqual([]); // never reached
  });

  test("P13 proactive-monitors list -> {success:true, monitors:[]}", async () => {
    const ipc = boot();
    expect(await call(ipc, "proactive-monitors", { action: "list" })).toEqual({ success: true, monitors: [] });
  });

  test("P14 proactive-monitors any other action -> the removal tombstone verbatim", async () => {
    const ipc = boot();
    expect(await call(ipc, "proactive-monitors", { action: "add" })).toEqual({ success: false, error: TOMBSTONE });
    expect(await call(ipc, "proactive-monitors", {})).toEqual({ success: false, error: TOMBSTONE });
  });

  test("P15 proactive-morning-briefing -> {success:true, ...result} (result can shadow success)", async () => {
    routineAgentStub.briefingImpl = () => ({ delivered: true, briefing: "morning!", success: false });
    const ipc = boot();
    const res = await call(ipc, "proactive-morning-briefing");
    expect(res).toEqual({ success: false, delivered: true, briefing: "morning!" }); // spread wins — pinned as-is
    expect(routineAgentStub.briefingCalls).toBe(1);
  });

  test("P16 proactive-morning-briefing throw -> error envelope + console.error prefix", async () => {
    routineAgentStub.briefingImpl = () => {
      throw new Error("no tokens");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(() => call(ipc, "proactive-morning-briefing"));
    expect(res).toEqual({ success: false, error: "no tokens" });
    expect(errs.some((m) => m.includes(ERR_BRIEFING) && m.includes("no tokens"))).toBe(true);
  });

  test("P17 proactive-status coerces booleans and counts tasks", async () => {
    const ipc = boot();
    expect(await call(ipc, "proactive-status")).toEqual({
      success: true,
      enabled: true,
      morningBriefing: false,
      taskCount: 2,
    });
  });

  test("P18 proactive-status defaults: no proactive block -> all false / taskCount 0", async () => {
    state.config = {};
    const ipc = boot();
    expect(await call(ipc, "proactive-status")).toEqual({
      success: true,
      enabled: false,
      morningBriefing: false,
      taskCount: 0,
    });
  });

  test("P19 proactive-status uses tasks.length and coerces truthy non-booleans", async () => {
    state.config = { proactive: { enabled: "yes", morningBriefing: 1, tasks: new Array(5).fill({}) } };
    const ipc = boot();
    expect(await call(ipc, "proactive-status")).toEqual({
      success: true,
      enabled: true,
      morningBriefing: true,
      taskCount: 5,
    });
  });

  test("P20 proactive-status: loadConfig throw is INSIDE the try -> envelope (asymmetry vs proactive-config)", async () => {
    state.loadConfigImpl = () => {
      throw new Error("config unreadable");
    };
    const ipc = boot();
    await expect(call(ipc, "proactive-status")).resolves.toEqual({ success: false, error: "config unreadable" });
  });
});
