/**
 * P3 IPC smoke — integration-oauth-handlers (C786/C787 ring 10)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/integration-oauth-handlers.js and drives the REAL
 * registerIntegrationOauthHandlers(ipcMain, deps) against a fresh in-memory
 * ipcMain.
 *
 * Why this module (fresh C786 census 2026-11-09 17:09, real disk bytes):
 *   src/ipc/integration-oauth-handlers.js — 11,326B / 16 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. r126 pins only
 *        its require-order inside main.js; d31 tests integrations/oauth.js
 *        (a different file); intcaps-ghost-fallback registers
 *        integration-mcp-handlers.js (also a different file).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... 16 — a ">= 16"
 *        count-only contract (assertModuleSmoke swallows every throw), so all
 *        16 channel names AND their order were unguarded.
 *
 * Blast radius: OAuth credential flows + tool.web/video/music bridge + the
 * CRITICAL syncOAuthConnector() fan-out that activates LLM tools immediately
 * after authorization (gmail → gmail + google-calendar + google-drive +
 * google-tasks, microsoft → 5 connectors).
 *
 * No real disk, no network, no spawn, no timers, no electron. Every behaviour
 * assertion rides an injected dep. oauth.connect / oauth.connect-microsoft are
 * deliberately NOT invoked (they start a real http callback server);
 * tool.web/video/music are not invoked (they require heavy tool modules) —
 * their registration is still pinned by name+order.
 */
"use strict";

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "integration-oauth-handlers.js");
const { makeIpc } = require("../helpers/ipc-fixture.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  // ── ComfyUI safety scanner ──
  "comfyui.scan",
  // ── integration capabilities ──
  "integration-capability-catalog",
  "integration-resolved-capabilities",
  "integration-resolved-capability",
  "integration-info",
  // ── oauth core ──
  "oauth.connect",
  "oauth.exchange",
  "oauth.status",
  "oauth.refresh",
  "oauth.disconnect",
  "oauth.save-credentials",
  "oauth.connect-microsoft",
  "oauth.check-configured",
  // ── tool bridge ──
  "tool.web",
  "tool.video",
  "tool.music",
];

/** Inert stand-in for any dep: property access returns a callable that
 *  resolves undefined and never throws (register-time safety). */
function inertStub() {
  return new Proxy(
    { then: undefined },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return () => undefined;
      },
    },
  );
}

describe("integration-oauth-handlers IPC registration contract (C786/C787)", () => {
  test("G1 registers exactly the 16 expected channels in exact source order", () => {
    const ipc = makeIpc();
    require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, {
      integrationManager: inertStub(),
      oauth: inertStub(),
      _safetyScanner: inertStub(),
      loadConfig: () => ({}),
      HQ_CONFIG: { ports: { oauth: 0 } },
    });
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
  });

  test("G2 channel set has no extras and no duplicates", () => {
    const ipc = makeIpc();
    require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, {
      integrationManager: inertStub(),
      oauth: inertStub(),
      _safetyScanner: inertStub(),
      loadConfig: () => ({}),
      HQ_CONFIG: { ports: { oauth: 0 } },
    });
    const names = ipc.handles.map((h) => h.ch);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(names)).toEqual(new Set(EXPECTED_CHANNELS));
    expect(names.length).toBe(16);
  });

  test("G3 every handler is a function", () => {
    const ipc = makeIpc();
    require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, {
      integrationManager: inertStub(),
      oauth: inertStub(),
      _safetyScanner: inertStub(),
      loadConfig: () => ({}),
      HQ_CONFIG: { ports: { oauth: 0 } },
    });
    for (const { ch, fn } of ipc.handles) {
      expect(typeof fn).toBe("function");
    }
  });

  test("G4 two fresh ipcMain instances give identical registrations (determinism)", () => {
    const deps = () => ({
      integrationManager: inertStub(),
      oauth: inertStub(),
      _safetyScanner: inertStub(),
      loadConfig: () => ({}),
      HQ_CONFIG: { ports: { oauth: 0 } },
    });
    const a = makeIpc();
    const b = makeIpc();
    require(MODULE_PATH).registerIntegrationOauthHandlers(a, deps());
    require(MODULE_PATH).registerIntegrationOauthHandlers(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
  });

  test("G5 register never throws even with inert Proxy deps (missing-everything boot)", () => {
    const ipc = makeIpc();
    expect(() =>
      require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, {
        integrationManager: inertStub(),
        oauth: inertStub(),
        _safetyScanner: inertStub(),
        loadConfig: inertStub(),
        HQ_CONFIG: undefined,
      }),
    ).not.toThrow();
    expect(ipc.handles.length).toBe(16);
  });

  test("G6 zero ipcMain.on listeners (handle-only surface)", () => {
    const ipc = makeIpc();
    require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, {
      integrationManager: inertStub(),
      oauth: inertStub(),
      _safetyScanner: inertStub(),
      loadConfig: () => ({}),
      HQ_CONFIG: { ports: { oauth: 0 } },
    });
    expect(ipc.ons).toEqual([]);
  });
});

describe("integration-oauth-handlers behaviour contracts (injected deps only)", () => {
  /** Build a real registrar harness with recording oauth/manager deps. */
  function harness(overrides) {
    const ipc = makeIpc();
    const calls = { scanner: [], disconnect: [], exchange: [], saveConnection: [], loadConnector: [] };
    const oauth = Object.assign(
      {
        connectService: async (s) => ({ success: true, service: s }),
        exchangeCode: async (service, code) => ({ success: true, tokens: { at: "t" } }),
        saveConnection: (service, tokens) => {
          calls.saveConnection.push({ service, tokens });
          return { saved: true };
        },
        getConnectionStatus: () => ({ gmail: true }),
        refreshAccessToken: async (s) => ({ success: true, service: s }),
        disconnectService: (s) => {
          calls.disconnect.push(s);
          return { success: true, disconnected: s };
        },
        saveOAuthCredentials: (p, id, secret) => ({ success: true, provider: p }),
        checkOAuthConfigured: (s) => s === "gmail",
      },
      overrides?.oauth || {},
    );
    const integrationManager = Object.assign(
      {
        loadConnector: (id) => {
          calls.loadConnector.push(id);
          return { loadCredentials() {} };
        },
      },
      overrides?.integrationManager || {},
    );
    let scannerResult = { allowed: true, reason: "clean" };
    let scannerImpl = async (p) => {
      calls.scanner.push(p);
      return scannerResult;
    };
    const deps = {
      integrationManager,
      oauth,
      _safetyScanner: (p) => scannerImpl(p),
      loadConfig: () => ({ ports: { oauth: 0 } }),
      HQ_CONFIG: { ports: { oauth: 0 } },
    };
    require(MODULE_PATH).registerIntegrationOauthHandlers(ipc, deps);
    const by = (ch) => ipc.handles.find((h) => h.ch === ch).fn;
    return { ipc, by, calls, setScannerResult: (r) => (scannerResult = r), setScannerImpl: (f) => (scannerImpl = f) };
  }

  test("B1 comfyui.scan delegates to the injected scanner and returns its verdict (identity)", async () => {
    const h = harness();
    h.setScannerResult({ allowed: false, reason: "nsfw", details: { score: 0.9 } });
    const out = await h.by("comfyui.scan")(null, "/tmp/x.png");
    expect(out).toEqual({ allowed: false, reason: "nsfw", details: { score: 0.9 } });
    expect(h.calls.scanner).toEqual(["/tmp/x.png"]);
  });

  test("B2 comfyui.scan FAILS OPEN when the scanner throws — never blocks on error", async () => {
    const h = harness();
    h.setScannerImpl(async () => {
      throw new Error("scanner exploded");
    });
    const out = await h.by("comfyui.scan")(null, "/tmp/x.png");
    // Fail-open security contract: an unreachable scanner must not hard-block the user.
    expect(out.allowed).toBe(true);
    expect(out.reason).toBe("error");
    expect(out.details.error).toBe("scanner exploded");
  });

  test("B3 oauth.save-credentials rejects missing provider/clientId with the exact guard message", async () => {
    const h = harness();
    const out = await h.by("oauth.save-credentials")(null, { provider: "", clientId: "" });
    expect(out).toEqual({ success: false, error: "provider and clientId are required." });
  });

  test("B4 oauth.status wraps oauth.getConnectionStatus() payload (identity, success envelope)", async () => {
    const h = harness();
    const out = await h.by("oauth.status")();
    expect(out).toEqual({ success: true, connections: { gmail: true } });
  });

  test("B5 oauth.disconnect delegates to oauth.disconnectService(service) and returns its result", async () => {
    const h = harness();
    const out = await h.by("oauth.disconnect")(null, "gmail");
    expect(out).toEqual({ success: true, disconnected: "gmail" });
    expect(h.calls.disconnect).toEqual(["gmail"]);
  });

  test("B6 oauth.exchange SUCCESS fans out the CRITICAL gmail connector sync (4 connectors, no restart)", async () => {
    const h = harness();
    const out = await h.by("oauth.exchange")(null, { service: "gmail", code: "c123" });
    // Merge contract: exchange result + saveConnection result
    expect(out).toEqual({ success: true, tokens: { at: "t" }, saved: true });
    expect(h.calls.saveConnection).toEqual([{ service: "gmail", tokens: { at: "t" } }]);
    // CRITICAL: gmail authorization activates the whole google family immediately.
    expect(h.calls.loadConnector.sort()).toEqual(["gmail", "google-calendar", "google-drive", "google-tasks"]);
  });

  test("B7 oauth.exchange FAILED exchange short-circuits — no save, no connector sync", async () => {
    const h = harness({
      oauth: { exchangeCode: async () => ({ success: false, error: "bad code" }) },
    });
    const out = await h.by("oauth.exchange")(null, { service: "gmail", code: "nope" });
    expect(out).toEqual({ success: false, error: "bad code" });
    expect(h.calls.saveConnection).toEqual([]);
    expect(h.calls.loadConnector).toEqual([]);
  });

  test("B8 oauth.exchange non-google service syncs exactly itself (no fan-out)", async () => {
    const h = harness();
    await h.by("oauth.exchange")(null, { service: "notion", code: "c" });
    expect(h.calls.loadConnector).toEqual(["notion"]);
  });

  test("B9 oauth.check-configured returns the oauth.checkOAuthConfigured(service) verdict", async () => {
    const h = harness();
    expect(await h.by("oauth.check-configured")(null, "gmail")).toEqual({ configured: true });
    expect(await h.by("oauth.check-configured")(null, "slack")).toEqual({ configured: false });
  });

  test("B10 oauth.check-configured degrades to false when the helper is absent (old oauth dep)", async () => {
    const h = harness({
      oauth: { checkOAuthConfigured: undefined },
    });
    const out = await h.by("oauth.check-configured")(null, "gmail");
    expect(out).toEqual({ configured: false });
  });
});
