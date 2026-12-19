/**
 * P3 IPC smoke — integration-mcp-handlers (C783 ring 7)
 *
 * OUTSIDE CONTRACT ONLY. This file never builds a local replica of the module:
 * it require()s the real src/ipc/integration-mcp-handlers.js and drives the real
 * register(ipcMain, deps) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C783 census, 2026-11-09, real disk bytes):
 *   src/ipc/integration-mcp-handlers.js — 10,236B / 27 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (no *ipc-smoke* file names it) ............ ABSENT
 *   Layer 2 (test that really calls register) ......... PARTIAL — intcaps-ghost-fallback
 *        registers it but only pins 1 of 27 channels (behaviour, no channel list).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... 27 — a ">= 27" count-only
 *        assertion: it passes even if every single channel name is renamed.
 *   => 26 of 27 channels had ZERO exact channel-name / order contract. That is the
 *      gap this ring closes. Reported honestly as PARTIAL, not as zero.
 *
 * No real disk, no network, no timers, no relaunch, no electron.
 */
"use strict";

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "integration-mcp-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  // security status
  "get-security-status",
  // integration surface
  "integration-list",
  "get-integrations",
  "integration-setup",
  "integration-test",
  "integration-disconnect",
  "integration-save-state",
  "integration-connect",
  "integration-tools",
  "integration-health-status",
  // MCP surface
  "mcp-list-servers",
  "mcp-add-server",
  "mcp-remove-server",
  "mcp-start-server",
  "mcp-stop-server",
  "mcp-restart-server",
  "mcp-server-tools",
  "mcp-all-tools",
  "mcp-toggle-server",
  "mcp-set-enabled",
  "mcp-test-server",
  "mcp-get-tools",
  "mcp-catalog",
  "mcp-server-status",
  // security settings + url check
  "save-security-setting",
  "check-url",
  // resolved capabilities
  "get-resolved-integration-capabilities",
  // channel removal
  "delete-channel",
];

// [L115 65992d-triplet fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcDouble). Local alias keeps call sites.
const { makeIpcDouble: makeIpc } = require("../helpers/ipc-fixture.js");

/** Dependencies that resolve to "nothing initialised" — the inert baseline. */
function nullDeps() {
  return {
    getIntegrationManager: () => null,
    getMcpManager: () => null,
    loadConfig: () => ({}),
    saveConfig: () => {},
    getToolExecutor: () => null,
  };
}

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

/** Register the REAL module into a fresh ipcMain and return the recording. */
function registerFresh(deps) {
  const harness = makeIpc();
  const mod = require(MODULE_PATH);
  mod.register(harness.ipcMain, deps || nullDeps());
  return harness;
}

describe("integration-mcp-handlers — IPC registration contract (28 channels)", () => {
  // ── 1. exact channel names AND exact source order ────────────────────────
  it("registers exactly 28 handle() channels in exact source order", () => {
    const { handled } = registerFresh();
    // toEqual on the array pins BOTH membership and order. A rename or a
    // reorder both go red here.
    expect(handled).toEqual(EXPECTED_CHANNELS);
  });

  it("has no duplicate channels and no unregistered extras", () => {
    const { handled, handlers } = registerFresh();
    const unique = new Set(handled);
    expect(unique.size).toBe(handled.length); // no dupes
    expect(unique.size).toBe(28);
    expect(handled.length).toBe(EXPECTED_CHANNELS.length); // no extras
    // nothing registered that the contract does not name
    for (const channel of handled) {
      expect(EXPECTED_CHANNELS).toContain(channel);
    }
    expect(Object.keys(handlers).length).toBe(28);
  });

  it("every registered handler is a function", () => {
    const { handlers, handled } = registerFresh();
    for (const channel of handled) {
      expect(typeof handlers[channel]).toBe("function");
    }
  });

  // ── 2. ipcMain.on surface (module has none — pin the zero) ──────────────
  it("registers zero ipcMain.on listeners (all 28 are invoke/handle)", () => {
    const { listened } = registerFresh();
    expect(listened).toEqual([]);
    expect(listened.length).toBe(0);
  });

  // ── 3. determinism across two independent ipcMain instances ─────────────
  it("is deterministic across two fresh ipcMain instances", () => {
    const first = registerFresh();
    const second = registerFresh();
    expect(second.handled).toEqual(first.handled);
    expect(first.handled).toEqual(EXPECTED_CHANNELS);
    expect(second.listened).toEqual(first.listened);
  });

  // ── 4. registration must not explode on inert deps ──────────────────────
  it("does not throw at registration time with minimal null deps", () => {
    let harness;
    expect(() => {
      harness = registerFresh(nullDeps());
    }).not.toThrow();
    expect(harness.handled.length).toBe(28);
  });

  it("does not throw at registration time with Proxy inert stub deps", () => {
    const deps = {
      getIntegrationManager: inertStub(),
      getMcpManager: inertStub(),
      loadConfig: inertStub(),
      saveConfig: inertStub(),
      getToolExecutor: inertStub(),
    };
    let harness;
    expect(() => {
      harness = registerFresh(deps);
    }).not.toThrow();
    expect(harness.handled).toEqual(EXPECTED_CHANNELS);
  });

  // ── 5. behaviour / error contracts (the ones a rename would not catch) ──
  it("integration-setup returns the standard not-initialised error envelope", async () => {
    const { handlers } = registerFresh(nullDeps());
    const out = await handlers["integration-setup"]({}, { id: "gmail", credentials: {} });
    expect(out).toEqual({
      success: false,
      error: "Integration manager not initialized",
    });
  });

  it("integration-connect rejects every type except imap, then delegates imap", async () => {
    const calls = [];
    const manager = {
      setupIntegration: async (id, credentials) => {
        calls.push([id, credentials]);
        return { success: true, id };
      },
    };
    const { handlers } = registerFresh({
      ...nullDeps(),
      getIntegrationManager: () => manager,
    });

    const rejected = await handlers["integration-connect"]({}, "smtp", {});
    expect(rejected).toEqual({ success: false, error: "Only IMAP supported" });
    expect(calls.length).toBe(0); // guard fires BEFORE the delegate

    const ok = await handlers["integration-connect"]({}, "imap", { user: "u" });
    expect(calls).toEqual([["imap", { user: "u" }]]);
    expect(ok).toEqual({ success: true, id: "imap" });
  });

  it("mcp-toggle-server flips connected->stopped and stopped->connected (real manager statuses)", async () => {
    const stopped = [];
    const started = [];
    let live = true;
    const mcpManager = {
      getServerStatus: () => ({ status: live ? "connected" : "stopped" }),
      stopServer: async (name) => {
        stopped.push(name);
        live = false;
      },
      startServer: async (name) => {
        started.push(name);
        live = true;
      },
    };
    const { handlers } = registerFresh({
      ...nullDeps(),
      getMcpManager: () => mcpManager,
    });

    // 2026-12-19 audit: the old handler only stopped when status === "running",
    // which the real manager never emits (lazy|starting|connected|stopped|error)
    // — a connected server could never be toggled off.
    const off = await handlers["mcp-toggle-server"]({}, "srv");
    expect(off).toEqual({ success: true, status: "stopped" });
    expect(stopped).toEqual(["srv"]);

    const on = await handlers["mcp-toggle-server"]({}, "srv");
    expect(on).toEqual({ success: true, status: "connected" });
    expect(started).toEqual(["srv"]);
  });

  it("mcp-set-enabled delegates to manager.setServerEnabled and returns the persisted flag", async () => {
    const calls = [];
    const mcpManager = {
      setServerEnabled: async (name, enabled) => {
        calls.push([name, enabled]);
        return { status: enabled ? "connected" : "stopped", toolCount: 1, error: null };
      },
    };
    const { handlers } = registerFresh({
      ...nullDeps(),
      getMcpManager: () => mcpManager,
    });

    const off = await handlers["mcp-set-enabled"]({}, "srv", false);
    expect(off.success).toBe(true);
    expect(off.enabled).toBe(false);
    expect(off.status.status).toBe("stopped");

    const on = await handlers["mcp-set-enabled"]({}, "srv", true);
    expect(on.success).toBe(true);
    expect(on.enabled).toBe(true);
    expect(calls).toEqual([
      ["srv", false],
      ["srv", true],
    ]);
  });

  it("mcp-add-server refuses a config with no id/name and never calls the manager", async () => {
    const added = [];
    const mcpManager = {
      addServer: async (...args) => {
        added.push(args);
        return {};
      },
    };
    const { handlers } = registerFresh({
      ...nullDeps(),
      getMcpManager: () => mcpManager,
    });

    const bad = await handlers["mcp-add-server"]({}, { command: "node" });
    expect(bad).toEqual({
      success: false,
      error: "Server config missing id/name",
    });
    expect(added.length).toBe(0);
  });

  it("delete-channel reports Channel not found without saving config", async () => {
    const saves = [];
    const { handlers } = registerFresh({
      ...nullDeps(),
      loadConfig: () => ({ channels: { discord: { token: "t" } } }),
      saveConfig: (cfg) => saves.push(cfg),
    });

    const missing = await handlers["delete-channel"]({}, "slack");
    expect(missing).toEqual({ success: false, error: "Channel not found" });
    expect(saves.length).toBe(0);

    const removed = await handlers["delete-channel"]({}, "discord");
    expect(removed.success).toBe(true);
    expect(removed.message).toContain("discord");
    expect(saves.length).toBe(1);
    expect(saves[0].channels).toEqual({});
  });

  it("save-security-setting coerces to boolean and syncs toolExecutor.developerMode", async () => {
    const cfg = {};
    const saves = [];
    const toolExecutor = { developerMode: false };
    const { handlers } = registerFresh({
      ...nullDeps(),
      loadConfig: () => cfg,
      // [2026-11-23 grace] stub mirrors PRODUCTION contract from 5bbe6efa8 (#4449): config-store.saveConfig()
      // returns {success:true}/{success:false,error}. Old stub returned saves.push()'s number, so the
      // handler's `_saved.success` gate read falsy -> {success:false,error:"config write failed"}. Fixture lie, not a bug.
      saveConfig: (c) => {
        saves.push(JSON.parse(JSON.stringify(c)));
        return { success: true };
      },
      getToolExecutor: () => toolExecutor,
    });

    const out = await handlers["save-security-setting"]({}, { setting: "developerMode", enabled: 1 });
    // [2026-11-23 grace] envelope upgraded by 5bbe6efa8 (#4449): success now names what was written.
    expect(out).toMatchObject({ success: true, setting: "developerMode", enabled: true });
    expect(cfg.security.developerMode).toBe(true); // coerced, not 1
    expect(toolExecutor.developerMode).toBe(true);
    expect(saves.length).toBe(1);
  });

  it("check-url reports failures as { ok:false } instead of throwing (stubbed fetch)", async () => {
    const originalFetch = global.fetch;
    const { handlers } = registerFresh(nullDeps());
    try {
      global.fetch = async () => {
        throw new Error("stub-down");
      };
      const bad = await handlers["check-url"]({}, "http://stub.invalid");
      expect(bad.ok).toBe(false);
      expect(bad.error).toBe("stub-down");

      global.fetch = async () => ({ ok: true, status: 204 });
      const good = await handlers["check-url"]({}, "http://stub.invalid");
      expect(good).toEqual({ ok: true, status: 204 });
    } finally {
      if (originalFetch === undefined) delete global.fetch;
      else global.fetch = originalFetch;
    }
  });
});
