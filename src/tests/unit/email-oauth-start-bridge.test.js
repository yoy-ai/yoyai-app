/**
 * email-oauth-start — the Google Sign-in bridge (wizard path), REAL GmailOAuth.
 *
 * Product facts pinned here (origin/main cfe200df1, measured):
 *   - The wizard's Google Sign-in calls email-oauth-start, which called
 *     gmailOAuth.startAuth(...) — a method that does not exist on the real class
 *     (TypeError: startAuth is not a function). The real method is authorize().
 *   - The handler returned authorize()'s raw result and never persisted the tokens,
 *     while the sync branch reads cfg.emailMemory.oauthRefreshToken / oauthAccessToken /
 *     oauthExpiry / oauthEmail. So nothing on the user's path ever wrote those keys.
 *   - email-oauth-save-creds stores oauthClientId / oauthClientSecret, but the boot loader
 *     (whenready-gmail-oauth.js) reads googleClientId / googleClientSecret — different keys.
 *
 * This suite mounts the REAL zone + the REAL GmailOAuth class. authorize() is stubbed on the
 * instance only (it opens a browser); everything else is the shipped code.
 */
const { applyEmailSyncOAuthZone } = require("../../ipc/email-handlers-sync-oauth.js");
const { GmailOAuth } = require("../../email/gmail-oauth.js");
const whenReadyGmailOauth = require("../../main/whenready-gmail-oauth.js");

function mount(cfg) {
  const syncCalls = [];
  const apiCalls = [];
  const authorizeArgs = [];
  const real = new GmailOAuth();
  // Browser-opening consent flow: stubbed. Return shape = what the real authorize() documents.
  real.authorize = async (...args) => {
    authorizeArgs.push(args);
    return {
      success: true,
      email: "boss@gmail.com",
      accessToken: "AT-1",
      refreshToken: "RT-1",
      expiryDate: Date.now() + 3600_000,
      scope: "https://mail.google.com/",
    };
  };
  const handlers = {};
  const ctx = {
    loadConfig: () => cfg,
    saveConfig: () => ({ success: true }),
    DATA_DIR: "/x",
    getDATA_DIR: () => "/x",
    getPath: (_k, d) => d || "/x",
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => true }] },
    path: require("path"),
    fs: { existsSync: () => false, readdirSync: () => [], statSync: () => ({ mtime: new Date() }) },
    fileAgent: { _ready: false },
    accountManager: {
      init() {},
      listAccounts: () => [],
      addAccount: () => ({ success: false }),
      removeAccount: () => ({}),
      setEnabled: () => ({}),
    },
    gmailSync: {
      sync: async (o) => {
        syncCalls.push(o);
        return { processed: 1, mode: o.mode };
      },
      // [email-sync-wiring] OAuth mode now goes through setAccessToken + syncViaAPI —
      // sync() is IMAP-only and answers "No credentials configured" without configure().
      setAccessToken(t) {
        this._token = t;
      },
      syncViaAPI: async (o) => {
        apiCalls.push(o);
        return { processed: 1, mode: "oauth" };
      },
      cancel() {},
      getStatus: () => ({}),
      listFolders: async () => [],
      estimateSync: async () => ({}),
    },
    gmailOAuth: real,
    sessionTrustedTools: new Map(),
  };
  applyEmailSyncOAuthZone(
    {
      handle: (c, fn) => {
        handlers[c] = fn;
      },
      on() {},
    },
    ctx,
  );
  return { handlers, syncCalls, apiCalls, authorizeArgs, real };
}

const SAVED_CREDS = {
  oauthClientId: "cid.apps.googleusercontent.com",
  oauthClientSecret: "sec",
};

describe("email-oauth-start — Google Sign-in bridge (wizard path, real GmailOAuth)", () => {
  test("O1: with saved client credentials the consent flow is started through the REAL method (authorize), no TypeError", async () => {
    const { handlers, authorizeArgs } = mount({ emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } });
    const out = await handlers["email-oauth-start"]({}, {});
    // The handler now also exposes the granted scope (the wizard needs it to
    // tell a mailbox grant from an identity-only sign-in).
    expect(out).toEqual({
      success: true,
      email: "boss@gmail.com",
      scope: "https://mail.google.com/",
    });
    expect(authorizeArgs.length).toBe(1);
  });

  test("O2: a successful sign-in persists the tokens where the sync branch reads them", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers } = mount(cfg);
    await handlers["email-oauth-start"]({}, {});
    expect(cfg.emailMemory.oauthRefreshToken).toBe("RT-1");
    expect(cfg.emailMemory.oauthAccessToken).toBe("AT-1");
    expect(typeof cfg.emailMemory.oauthExpiry).toBe("number");
    expect(cfg.emailMemory.oauthEmail).toBe("boss@gmail.com");
  });

  test("O3: after sign-in the sync branch reaches gmailSync.syncViaAPI (token on the sync owner)", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers, apiCalls, syncCalls } = mount(cfg);
    await handlers["email-oauth-start"]({}, {});
    syncCalls.length = 0; // ignore anything the start handler itself triggered
    apiCalls.length = 0;
    const out = await handlers["email-sync-start"]({}, {});
    // [email-sync-wiring] sync() is IMAP-only (it answers "No credentials configured"
    // without configure()); the Gmail API path is syncViaAPI() with setAccessToken().
    expect(apiCalls.length).toBeGreaterThan(0);
    expect(syncCalls.length).toBe(0);
    expect(out.error).toBeUndefined();
  });

  test("O4: a denied consent returns the failure and writes NO token", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers, real } = mount(cfg);
    real.authorize = async () => ({ success: false, error: "OAuth denied: access_denied" });
    const out = await handlers["email-oauth-start"]({}, {});
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/access_denied/);
    expect(cfg.emailMemory.oauthRefreshToken).toBeUndefined();
    expect(cfg.emailMemory.oauthAccessToken).toBeUndefined();
  });

  test("O5: no custom client saved -> the app's built-in client is used (consent still starts, nothing thrown)", async () => {
    const { handlers, authorizeArgs, real } = mount({ emailMemory: {}, connectors: { email: {} } });
    const out = await handlers["email-oauth-start"]({}, {});
    expect(authorizeArgs.length).toBe(1);
    expect(out).toEqual({
      success: true,
      email: "boss@gmail.com",
      scope: "https://mail.google.com/",
    });
    // no custom credentials were pushed onto the OAuth client
    expect(real._customClientId).toBeUndefined();
  });

  test("O6: saved custom client credentials reach the OAuth client (setCredentials) before consent starts", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers, real } = mount(cfg);
    const seen = [];
    const orig = real.setCredentials.bind(real);
    real.setCredentials = (id, secret) => {
      seen.push([id, secret]);
      return orig(id, secret);
    };
    await handlers["email-oauth-start"]({}, {});
    expect(seen).toEqual([["cid.apps.googleusercontent.com", "sec"]]);
  });

  test("O7: boot loader reads the keys email-oauth-save-creds writes (same key names)", () => {
    const cfg = { emailMemory: { ...SAVED_CREDS } };
    const real = new GmailOAuth();
    whenReadyGmailOauth({ loadConfig: () => cfg, gmailOAuth: real });
    expect(real._getClientId()).toBe("cid.apps.googleusercontent.com");
    expect(real._getClientSecret()).toBe("sec");
  });

  test("O8: boot loader keeps supporting the old googleClientId / googleClientSecret keys", () => {
    const cfg = { emailMemory: { googleClientId: "old-id", googleClientSecret: "old-sec" } };
    const real = new GmailOAuth();
    whenReadyGmailOauth({ loadConfig: () => cfg, gmailOAuth: real });
    expect(real._getClientId()).toBe("old-id");
    expect(real._getClientSecret()).toBe("old-sec");
  });

  test("O9: after a restart the saved refresh token is handed back to the OAuth client at boot", () => {
    const cfg = {
      emailMemory: {
        ...SAVED_CREDS,
        oauthRefreshToken: "RT-1",
        oauthAccessToken: "AT-1",
        oauthExpiry: 1893456000000,
        oauthEmail: "boss@gmail.com",
      },
    };
    const real = new GmailOAuth();
    // spy is installed BEFORE the loader runs, so the assertion can actually fail
    const seen = [];
    real.loadTokens = (t) => {
      seen.push(t);
      return true;
    };
    whenReadyGmailOauth({ loadConfig: () => cfg, gmailOAuth: real });
    expect(seen).toEqual([{ refreshToken: "RT-1", accessToken: "AT-1", expiryDate: 1893456000000 }]);
  });

  test("O10: boot loader with no saved token never calls loadTokens", () => {
    const real = new GmailOAuth();
    const seen = [];
    real.loadTokens = (t) => {
      seen.push(t);
      return true;
    };
    whenReadyGmailOauth({ loadConfig: () => ({ emailMemory: {} }), gmailOAuth: real });
    expect(seen).toEqual([]);
  });

  test("O11: consent that returns no refresh token -> explicit failure, nothing persisted", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers, real } = mount(cfg);
    real.authorize = async () => ({ success: true, email: "boss@gmail.com", accessToken: "AT-only" });
    const out = await handlers["email-oauth-start"]({}, {});
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/refresh token/i);
    expect(cfg.emailMemory.oauthRefreshToken).toBeUndefined();
    expect(cfg.emailMemory.oauthAccessToken).toBeUndefined();
  });

  test("O12: a throwing consent flow -> failure envelope, no crash, nothing persisted", async () => {
    const cfg = { emailMemory: { ...SAVED_CREDS }, connectors: { email: {} } };
    const { handlers, real } = mount(cfg);
    real.authorize = async () => {
      throw new Error("redirect server exploded");
    };
    const out = await handlers["email-oauth-start"]({}, {});
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/redirect server exploded/);
    expect(cfg.emailMemory.oauthRefreshToken).toBeUndefined();
  });
});
