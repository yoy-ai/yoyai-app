/**
 * OAuth callback server — single owner (debt P2 26.0, PR #4290 rewrite)
 *
 * ROOT CAUSE THIS TEST PINS
 * The IPC OAuth registrar pre-started a SECOND callback server on the FIXED
 * port HQ_CONFIG.ports.oauth (8897/8877) while src/integrations/oauth.js
 * connectService() already completed every token exchange on its own
 * ephemeral-port server (listen(0), redirect URI derived from the real port) —
 * the duplicate had no consumers beyond pre-starting itself, and its
 * EADDRINUSE same-port-retry/fallback machinery was the sole source of ~1,927
 * EADDRINUSE errors in the log (the listener died quietly, so "Connect" looked
 * broken even though token exchange never used it).
 *
 * CONTRACT (single owner)
 *   The IPC registrar MUST NOT create or listen on any HTTP server of its own.
 *   Sole owner of the callback listener is src/integrations/oauth.js.
 *
 * FAIL-ON-PARENT PROOF
 *   Parent 5b739b857: _createOAuthCallbackServer() did
 *     require("http").createServer(...) then server.listen(port)
 *   → this file fails at "never calls http.createServer".
 *   After fix f39b749b5+: _createOAuthCallbackServer() returns null and no
 *   server is constructed → this file passes.
 *
 * SINGLE OWNER of this assertion: this file. No other test asserts the
 * absence of an IPC-owned callback server, so a regression un-reds exactly
 * here and nowhere else.
 */
const http = require("http");
const { registerIntegrationOauthHandlers } = require("../../ipc/integration-oauth-handlers.js");

// ── controllable fake IPC surface ─────────────────────────────────────────────
function buildIpcMain() {
  const channels = new Map();
  return {
    handle: (name, fn) => channels.set(name, fn),
    removeHandler: (name) => channels.delete(name),
    _channels: channels,
  };
}

function buildDeps() {
  const calls = { connectService: [], exchangeCode: [], syncConnectors: [] };
  return {
    calls,
    deps: {
      _safetyScanner: async () => ({ allowed: true }),
      loadConfig: () => ({ security: { enhancements: {} } }),
      integrationManager: {
        loadConnector: (id) => {
          calls.syncConnectors.push(id);
          return { loadCredentials: () => {}, getInfo: () => ({ id }) };
        },
        getCapabilityCatalog: () => [],
        getResolvedCapabilities: () => [],
        getResolvedCapability: () => null,
      },
      oauth: {
        connectService: async (s) => {
          calls.connectService.push(s);
          return { success: true };
        },
        exchangeCode: async () => ({ success: true, tokens: {} }),
        saveConnection: () => ({ success: true }),
        getConnectionStatus: () => ({}),
        refreshAccessToken: async () => ({ success: true }),
        disconnectService: () => ({ success: true }),
        saveOAuthCredentials: () => ({ success: true }),
        checkOAuthConfigured: () => true,
      },
    },
  };
}

describe("OAuth callback server — single owner (IPC must not own a listener)", () => {
  let originalCreateServer;
  let createServerCalls;

  beforeEach(() => {
    createServerCalls = [];
    originalCreateServer = http.createServer;
    // Spy WITHOUT invoking the real factory: any call is the regression.
    http.createServer = (...args) => {
      createServerCalls.push(args);
      const real = originalCreateServer.apply(http, args);
      return real;
    };
  });

  afterEach(() => {
    http.createServer = originalCreateServer;
  });

  it("registers the oauth.* channels without constructing an HTTP server", () => {
    const ipcMain = buildIpcMain();
    const { deps } = buildDeps();

    registerIntegrationOauthHandlers(ipcMain, deps);

    expect(ipcMain._channels.has("oauth.connect")).toBe(true);
    expect(ipcMain._channels.has("oauth.exchange")).toBe(true);
    expect(ipcMain._channels.has("oauth.connect-microsoft")).toBe(true);
    // The registrar itself must never build a listener at registration time.
    expect(createServerCalls.length).toBe(0);
  });

  it("startOAuthCallbackServer() returned to main.js is a no-op (returns null, opens no server)", () => {
    const ipcMain = buildIpcMain();
    const { deps } = buildDeps();

    const { startOAuthCallbackServer } = registerIntegrationOauthHandlers(ipcMain, deps);

    expect(typeof startOAuthCallbackServer).toBe("function");
    const result = startOAuthCallbackServer();

    // Parent 5b739b857 returned the fixed-port http.Server here → FAIL.
    expect(result).toBeNull();
    expect(createServerCalls.length).toBe(0);
  });

  it("serving oauth.connect does not open an IPC-owned callback server", async () => {
    const ipcMain = buildIpcMain();
    const { deps, calls } = buildDeps();

    registerIntegrationOauthHandlers(ipcMain, deps);
    const handler = ipcMain._channels.get("oauth.connect");
    const res = await handler({}, "gmail");

    expect(res).toEqual({ success: true });
    expect(calls.connectService).toEqual(["gmail"]);
    // Pre-starting the duplicate server on connect is the exact regression.
    expect(createServerCalls.length).toBe(0);
  });

  it("oauth.connect-microsoft does not open an IPC-owned callback server", async () => {
    const ipcMain = buildIpcMain();
    const { deps, calls } = buildDeps();

    registerIntegrationOauthHandlers(ipcMain, deps);
    const handler = ipcMain._channels.get("oauth.connect-microsoft");
    await handler({});

    expect(calls.connectService).toEqual(["microsoft"]);
    expect(createServerCalls.length).toBe(0);
  });
});
