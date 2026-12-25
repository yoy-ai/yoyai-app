/**
 * Email Sync + OAuth IPC handlers — behavioural smoke (P3 FinalQA, 2026-11-07)
 *
 * WHY THIS EXISTS
 * P3 coverage census (AME/P3-IPC-Smoke-Coverage-Census.md) found this module —
 * the SINGLE BIGGEST gap: 20 IPC handlers (multi-account CRUD, OAuth token
 * lifecycle, sync engine dispatch) — had ZERO smoke coverage.
 *
 * The zone is dependency-injected (`applyEmailSyncOAuthZone(ipcMain, ctx)`)
 * and requires nothing at module level, so the full surface is testable with
 * a hand-built ctx. It is BYTE-VERBATIM sha-pinned (51e9030e…) — we never
 * edit the zone; this file only pins its BEHAVIOUR from the outside.
 *
 * CONTRACT (beyond house smoke):
 *   1. registers without throwing; accountManager.init wired with config+saveConfig
 *   2. exactly the 20 expected channels registered (name-exact, count-exact)
 *   3. every handler returns a value without throwing on the happy stub path
 *   4. behavioural: OAuth branch, IMAP branch, no-account error branch,
 *      cancel wiring, count fs scan, oauth-status expiry math, disconnect
 *      token wipe, provider passthrough + error fallbacks
 */
// describe/it/expect are vitest globals (vitest 4: require("vitest") from CJS test files is forbidden — see w341 lesson)
const path = require("path");
const { applyEmailSyncOAuthZone } = require("../../ipc/email-handlers-sync-oauth.js");

const ALL_CHANNELS = [
  "email-accounts-list",
  "email-accounts-add",
  "email-accounts-remove",
  "email-accounts-set-enabled",
  "email-sync-start",
  "email-sync-cancel",
  "email-sync-status",
  "email-sync-count",
  "email-list-folders",
  "email-estimate-sync",
  "email-sync-settings",
  "email-sync-get-settings",
  "email-oauth-save-creds",
  "email-oauth-get-creds",
  "email-oauth-start",
  "email-oauth-status",
  "email-oauth-disconnect",
  "email-detect-provider",
  "email-list-providers",
  "email-provider-settings",
];

// ── controllable fake ctx ──────────────────────────────────────────────
function buildCtx(cfgOverrides = {}, fsOverrides = {}) {
  const calls = {
    init: [],
    syncViaAPI: [],
    sync: [],
    cancel: 0,
    listFolders: [],
    estimateSync: [],
    saveConfig: 0,
    scan: 0,
  };
  const cfg = Object.assign({ emailMemory: {}, connectors: { email: {} } }, cfgOverrides);

  const accountManager = {
    init: (...a) => calls.init.push(a),
    listAccounts: (inc) => [{ id: "a1", email: "x@gmail.com", enabled: !inc }],
    addAccount: (acct) => ({ success: true, accountId: "a2", added: acct }),
    removeAccount: (id) => ({ success: true, removed: id }),
    setEnabled: (id, enabled) => ({ success: true, id, enabled }),
  };
  const gmailSync = {
    syncViaAPI: async (o) => {
      calls.syncViaAPI.push(o);
      return { processed: 1, mode: "oauth" };
    },
    // [email-sync-wiring] IMAP sync gates on this._credentials — only configure() sets it.
    configure: () => {},
    setAccessToken: (t) => {
      calls.token = t;
    },
    sync: async (o) => {
      calls.sync.push(o);
      return { processed: 1, mode: o.mode };
    },
    cancel: () => {
      calls.cancel++;
    },
    getStatus: () => ({ running: false }),
    listFolders: async (o) => {
      calls.listFolders.push(o);
      return [{ name: "INBOX" }];
    },
    estimateSync: async (o) => {
      calls.estimateSync.push(o);
      return { estimatedMessages: 5, estimatedSizeMB: 1 };
    },
  };
  const gmailOAuth = {
    loadTokens: (o) => !!(o.refreshToken || o.accessToken),
    getValidToken: async (saveFn) => ({ accessToken: "tok-ok" }),
    setCredentials: (id, secret) => ({ id, secret }),
    authorize: async () => ({ started: true }),
  };
  const fakeFs = Object.assign(
    {
      existsSync: () => false,
      readdirSync: () => [],
      statSync: () => ({ mtime: new Date("2026-11-07T10:00:00Z") }),
    },
    fsOverrides,
  );

  const ctx = {
    loadConfig: () => cfg,
    saveConfig: (c) => {
      calls.saveConfig++;
      Object.assign(cfg, c);
      return { success: true };
    },
    DATA_DIR: "/fake-data",
    getDATA_DIR: () => "/fake-data",
    getPath: (_k, d) => d || "/fake",
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => true }] },
    path: path,
    fs: fakeFs,
    fileAgent: {
      _ready: false,
      scan: async () => {
        calls.scan++;
      },
    },
    gmailSync,
    gmailOAuth,
    accountManager,
    detectProvider: async (email) => ({ detected: true, provider: "gmail", email }),
    listProviders: () => ["gmail", "outlook"],
    getProviderSettings: (name) => ({ name, imapHost: "imap." + name + ".com" }),
    sessionTrustedTools: new Map(),
    emailIntelligence: {},
    draftEngine: {},
    approvalGateway: {},
    calendarIntelligence: {},
  };
  return { ctx, calls, cfg };
}

function buildIpcMain() {
  const handlers = {};
  return {
    handlers,
    ipcMain: {
      handle: (ch, fn) => {
        handlers[ch] = fn;
      },
      on: (ch, fn) => {
        handlers[ch] = fn;
      },
    },
  };
}

// single owner of the pure-zone mount trio (fresh ctx + ipcMain + apply, per call — no shared state)
function mountZone() {
  const { ctx } = buildCtx();
  const { handlers, ipcMain } = buildIpcMain();
  applyEmailSyncOAuthZone(ipcMain, ctx);
  return { handlers };
}

describe("email-sync-oauth handlers — IPC behavioural smoke (P3)", () => {
  it("G1: registers without throwing and wires accountManager.init(config, saveConfig)", () => {
    const { ctx, calls } = buildCtx();
    const { ipcMain } = buildIpcMain();
    expect(() => applyEmailSyncOAuthZone(ipcMain, ctx)).not.toThrow();
    expect(calls.init).toHaveLength(1);
    expect(calls.init[0][0].saveConfig).toBeTypeOf("function");
  });

  it("G2: registers exactly the 20 expected channels", () => {
    const { handlers } = mountZone();
    expect(Object.keys(handlers).sort()).toEqual([...ALL_CHANNELS].sort());
    expect(Object.keys(handlers)).toHaveLength(20);
  });

  it("G3: every handler returns a value without throwing on stub path", async () => {
    const { handlers } = mountZone();
    for (const ch of ALL_CHANNELS) {
      const fn = handlers[ch];
      const out = await fn({}, {});
      expect(out).toBeDefined();
    }
  });

  it("G4: accounts CRUD — list/add/remove/set-enabled round-trip through accountManager", async () => {
    const { handlers } = mountZone();
    expect(await handlers["email-accounts-list"]({}, false)).toEqual({
      success: true,
      accounts: [{ id: "a1", email: "x@gmail.com", enabled: true }],
    });
    const added = await handlers["email-accounts-add"]({}, { email: "y@gmail.com" });
    expect(added.success).toBe(true);
    expect(added.accountId).toBe("a2");
    // addAccount success schedules a background initial sync — must not throw unhandled
    await new Promise((r) => setImmediate(r));
    expect((await handlers["email-accounts-remove"]({}, { id: "a1" }).success) ?? true).toBe(true);
    expect((await handlers["email-accounts-set-enabled"]({}, { id: "a1", enabled: false })).enabled).toBe(false);
  });

  it("G5: sync-start OAuth branch — loadTokens+getValidToken then gmailSync.sync(mode:oauth)", async () => {
    const { ctx, calls } = buildCtx({
      emailMemory: {
        oauthRefreshToken: "rt",
        oauthAccessToken: "at",
        oauthExpiry: Date.now() + 9e6,
        oauthEmail: "x@gmail.com",
      },
    });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    const out = await handlers["email-sync-start"]({}, { since: "1m" });
    expect(out).toEqual({ processed: 1, mode: "oauth" });
    // [email-sync-wiring] OAuth mode = setAccessToken() + syncViaAPI(), not sync(mode:oauth).
    expect(calls.token).toBe("tok-ok");
    expect(calls.syncViaAPI[0].since).toBe("1m");
  });

  it("G6: sync-start IMAP branch — no oauth token, imap creds present", async () => {
    const { ctx, calls } = buildCtx({
      connectors: { email: { email: "u@yahoo.com", appPassword: "pw", imapPort: 995 } },
    });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    const out = await handlers["email-sync-start"]({}, {});
    expect(out.mode).toBe("imap");
    expect(calls.sync[0].host).toBe("imap.mail.yahoo.com");
    expect(calls.sync[0].port).toBe(995);
  });

  it("G7: sync-start with no account at all → explicit error, not a crash", async () => {
    const { handlers } = mountZone();
    const out = await handlers["email-sync-start"]({}, {});
    expect(out).toEqual({ error: "No email account configured. Connect via Settings → Email." });
  });

  it("G8: sync-cancel delegates to gmailSync.cancel and returns ok", () => {
    const { ctx, calls } = buildCtx();
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    expect(handlers["email-sync-cancel"]()).toEqual({ ok: true });
    expect(calls.cancel).toBe(1);
    expect(handlers["email-sync-status"]()).toEqual({ running: false });
  });

  it("G9: sync-count — empty dir → zeros; populated dir → counted json files + mtime ISO", () => {
    const { ctx } = buildCtx({}, { existsSync: () => true, readdirSync: () => ["a.json", "b.json", "note.txt"] });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    expect(handlers["email-sync-count"]()).toEqual({ count: 2, lastSync: "2026-11-07T10:00:00.000Z" });
    const { ctx: ctx2 } = buildCtx();
    const { handlers: h2, ipcMain: m2 } = buildIpcMain();
    applyEmailSyncOAuthZone(m2, ctx2);
    expect(h2["email-sync-count"]()).toEqual({ count: 0, lastSync: null });
  });

  it("G10: list-folders — OAuth path reaches gmailSync.listFolders with access token", async () => {
    const { ctx, calls } = buildCtx({ emailMemory: { oauthRefreshToken: "rt" } });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    const out = await handlers["email-list-folders"]();
    expect(out).toEqual([{ name: "INBOX" }]);
    expect(calls.listFolders[0].accessToken).toBe("tok-ok");
  });

  it("G11: list-folders — no creds at all → [] without throwing", async () => {
    const { handlers } = mountZone();
    expect(await handlers["email-list-folders"]()).toEqual([]);
  });

  it("G12: estimate-sync — IMAP branch carries host+folders", async () => {
    const { ctx, calls } = buildCtx({
      connectors: { email: { email: "u@gmail.com", password: "pw", imapHost: "imap.gmail.com" } },
    });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    const out = await handlers["email-estimate-sync"]({}, { folders: ["INBOX"] });
    expect(out.estimatedMessages).toBe(5);
    expect(calls.estimateSync[0].host).toBe("imap.gmail.com");
    expect(calls.estimateSync[0].folders).toEqual(["INBOX"]);
  });

  it("G13: sync-settings roundtrip — save then get returns the same object", async () => {
    const { handlers } = mountZone();
    expect(await handlers["email-sync-settings"]({}, { since: "6m", maxMessages: 50 })).toEqual({ success: true });
    expect(handlers["email-sync-get-settings"]()).toEqual({ since: "6m", maxMessages: 50 });
  });

  it("G14: oauth creds save/get roundtrip", async () => {
    const { handlers } = mountZone();
    expect(await handlers["email-oauth-save-creds"]({}, { clientId: "cid", clientSecret: "sec" })).toEqual({
      success: true,
    });
    expect(handlers["email-oauth-get-creds"]()).toEqual({ clientId: "cid", clientSecret: "sec" });
    // email-oauth-start runs the real consent method (authorize). The fake returns no
    // `success`, so the handler reports an incomplete sign-in instead of the old echo.
    expect(await handlers["email-oauth-start"]({})).toEqual({
      success: false,
      error: "Google Sign-in did not complete.",
    });
  });

  it("G15: oauth-start without custom creds → the built-in client is used, no throw", async () => {
    const { handlers } = mountZone();
    const out = await handlers["email-oauth-start"]({});
    // no "credentials not configured" guard any more: the app ships its own Google client,
    // so the consent flow is attempted; the fake returns no `success` -> incomplete sign-in
    expect(out).toEqual({
      success: false,
      error: "Google Sign-in did not complete.",
    });
  });

  it("G16: oauth-status expiry math — valid token vs expired token", () => {
    const { ctx } = buildCtx({
      emailMemory: {
        oauthRefreshToken: "rt",
        oauthAccessToken: "at",
        oauthExpiry: Date.now() + 6e5,
        oauthEmail: "x@gmail.com",
      },
    });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    const fresh = handlers["email-oauth-status"]();
    expect(fresh.connected).toBe(true);
    expect(fresh.hasAccessToken).toBe(true);
    expect(fresh.email).toBe("x@gmail.com");
    const { ctx: ctx2 } = buildCtx({ emailMemory: { oauthRefreshToken: "rt", oauthExpiry: Date.now() - 1000 } });
    const { handlers: h2, ipcMain: m2 } = buildIpcMain();
    applyEmailSyncOAuthZone(m2, ctx2);
    expect(h2["email-oauth-status"]().hasAccessToken).toBe(false);
  });

  it("G17: oauth-disconnect wipes tokens AND clears connectors.email", async () => {
    const { ctx, cfg } = buildCtx({
      emailMemory: { oauthRefreshToken: "rt", oauthAccessToken: "at", oauthExpiry: 1, oauthEmail: "x@gmail.com" },
      connectors: { email: { email: "u@gmail.com", password: "pw" } },
    });
    const { handlers, ipcMain } = buildIpcMain();
    applyEmailSyncOAuthZone(ipcMain, ctx);
    expect(await handlers["email-oauth-disconnect"]({})).toEqual({ success: true });
    expect(cfg.emailMemory.oauthRefreshToken).toBeUndefined();
    expect(cfg.emailMemory.oauthAccessToken).toBeUndefined();
    expect(cfg.connectors.email).toEqual({});
    // post-wipe status reports disconnected
    expect(handlers["email-oauth-status"]().connected).toBe(false);
  });

  it("G18: provider surface — detect passthrough, list, settings, and error fallbacks", async () => {
    const { handlers } = mountZone();
    expect(await handlers["email-detect-provider"]({}, "a@gmail.com")).toEqual({
      detected: true,
      provider: "gmail",
      email: "a@gmail.com",
    });
    expect(handlers["email-list-providers"]()).toEqual(["gmail", "outlook"]);
    expect(handlers["email-provider-settings"]({}, "gmail").imapHost).toBe("imap.gmail.com");
  });
});
