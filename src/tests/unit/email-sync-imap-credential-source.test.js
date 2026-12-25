// email-sync-imap-credential-source.test.js — [2026-12-09] A-③ prerequisite (Hugo)
//
// WHY THIS EXISTS
// The Connect wizard stores the IMAP app password ONLY in the connector's encrypted
// store (integration-connect "imap" → manager.setupIntegration → BaseConnector.saveCredentials)
// and writes { provider, email, connected, imapHost?, imapPort? } — no password — into
// cfg.connectors.email. email-sync-start read ONLY cfg.connectors.email, so every
// wizard-connected IMAP account was answered "No email account configured" forever.
//
// WHAT THIS GUARDS
//   W1–W6  the zone (applyEmailSyncOAuthZone) alone, with an injected bridge
//   H1–H4  server resolution: ONE owner for provider presets (the connector's getPreset)
//   D1–D5  disconnect safety: the connector store is only a source for the SAME config account
//   X1–X3  the REAL production chain: createIpcWiring → email-handlers.js → the zone.
//          The zone ctx is hand-listed key by key in email-handlers.js, so a bridge that
//          exists in ipc-wiring.js but is not forwarded there is dead in production —
//          the W tests cannot see that (they feed the zone directly).

// describe/it/expect are vitest globals (vitest 4: require("vitest") from CJS test files is forbidden — see w341 lesson)
const path = require("path");
const Module = require("module");

const { applyEmailSyncOAuthZone } = require("../../ipc/email-handlers-sync-oauth.js");
const { createIpcWiring } = require("../../main/ipc-wiring.js");

const NO_ACCOUNT = { error: "No email account configured. Connect via Settings → Email." };
// The real connector's rule for this address (src/integrations/connectors/imap.js getPreset / IMAP_PRESETS).
const ICLOUD_PRESET = { host: "imap.mail.me.com", port: 993, requiresAppPassword: true };
const ICLOUD_CREDS = { email: "boss@icloud.com", password: "app-pw", imapPort: 993 };

function buildIpcMain() {
  const handlers = {};
  return {
    handlers,
    ipcMain: {
      handle: (ch, fn) => {
        handlers[ch] = fn;
      },
      on() {},
    },
  };
}

function fakeGmailSync(calls) {
  return {
    sync: async (o) => {
      calls.sync.push(o);
      return { processed: 1, mode: o.mode };
    },
    // [email-sync-wiring] IMAP sync gates on this._credentials — only configure() sets it.
    // OAuth mode is syncViaAPI() fed by setAccessToken(); sync() is IMAP-only.
    configure(creds) {
      calls.configure = creds;
      return true;
    },
    setAccessToken(t) {
      calls.token = t;
    },
    syncViaAPI: async (o) => {
      calls.api.push(o);
      return { processed: 1, mode: "oauth" };
    },
    cancel() {},
    getStatus: () => ({}),
    listFolders: async () => [],
    estimateSync: async () => ({}),
  };
}

function mount(cfgOverrides, extraCtx) {
  const calls = { sync: [], api: [] };
  const cfg = Object.assign({ emailMemory: {}, connectors: { email: {} } }, cfgOverrides);
  const ctx = Object.assign(
    {
      loadConfig: () => cfg,
      saveConfig: () => ({ success: true }),
      DATA_DIR: "/fake-data",
      getDATA_DIR: () => "/fake-data",
      getPath: (_k, d) => d || "/fake",
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => true }] },
      path,
      fs: { existsSync: () => false, readdirSync: () => [], statSync: () => ({ mtime: new Date() }) },
      fileAgent: { _ready: false },
      accountManager: {
        init() {},
        listAccounts: () => [],
        addAccount: () => ({ success: false }),
        removeAccount: () => ({}),
        setEnabled: () => ({}),
      },
      gmailSync: fakeGmailSync(calls),
      gmailOAuth: { loadTokens: () => false, getValidToken: async () => null },
      detectProvider: async () => ({}),
      listProviders: () => [],
      getProviderSettings: () => ({}),
      sessionTrustedTools: new Map(),
    },
    extraCtx,
  );
  const { handlers, ipcMain } = buildIpcMain();
  applyEmailSyncOAuthZone(ipcMain, ctx);
  return { handlers, calls };
}

// Bridge answer shape: { credentials, preset }. `preset` is the connector's own preset
// for this address (null when the provider is unknown).
const bridge = (credentials, preset) => () => ({ credentials, preset });

// The wizard's auto-detect path: provider detected, password only in the connector store.
const AUTO_CFG = { connectors: { email: { provider: "icloud", email: "boss@icloud.com", connected: true } } };

describe("email-sync-start — IMAP credential source (zone, injected bridge)", () => {
  it("W1: wizard-connected IMAP (password only in connector store) syncs with the stored password", async () => {
    const { handlers, calls } = mount(AUTO_CFG, { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) });
    const out = await handlers["email-sync-start"]({}, { since: "1m" });
    expect(out.mode).toBe("imap");
    expect(calls.sync[0]).toMatchObject({ mode: "imap", email: "boss@icloud.com", password: "app-pw", since: "1m" });
  });

  it("W2: connector store has NO password → explicit error, gmailSync.sync never called", async () => {
    const { handlers, calls } = mount(AUTO_CFG, {
      loadImapCredentials: bridge({ email: "boss@icloud.com" }, ICLOUD_PRESET),
    });
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("W3: loader throws (corrupt payload) → explicit error, no crash, sync never called", async () => {
    const { handlers, calls } = mount(AUTO_CFG, {
      loadImapCredentials: () => {
        throw new Error("corrupt payload");
      },
    });
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("W4 (control): config password still wins when both stores have one", async () => {
    const { handlers, calls } = mount(
      {
        connectors: {
          email: { email: "boss@icloud.com", appPassword: "cfg-pw", connected: true, imapHost: "mail.example.com" },
        },
      },
      { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) },
    );
    await handlers["email-sync-start"]({}, {});
    expect(calls.sync[0]).toMatchObject({ password: "cfg-pw", host: "mail.example.com" });
  });

  it("W4b: legacy account (password in config) with NO stored host and a known provider → the connector's server, not the old guess", async () => {
    // Before the bridge this went to the inline guess: every non-Gmail address → Yahoo.
    const { handlers, calls } = mount(
      { connectors: { email: { email: "boss@icloud.com", appPassword: "cfg-pw" } } },
      { loadImapCredentials: bridge({ email: "boss@icloud.com" }, ICLOUD_PRESET) },
    );
    const out = await handlers["email-sync-start"]({}, {});
    expect(out.mode).toBe("imap");
    expect(calls.sync[0]).toMatchObject({ password: "cfg-pw", host: "imap.mail.me.com", port: 993 });
  });

  it("W4c (control): legacy account, provider unknown to the preset table, no bridge → the original guess is unchanged", async () => {
    // Same shape as the pinned G6 case in email-sync-oauth-ipc-smoke: existing accounts that
    // relied on the guess keep working exactly as before.
    const { handlers, calls } = mount({
      connectors: { email: { email: "u@yahoo.com", appPassword: "cfg-pw", imapPort: 995 } },
    });
    const out = await handlers["email-sync-start"]({}, {});
    expect(out.mode).toBe("imap");
    expect(calls.sync[0]).toMatchObject({ host: "imap.mail.yahoo.com", port: 995 });
  });

  it("W5 (control): no loader in ctx + no config password → unchanged legacy error", async () => {
    const { handlers, calls } = mount(AUTO_CFG);
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("W6 (control): OAuth account is untouched by the IMAP loader (loader never consulted)", async () => {
    let consulted = 0;
    const { handlers, calls } = mount(
      { emailMemory: { oauthRefreshToken: "rt", oauthEmail: "boss@gmail.com" } },
      {
        loadImapCredentials: () => {
          consulted++;
          return null;
        },
        gmailOAuth: { loadTokens: () => true, getValidToken: async () => ({ accessToken: "at" }) },
      },
    );
    const out = await handlers["email-sync-start"]({}, {});
    expect(out.mode).toBe("oauth");
    // [email-sync-wiring] OAuth mode is setAccessToken() + syncViaAPI(), not sync(mode:oauth).
    expect(calls.token).toBe("at");
    expect(calls.api).toHaveLength(1);
    expect(consulted).toBe(0);
  });
});

describe("email-sync-start — the connector store is only a source for the SAME account (disconnect safety)", () => {
  it("D1: after a wizard disconnect (config emptied) a stale connector password must NOT revive the account", async () => {
    // The wizard's disconnect empties cfg.connectors.email but never deletes the connector's
    // file. Before this guard the stale password synced a disconnected account.
    const { handlers, calls } = mount(
      { connectors: { email: {} } },
      { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) },
    );
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("D2: a connector store that belongs to ANOTHER address is not this account's password source", async () => {
    const cfg = {
      connectors: {
        email: { provider: "imap", email: "new@corp.example", connected: true, imapHost: "mail.corp.example" },
      },
    };
    const { handlers, calls } = mount(cfg, { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) });
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("D3: no account in config → never synced, even with a leftover config password and a live store", async () => {
    const { handlers, calls } = mount(
      { connectors: { email: { appPassword: "leftover-pw" } } },
      { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) },
    );
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });
});

describe("email-sync-start — IMAP server resolution (one owner: the connector preset)", () => {
  it("H1: wizard account with NO stored host → the connector's preset for that address", async () => {
    const { handlers, calls } = mount(AUTO_CFG, { loadImapCredentials: bridge(ICLOUD_CREDS, ICLOUD_PRESET) });
    await handlers["email-sync-start"]({}, {});
    expect(calls.sync[0]).toMatchObject({ host: "imap.mail.me.com", port: 993 });
  });

  it("H2: a second known provider (Outlook) is routed to ITS server, not to a guess", async () => {
    const cfg = { connectors: { email: { provider: "outlook", email: "boss@outlook.com", connected: true } } };
    const { handlers, calls } = mount(cfg, {
      loadImapCredentials: bridge(
        { email: "boss@outlook.com", password: "app-pw" },
        { host: "outlook.office365.com", port: 993 },
      ),
    });
    await handlers["email-sync-start"]({}, {});
    expect(calls.sync[0]).toMatchObject({ host: "outlook.office365.com", port: 993 });
  });

  it("H3: an explicitly stored host wins over the preset (manual IMAP wizard path)", async () => {
    const cfg = {
      connectors: {
        email: {
          provider: "imap",
          email: "boss@corp.example",
          connected: true,
          imapHost: "mail.corp.example",
          imapPort: 1993,
        },
      },
    };
    const { handlers, calls } = mount(cfg, {
      loadImapCredentials: bridge({ email: "boss@corp.example", password: "app-pw" }, null),
    });
    await handlers["email-sync-start"]({}, {});
    expect(calls.sync[0]).toMatchObject({ host: "mail.corp.example", port: 1993 });
  });

  it("H4: unknown provider with no stored host → explicit error, password is NOT sent to a guessed server", async () => {
    const cfg = { connectors: { email: { provider: "imap", email: "boss@corp.example", connected: true } } };
    const { handlers, calls } = mount(cfg, {
      loadImapCredentials: bridge({ email: "boss@corp.example", password: "app-pw" }, null),
    });
    const out = await handlers["email-sync-start"]({}, {});
    expect(out.error).toMatch(/IMAP server not configured/);
    expect(calls.sync).toHaveLength(0);
  });
});

// ── X: the REAL production chain ─────────────────────────────────────────
// createIpcWiring hands email-handlers.js a bag of deps; email-handlers.js hands the zone a
// hand-listed ctx. This mounts the two REAL modules (electron + every unrelated register
// family stubbed) and proves the bridge survives both hops.
function mountRealChain(managerRef, cfg) {
  const calls = { sync: [], api: [] };
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    on() {},
  };
  // Unrelated register families are no-ops. Two of them (workspace-handlers,
  // personality-handlers) export the register function itself, so the stub must be callable.
  const noop = new Proxy(() => {}, { get: () => () => {} });
  const isStubbed = (request) => /\/ipc\/(?!email-handlers$)/.test(request);
  const realResolve = Module._resolveFilename;
  const realLoad = Module._load;
  Module._resolveFilename = function (request, parent, ...rest) {
    if (request === "electron" || isStubbed(request)) return request;
    return realResolve.call(this, request, parent, ...rest);
  };
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return { shell: {}, app: { getPath: () => "/tmp" } };
    if (isStubbed(request)) return noop;
    return realLoad.call(this, request, parent, isMain);
  };
  try {
    createIpcWiring({
      ipcMain,
      app: {},
      dialog: {},
      fs: { existsSync: () => false, readdirSync: () => [], statSync: () => ({ mtime: new Date() }) },
      loadConfig: () => cfg,
      saveConfig: () => ({ success: true }),
      checkSecurity: () => ({}),
      autoUpdater: {},
      dualUpdater: {},
      getPath: (_k, d) => d || "/fake",
      WORKSPACE_DIR: "/fake",
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => true }] },
      fileAgent: { _ready: false },
      gmailSync: fakeGmailSync(calls),
      gmailOAuth: { loadTokens: () => false, getValidToken: async () => null },
      detectProvider: async () => ({}),
      listProviders: () => [],
      getProviderSettings: () => ({}),
      sessionTrustedTools: new Map(),
      relayState: {},
      HQ_CONFIG: {},
      // Live getter — same contract as main.js: the manager is set AFTER wiring time.
      get integrationManager() {
        return managerRef.current;
      },
    });
  } finally {
    Module._resolveFilename = realResolve;
    Module._load = realLoad;
  }
  return { handlers, calls };
}

// Same contract as IntegrationManager + ImapConnector for this path:
// getConnector(id) → { loadCredentials(), getPreset(email) }.
function fakeManager(credentials, preset) {
  const connector = { loadCredentials: () => credentials, getPreset: () => preset };
  return { getConnector: (id) => (id === "imap" ? connector : null) };
}

describe("email-sync-start — REAL chain: createIpcWiring → email-handlers → zone", () => {
  it("X1: wizard-connected IMAP syncs through the real wiring (bridge survives both hand-listed hops)", async () => {
    const { handlers, calls } = mountRealChain({ current: fakeManager(ICLOUD_CREDS, ICLOUD_PRESET) }, AUTO_CFG);
    const out = await handlers["email-sync-start"]({}, { since: "1m" });
    expect(out).toEqual({ processed: 1, mode: "imap" });
    expect(calls.sync[0]).toMatchObject({
      mode: "imap",
      email: "boss@icloud.com",
      password: "app-pw",
      host: "imap.mail.me.com",
      port: 993,
      since: "1m",
    });
  });

  it("X2: manager set AFTER wiring time is still reached (live getter, not a wiring-time snapshot)", async () => {
    const managerRef = { current: null };
    const { handlers, calls } = mountRealChain(managerRef, AUTO_CFG);
    expect(await handlers["email-sync-start"]({}, {})).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
    managerRef.current = fakeManager(ICLOUD_CREDS, ICLOUD_PRESET);
    expect((await handlers["email-sync-start"]({}, {})).mode).toBe("imap");
    expect(calls.sync[0]).toMatchObject({ password: "app-pw", host: "imap.mail.me.com" });
  });

  it("X3: no imap connector / corrupt store → legacy error through the real chain, never a crash", async () => {
    const noConnector = mountRealChain({ current: { getConnector: () => null } }, AUTO_CFG);
    expect(await noConnector.handlers["email-sync-start"]({}, {})).toEqual(NO_ACCOUNT);
    expect(noConnector.calls.sync).toHaveLength(0);

    const corrupt = {
      getConnector: () => ({
        loadCredentials: () => {
          throw new Error("corrupt payload");
        },
        getPreset: () => null,
      }),
    };
    const corruptChain = mountRealChain({ current: corrupt }, AUTO_CFG);
    expect(await corruptChain.handlers["email-sync-start"]({}, {})).toEqual(NO_ACCOUNT);
    expect(corruptChain.calls.sync).toHaveLength(0);
  });

  it("D4 (real chain): a stale connector password does not sync a disconnected account through the real wiring", async () => {
    const { handlers, calls } = mountRealChain(
      { current: fakeManager(ICLOUD_CREDS, ICLOUD_PRESET) },
      { connectors: { email: {} } },
    );
    expect(await handlers["email-sync-start"]({}, {})).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });

  it("D5 (real chain): a store for another address is ignored through the real wiring", async () => {
    const cfg = {
      connectors: {
        email: { provider: "imap", email: "new@corp.example", connected: true, imapHost: "mail.corp.example" },
      },
    };
    const { handlers, calls } = mountRealChain({ current: fakeManager(ICLOUD_CREDS, ICLOUD_PRESET) }, cfg);
    expect(await handlers["email-sync-start"]({}, {})).toEqual(NO_ACCOUNT);
    expect(calls.sync).toHaveLength(0);
  });
});
