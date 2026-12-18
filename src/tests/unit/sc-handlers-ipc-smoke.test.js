/**
 * P3 IPC smoke — sc-handlers (C784 ring 8)
 *
 * OUTSIDE CONTRACT ONLY. This file never builds a local replica of the module:
 * it require()s the real src/ipc/sc-handlers.js and drives the real
 * registerScHandlers(ipcMain, deps) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C784 census 2026-11-09 16:18, real disk bytes —
 * no cached numbers, no repo memory):
 *   src/ipc/sc-handlers.js — 24 ipcMain.handle @ C784 census; 25 since c136e9d2f
 * (2026-11-09) added sc.openVoiceSetup. / 0 ipcMain.on
 *   Layer 1 (any *ipc-smoke* file naming it) .......... ABSENT
 *   Layer 2 (a test that really calls register) ....... ABSENT — c763 only reads
 *        the source text (readFileSync + regex), it never registers the module.
 *        The only real caller was ipc-critical-smoke.test.js.
 *   Layer 3 (ipc-critical-smoke minHandlers) ......... 24 — a ">= 24" count-only
 *        assertion: it stays green if every channel name is renamed, if the
 *        order is scrambled, and it swallows every synchronous throw from every
 *        handler (assertModuleSmoke wraps fn({}, {}) in expect().not.toThrow()).
 *   => all channel names AND their registration order were unguarded. That
 *      is the gap this ring closes.
 *
 * Why this module over the alternatives: sc-handlers is the largest module with
 * zero layer-1 and zero layer-2 coverage and the most channels (24 @ 23,288B).
 * security-config-handlers (15ch) has a real layer-2 registrant, plugin/
 * email/memory-import/integration-mcp already own dedicated smoke files, and
 * qa-nerve-zone-registration is true-zero but only 2 channels.
 *
 * No real disk, no network, no spawn, no timers, no electron. Every behaviour
 * assertion below rides an injected dep or a guard that returns before any I/O.
 */
"use strict";

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "sc-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  // ── software control ──
  "sc.getConfig",
  "sc.saveConfig",
  "sc.scan",
  "sc.connect",
  "sc.generateCustom",
  "sc.disconnect",
  "sc.healthCheck",
  "sc.execute",
  "sc.runPowerShell",
  // ── permission wizard (v1.6.9 real TCC detection) ──
  "sc.permissionStatus",
  "sc.permissionOpenPane",
  "sc.checkAccessibility",
  "sc.openAccessibilitySettings",
  // ── voice setup pane (added c136e9d2f 2026-11-09, popup-guard kill-switch +
  //    30-min per-pane rate limit — same guard shape as the permission panes) ──
  "sc.openVoiceSetup",
  // ── milestones + trusted workflows ──
  "sc.milestoneProceed",
  "sc.milestoneCancel",
  "sc.addTrustedWorkflow",
  "sc.removeTrustedWorkflow",
  "sc.getTrustedWorkflows",
  // ── app control ──
  "appcontrol.get-consent",
  "appcontrol.set-consent",
  "appcontrol.manual-scan",
  "appcontrol.probe-app",
  "appcontrol.add-app",
  "appcontrol.list-apps",
];

const APP_CONTROL_REFUSAL = {
  ok: false,
  error: "App Control disabled. Enable in Security settings.",
};

/** Fresh, throwaway ipcMain that records handle()/on() in call order. */
// [L115 65992d-triplet fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcDouble). Local alias keeps call sites.
const { makeIpcDouble: makeIpc } = require("../helpers/ipc-fixture.js");

/**
 * Proxy inert stub: absorbs any property read / call / construction without
 * touching disk, network or timers. `then` is undefined so it never looks
 * thenable to an await.
 */
function inertStub() {
  const target = function () {};
  return new Proxy(target, {
    get: (_t, prop) => {
      if (prop === "then") return undefined;
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "toString") return () => "";
      return inertStub();
    },
    apply: () => inertStub(),
    construct: () => inertStub(),
  });
}

/**
 * Injected deps. `app` stays inert (no Electron), config is an in-memory object
 * with call counters so a guard that refuses early can be proven to refuse
 * BEFORE it reaches the config layer.
 */
function baseDeps(overrides) {
  const cfg = {
    appControlScanConsent: null,
    appControlLastScan: null,
    appControlApps: [],
  };
  const calls = { checkSecurity: [], loadConfig: 0, saveConfig: [] };
  const deps = {
    app: inertStub(),
    checkSecurity(capability) {
      calls.checkSecurity.push(capability);
      return true;
    },
    loadConfig() {
      calls.loadConfig += 1;
      return cfg;
    },
    saveConfig(next) {
      calls.saveConfig.push(next);
    },
    __cfg: cfg,
    __calls: calls,
  };
  return Object.assign(deps, overrides || {});
}

/** Register the REAL module into a fresh ipcMain and return the recording. */
function registerFresh(deps) {
  const harness = makeIpc();
  const mod = require(MODULE_PATH);
  mod.registerScHandlers(harness.ipcMain, deps || baseDeps());
  return harness;
}

describe("sc-handlers — IPC registration contract (25 channels)", () => {
  it("registers exactly EXPECTED_CHANNELS.length handle() channels in exact source order", () => {
    const { handled, listened } = registerFresh();

    expect(handled).toEqual(EXPECTED_CHANNELS);
    expect(handled).toHaveLength(EXPECTED_CHANNELS.length);
    // zero ipcMain.on(): this module is request/response only
    expect(listened).toEqual([]);
  });

  it("exposes no extra and no duplicate channels (Set equality)", () => {
    const { handled } = registerFresh();
    const unique = new Set(handled);

    expect(unique.size).toBe(handled.length);
    expect([...unique].sort()).toEqual([...EXPECTED_CHANNELS].sort());
    expect(unique.has("sc.getConfig")).toBe(true);
    expect(unique.has("appcontrol.list-apps")).toBe(true);
    // guarded seams the rest of the app depends on
    expect(unique.has("appcontrol.set-consent")).toBe(true);
    expect(unique.has("sc.execute")).toBe(true);
  });

  it("maps every channel to a callable handler", () => {
    const { handlers } = registerFresh();

    for (const channel of EXPECTED_CHANNELS) {
      expect(typeof handlers[channel], `${channel} must be a function`).toBe("function");
    }
  });

  it("two fresh ipcMain instances get identical channel lists (deterministic)", () => {
    const first = registerFresh();
    const second = registerFresh();

    expect(first.handled).toEqual(second.handled);
    expect(first.listened).toEqual(second.listened);
    // re-registering must not accumulate state on the module
    expect(first.handled).toHaveLength(EXPECTED_CHANNELS.length);
  });

  it("registers without throwing on inert Proxy deps", () => {
    const proxyDeps = new Proxy(function () {}, {
      get: (_t, prop) => (prop === "then" ? undefined : inertStub()),
    });
    const harness = makeIpc();

    expect(() => require(MODULE_PATH).registerScHandlers(harness.ipcMain, proxyDeps)).not.toThrow();
    expect(harness.handled).toEqual(EXPECTED_CHANNELS);
  });
});

describe("sc-handlers — behaviour / error contracts", () => {
  const GATED = ["appcontrol.set-consent", "appcontrol.manual-scan", "appcontrol.probe-app", "appcontrol.add-app"];

  it("App Control gate refuses with the documented error and never reaches the config layer", async () => {
    const seen = [];
    const deps = baseDeps({
      checkSecurity: (cap) => {
        seen.push(cap);
        return false;
      },
    });
    const { handlers } = registerFresh(deps);

    for (const channel of GATED) {
      const result = await handlers[channel]({}, "some-app");

      expect(result, `${channel} must refuse`).toEqual(APP_CONTROL_REFUSAL);
    }

    // the guard fires BEFORE any delegate: no config read, no config write
    expect(seen).toEqual(["appControl", "appControl", "appControl", "appControl"]);
    expect(deps.__calls.loadConfig).toBe(0);
    expect(deps.__calls.saveConfig).toEqual([]);
  });

  it("appcontrol.get-consent projects config into the documented shape", async () => {
    const populated = baseDeps({
      loadConfig: () => ({
        appControlScanConsent: "always",
        appControlLastScan: "2026-11-09T05:00:00.000Z",
        appControlApps: [{ name: "word" }, { name: "excel" }],
      }),
    });
    const populatedShape = await registerFresh(populated).handlers["appcontrol.get-consent"]({}, undefined);

    expect(populatedShape).toEqual({
      ok: true,
      consent: "always",
      lastScan: "2026-11-09T05:00:00.000Z",
      appCount: 2,
    });

    // defaults: a fresh install has no consent, no scan, zero apps
    const empty = baseDeps({ loadConfig: () => ({}) });
    const emptyShape = await registerFresh(empty).handlers["appcontrol.get-consent"]({}, undefined);

    expect(emptyShape).toEqual({
      ok: true,
      consent: null,
      lastScan: null,
      appCount: 0,
    });
  });

  it.runIf(process.platform !== "win32")(
    "sc.runPowerShell fails closed off-Windows with a readable error",
    async () => {
      const { handlers } = registerFresh();

      await expect(handlers["sc.runPowerShell"]({}, "Get-Process")).rejects.toThrow("Windows only");
    },
  );

  it("milestone proceed/cancel are idempotent for unknown ids", () => {
    const { handlers } = registerFresh();

    // both handlers are synchronous: unknown ids must be a silent no-op, never a throw
    expect(handlers["sc.milestoneProceed"]({}, "never-registered")).toEqual({
      ok: true,
    });
    expect(handlers["sc.milestoneCancel"]({}, "never-registered")).toEqual({
      ok: true,
    });
  });
});
