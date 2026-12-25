// Auto-carved from src/ipc/email-handlers.js L97-L465 [AME u309]
// Email Sync + OAuth IPC handler family. NOT byte-verbatim — see the note below.
// closure locals arrive via ctx (single context object); carve sha256 (provenance only):
// 51e9030e0c0636f8f21fbb8cb56df09af30ab1f3d327ddf24031e8f4e5d0a986
// W1110 2026-11-10 added the catch markers; 2026-11-13 debt beat collapsed the duplicated
// progress/re-index degrades into single owners (progressPing/reindexAfterSync).
// 2026-11-20 debt beat (row 231): the 363-line registration body is now 8 single-owner
// registrars + shared token owners — _loadStoredTokens collapsed the 3 hand-copied
// loadTokens shapes and _persistTokens the 2 byte-identical token-saveFn closures.
// Behaviour unchanged: w1110/w1116 pins and the 20-channel smoke contract still hold.
"use strict";

// Single owner for the handler fail-envelope. Was hand-copied 7 times
// (email-accounts-list/add/remove/set-enabled, sync-settings, oauth-client, connectors-save).
// Shape is unchanged: a new object per call, error text still e.message.
function _fail(e) {
  return { success: false, error: e.message };
}

// Single owner for the stored-token load shape (was hand-copied 3x: sync-start,
// list-folders, estimate-sync). Non-optional member access exactly as every original
// call site wrote it — all three were gated on the token existing beforehand.
function _loadStoredTokens(gmailOAuth, cfg) {
  return gmailOAuth.loadTokens({
    refreshToken: cfg.emailMemory.oauthRefreshToken,
    accessToken: cfg.emailMemory.oauthAccessToken,
    expiryDate: cfg.emailMemory.oauthExpiry,
  });
}

// Single owner for the token persist callback (was hand-copied 2x, byte-identical).
function _persistTokens(loadConfig, saveConfig) {
  return async (newTokens) => {
    const c = loadConfig();
    if (!c.emailMemory) c.emailMemory = {};
    c.emailMemory.oauthAccessToken = newTokens.accessToken;
    c.emailMemory.oauthRefreshToken = newTokens.refreshToken;
    c.emailMemory.oauthExpiry = newTokens.expiryDate;
    saveConfig(c);
  };
}

// loadTokens → getValidToken(persist) chain (was duplicated in sync-start and
// list-folders; estimate-sync keeps its own argument-less getValidToken call, as before).
async function _validTokenWithPersist(gmailOAuth, loadConfig, saveConfig, cfg) {
  if (!_loadStoredTokens(gmailOAuth, cfg)) return null;
  return gmailOAuth.getValidToken(_persistTokens(loadConfig, saveConfig));
}

// Single owner for the two degrades both sync modes need (was re-typed per mode).
function _progressPing(BrowserWindow) {
  return (p) => {
    try {
      const win = BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) win.webContents.send("email-sync-progress", p);
    } catch (_) {
      /* best-effort — progress ping to renderer; window may be gone; non-fatal; safe to ignore */
    }
  };
}

function _reindexAfterSync(fileAgent) {
  return async (result) => {
    if (result.processed > 0 && fileAgent?._ready) {
      try {
        await fileAgent.scan();
      } catch (_) {
        /* best-effort — post-sync fileAgent re-index; sync result unaffected; non-fatal; safe to ignore */
      }
    }
    // [HUGO 2026-12-21] EmailMemory (per-contact/per-thread long-term memory) was
    // instantiated and its 4 IPC handlers were registered, but NOTHING ever called
    // buildIndex() — email-memory-state.json was never written (verified absent on
    // disk), so the whole memory layer was dead wiring. Build it after every sync
    // that actually landed mail; best-effort so a memory failure never fails sync.
    // [2026-12-22] SELF-HEAL: buildIndex() ran ONLY when a sync landed new mail
    // (result.processed > 0). An already-archived mailbox syncs with processed = 0 on
    // every tick, so an index that was never built (or whose state file was lost)
    // stayed empty forever — every email_memory call answered "Email memory is empty".
    // Build when mail landed OR when the index is still empty. Best-effort, exactly
    // as before: a memory failure never fails the sync.
    const mem = global.__emailMemory;
    if (typeof mem?.buildIndex === "function") {
      let indexEmpty = false;
      try {
        const st = typeof mem.stats === "function" ? mem.stats() : null;
        indexEmpty = !st || !(st.processed > 0);
      } catch (_) {
        /* best-effort — unreadable stats() leaves the processed>0 rule below unchanged; safe to ignore */
      }
      if (result.processed > 0 || indexEmpty) {
        try {
          const r = await mem.buildIndex({});
          if (r && r.error) console.warn("[EmailMemory] post-sync buildIndex: " + r.error);
        } catch (e) {
          console.warn("[EmailMemory] post-sync buildIndex failed (non-fatal): " + e.message);
        }
      }
    }
  };
}

// ── [WAVE 2] Multi-account management ─────────────────────────────────
function registerAccountHandlers(ipcMain, ctx) {
  const { accountManager, gmailSync } = ctx;

  ipcMain.handle("email-accounts-list", (_, includeDisabled = false) => {
    try {
      return { success: true, accounts: accountManager.listAccounts(includeDisabled) };
    } catch (e) {
      return _fail(e);
    }
  });

  // [usr 2026-12-22] Any account mutation must drop the user-situation cache so
  // the next prompt turn sees the new state (connect Gmail → not stale for 60s).
  const _usrInvalidate = () => {
    try {
      require("../runtime/sdk/user-situation-registry").invalidate();
    } catch (e) {
      console.debug("[usr] invalidate skipped:", (e && e.message) || e);
    }
  };

  ipcMain.handle("email-accounts-add", async (_, acct) => {
    try {
      const res = accountManager.addAccount(acct || {});
      if (res.success) {
        _usrInvalidate();
        // trigger initial sync for the new account in background (non-blocking)
        setImmediate(() => {
          try {
            gmailSync.syncViaAPI({ accountId: res.accountId });
          } catch (_) {
            /* best-effort — background initial sync kick-off; account add already succeeded; sync failure non-fatal; safe to ignore */
          }
        });
      }
      return res;
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("email-accounts-remove", (_, { id }) => {
    try {
      const res = accountManager.removeAccount(id);
      if (!res || res.success !== false) _usrInvalidate();
      return res;
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("email-accounts-set-enabled", (_, { id, enabled }) => {
    try {
      const res = accountManager.setEnabled(id, enabled);
      if (!res || res.success !== false) _usrInvalidate();
      return res;
    } catch (e) {
      return _fail(e);
    }
  });
}

// ── Sync engine dispatch (OAuth + IMAP) ───────────────────────────────
function registerSyncStartHandler(ipcMain, ctx) {
  const {
    loadConfig,
    saveConfig,
    DATA_DIR,
    getPath,
    BrowserWindow,
    path,
    fileAgent,
    gmailSync,
    gmailOAuth,
    loadImapCredentials,
  } = ctx;
  const progressPing = _progressPing(BrowserWindow);
  const reindexAfterSync = _reindexAfterSync(fileAgent);

  // [AUTOSYNC 2026-12-21 Hugo] The sync body became a named function so the
  // auto-sync scheduler can run the SAME code path without going through IPC.
  async function runEmailSync(opts = {}) {
    try {
      const cfg = loadConfig();
      const emailCfg = cfg.integrations?.email || cfg.connectors?.email;
      const hasRefreshToken = cfg.emailMemory?.oauthRefreshToken || cfg.connectors?.email?.oauthRefreshToken;
      // [email-sync-wiring] Orphaned OAuth tokens must not hijack an IMAP account.
      // A disconnect deletes emailMemory.oauthEmail but leaves the refresh token behind, so
      // keying on the token alone sent an app-password mailbox down the OAuth branch and its
      // IMAP sync never ran. OAuth is the path only when the token set still names its mailbox.
      const oauthOwner = cfg.emailMemory?.oauthEmail || null;
      const oauthUsable = !!(hasRefreshToken && oauthOwner && (!emailCfg?.email || oauthOwner === emailCfg.email));
      const archiveDir = path.join(getPath("knowledgeSource", DATA_DIR), "email-archive");

      if (oauthUsable) {
        const emailAddr = oauthOwner;
        if (!emailAddr) return { error: "Email address not found. Re-connect via Google Sign-in." };

        const oauthToken = await _validTokenWithPersist(gmailOAuth, loadConfig, saveConfig, cfg);
        if (!oauthToken) {
          return { error: "OAuth token expired or invalid. Please reconnect via Google Sign-in." };
        }

        // Gmail API mode: the token lives on the sync owner and the API entry point is
        // syncViaAPI(). sync() is IMAP-only and answers "No credentials configured".
        gmailSync.setAccessToken(oauthToken.accessToken);
        const result = await gmailSync.syncViaAPI({
          since: opts.since || "3m",
          maxMessages: opts.maxMessages || 10000,
          outputDir: archiveDir,
          onProgress: progressPing,
        });

        await reindexAfterSync(result);
        try {
          // [usap-writeside] the sync that just brought mail in is work we DID —
          // it must reach the user-situation ledger or the next session starts blind.
          require("../email/sync-usap-recorder").recordSyncToUsap(result, {
            account: emailAddr || "",
          });
        } catch (e) {
          console.debug("[email-sync] usap record skipped:", (e && e.message) || e); // fail-open
        }
        return result;
      }

      // IMAP mode. The Connect wizard keeps the app password ONLY in the connector's
      // encrypted store (integration-connect "imap" → BaseConnector.saveCredentials) and
      // writes { provider, email, connected, imapHost?, imapPort? } to cfg.connectors.email.
      // The account is ALWAYS the one cfg.connectors.email names. The connector store is only
      // a PASSWORD / SERVER source for that same address, and a password in config still wins.
      // loadImapCredentials(email) → { credentials, preset } | null — `preset` is the connector's
      // own server preset for that address (one owner), so an account that never stored an
      // imapHost (provider auto-detect) is not routed to a guessed server.
      const cfgPassword = emailCfg?.password || emailCfg?.appPassword;
      let store = null;
      let preset = null;
      if (emailCfg?.email && typeof loadImapCredentials === "function") {
        try {
          const loaded = loadImapCredentials(emailCfg.email);
          preset = loaded?.preset || null;
          // A store that belongs to ANOTHER address is not this account's password source.
          store = loaded?.credentials?.email === emailCfg.email ? loaded.credentials : null;
        } catch (e) {
          // best-effort — an unreadable/corrupt connector store falls through to the explicit
          // "No email account configured" answer below; non-fatal; safe to ignore
          store = null;
        }
      }
      // After a disconnect the wizard empties cfg.connectors.email but nothing deletes the
      // connector's file — a stale store must never revive a disconnected account.
      const imapEmail = emailCfg?.email;
      const imapPassword = cfgPassword || store?.password;
      if (imapEmail && imapPassword) {
        // Last resort — LEGACY accounts only (password kept in config): the original inline
        // guess, unchanged. A wizard-connected account with no resolvable server is refused
        // below instead: its password must never be sent to a guessed server.
        const legacyHostGuess = imapEmail.includes("@gmail") ? "imap.gmail.com" : "imap.mail.yahoo.com";
        const imapHost =
          emailCfg?.imapHost || store?.imapHost || preset?.host || (cfgPassword ? legacyHostGuess : undefined);
        if (!imapHost) {
          // No stored host and no preset for this address: refuse rather than send the
          // password to a guessed server.
          return { error: "IMAP server not configured. Set the IMAP server for this address in Settings → Email." };
        }
        // [email-sync-wiring] sync() reads this._credentials, which only configure() sets —
        // and nothing in the app ever called it, so every IMAP sync answered
        // "No credentials configured" in 0 ms and no email ever reached the archive.
        gmailSync.configure({
          email: imapEmail,
          password: imapPassword,
          imapServer: imapHost,
        });
        const result = await gmailSync.sync({
          mode: "imap",
          email: imapEmail,
          password: imapPassword,
          host: imapHost,
          port: emailCfg?.imapPort || store?.imapPort || preset?.port || 993,
          since: opts.since || "3m",
          folders: opts.folders,
          maxMessages: opts.maxMessages || 10000,
          outputDir: archiveDir,
          onProgress: progressPing,
        });

        await reindexAfterSync(result);
        try {
          // [usap-writeside] the sync that just brought mail in is work we DID —
          // it must reach the user-situation ledger or the next session starts blind.
          require("../email/sync-usap-recorder").recordSyncToUsap(result, {
            account: imapEmail || "",
          });
        } catch (e) {
          console.debug("[email-sync] usap record skipped:", (e && e.message) || e); // fail-open
        }
        return result;
      }

      return { error: "No email account configured. Connect via Settings → Email." };
    } catch (e) {
      return { error: e.message || "Email sync failed" };
    }
  }

  ipcMain.handle("email-sync-start", (_, opts = {}) => runEmailSync(opts));

  // [AUTOSYNC 2026-12-21 Hugo] Nothing ever fetched new mail on its own: the only
  // caller of this sync body was the renderer button. Arm the scheduler so the
  // proactive layer has fresh mail to talk about. Non-fatal — a scheduler that
  // cannot start must never stop the IPC handlers above from being registered.
  try {
    const { startEmailAutoSync } = require("../email/auto-sync-scheduler");
    startEmailAutoSync({ runSync: runEmailSync, gmailSync, logger: console });
  } catch (e) {
    console.warn("[EmailAutoSync] scheduler not started: " + e.message);
  }
}

// ── Sync lifecycle + local archive stats ──────────────────────────────
function registerSyncLifecycleHandlers(ipcMain, ctx) {
  const { DATA_DIR, getPath, path, fs, gmailSync } = ctx;

  ipcMain.handle("email-sync-cancel", () => {
    gmailSync.cancel();
    return { ok: true };
  });

  ipcMain.handle("email-sync-status", () => {
    return gmailSync.getStatus();
  });

  ipcMain.handle("email-sync-count", () => {
    try {
      const emailDir = path.join(getPath("knowledgeSource", DATA_DIR), "email-archive");
      if (!fs.existsSync(emailDir)) return { count: 0, lastSync: null };
      const files = fs.readdirSync(emailDir).filter((f) => f.endsWith(".json"));
      let lastSync = null;
      if (files.length > 0) {
        const stat = fs.statSync(path.join(emailDir, files[files.length - 1]));
        lastSync = stat.mtime.toISOString();
      }
      return { count: files.length, lastSync };
    } catch (_) {
      return { count: 0, lastSync: null };
    }
  });
}

// ── Email Folder List + Size Estimate ────────────────────────────────
function registerFolderEstimateHandlers(ipcMain, ctx) {
  const { loadConfig, saveConfig, gmailSync, gmailOAuth } = ctx;

  ipcMain.handle("email-list-folders", async () => {
    try {
      const cfg = loadConfig();
      const hasOAuth = !!(cfg.emailMemory?.oauthRefreshToken || cfg.emailMemory?.oauthAccessToken);
      const hasIMAP = !!cfg.connectors?.email?.imapHost;

      if (hasOAuth) {
        const token = await _validTokenWithPersist(gmailOAuth, loadConfig, saveConfig, cfg);
        if (token) {
          return await gmailSync.listFolders({ accessToken: token.accessToken });
        }
      }

      if (hasIMAP) {
        const emailCfg = cfg.connectors.email;
        return await gmailSync.listFolders({
          mode: "imap",
          email: emailCfg.email,
          password: emailCfg.password || emailCfg.appPassword,
          host: emailCfg.imapHost,
          port: emailCfg.imapPort || 993,
        });
      }

      return [];
    } catch (e) {
      console.error("[Email] list-folders error:", e.message);
      return [];
    }
  });

  ipcMain.handle("email-estimate-sync", async (_, opts = {}) => {
    try {
      const cfg = loadConfig();
      const hasOAuth = !!cfg.emailMemory?.oauthRefreshToken;
      const hasIMAP = !!cfg.connectors?.email?.imapHost;

      if (hasOAuth) {
        const loaded = _loadStoredTokens(gmailOAuth, cfg);
        if (loaded) {
          const token = await gmailOAuth.getValidToken();
          if (token) {
            return await gmailSync.estimateSync({ accessToken: token.accessToken, folders: opts.folders });
          }
        }
      }

      if (hasIMAP) {
        const emailCfg = cfg.connectors.email;
        return await gmailSync.estimateSync({
          mode: "imap",
          email: emailCfg.email,
          password: emailCfg.password || emailCfg.appPassword,
          host: emailCfg.imapHost,
          port: emailCfg.imapPort || 993,
          folders: opts.folders,
        });
      }

      return { estimatedMessages: 0, estimatedSizeMB: 0 };
    } catch (e) {
      return { estimatedMessages: 0, estimatedSizeMB: 0, error: e.message };
    }
  });
}

// ── Sync settings persistence ─────────────────────────────────────────
function registerSyncSettingsHandlers(ipcMain, ctx) {
  const { loadConfig, saveConfig } = ctx;

  ipcMain.handle("email-sync-settings", (_, settings) => {
    try {
      const cfg = loadConfig();
      if (!cfg.emailMemory) cfg.emailMemory = {};
      cfg.emailMemory.syncSettings = settings;
      saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("email-sync-get-settings", () => {
    try {
      const cfg = loadConfig();
      return cfg.emailMemory?.syncSettings || { since: "3m", maxMessages: 10000 };
    } catch (_) {
      return { since: "3m", maxMessages: 10000 };
    }
  });
}

// ── OAuth client credentials + auth start ─────────────────────────────
function registerOAuthCredsHandlers(ipcMain, ctx) {
  const { loadConfig, saveConfig, gmailOAuth } = ctx;

  ipcMain.handle("email-oauth-save-creds", (_, { clientId, clientSecret }) => {
    try {
      const cfg = loadConfig();
      if (!cfg.emailMemory) cfg.emailMemory = {};
      cfg.emailMemory.oauthClientId = clientId;
      cfg.emailMemory.oauthClientSecret = clientSecret;
      saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("email-oauth-get-creds", () => {
    try {
      const cfg = loadConfig();
      return {
        clientId: cfg.emailMemory?.oauthClientId || "",
        clientSecret: cfg.emailMemory?.oauthClientSecret || "",
      };
    } catch (_) {
      return { clientId: "", clientSecret: "" };
    }
  });

  ipcMain.handle("email-oauth-start", async () => {
    try {
      const cfg = loadConfig();
      // A saved custom Google app wins (email-oauth-save-creds); otherwise the app's own
      // built-in client is used (GmailOAuth.authorize() reports it if neither is usable).
      const clientId = cfg.emailMemory?.oauthClientId;
      const clientSecret = cfg.emailMemory?.oauthClientSecret;
      if (clientId && clientSecret) {
        gmailOAuth.setCredentials(clientId, clientSecret);
      }
      // Google Sign-in bridge (wizard path). The real consent method is authorize().
      const result = await gmailOAuth.authorize();
      if (!result?.success) {
        return { success: false, error: result?.error || "Google Sign-in did not complete." };
      }
      if (!result.refreshToken) {
        return {
          success: false,
          error:
            "Google did not return a refresh token. Revoke YOY under your Google Account → Security → Third-party access, then sign in again.",
        };
      }
      // The sync branch (and oauth-status) read the tokens from cfg.emailMemory — persist
      // them there, or a successful sign-in leaves the account still un-syncable.
      const c = loadConfig();
      if (!c.emailMemory) c.emailMemory = {};
      c.emailMemory.oauthAccessToken = result.accessToken;
      c.emailMemory.oauthRefreshToken = result.refreshToken;
      c.emailMemory.oauthExpiry = result.expiryDate;
      c.emailMemory.oauthEmail = result.email;
      saveConfig(c);
      // Expose the granted scope so the wizard can tell a real mailbox grant
      // (gmail.readonly — only requested with YOY_GOOGLE_EXTENDED_SCOPES=1)
      // from the default identity-only sign-in, which cannot read mail.
      return { success: true, email: result.email, scope: result.scope || "" };
    } catch (e) {
      return _fail(e);
    }
  });
}

// ── OAuth session status + disconnect ─────────────────────────────────
function registerOAuthSessionHandlers(ipcMain, ctx) {
  const { loadConfig, saveConfig } = ctx;

  ipcMain.handle("email-oauth-status", () => {
    try {
      const cfg = loadConfig();
      const hasRefresh = !!cfg.emailMemory?.oauthRefreshToken;
      const hasAccess = !!cfg.emailMemory?.oauthAccessToken;
      const expiry = cfg.emailMemory?.oauthExpiry;
      const isExpired = expiry ? Date.now() > expiry : true;
      return {
        connected: hasRefresh,
        hasAccessToken: hasAccess && !isExpired,
        email: cfg.emailMemory?.oauthEmail || null,
        expiry: expiry || null,
      };
    } catch (_) {
      return { connected: false };
    }
  });

  ipcMain.handle("email-oauth-disconnect", async () => {
    try {
      const cfg = loadConfig();
      if (cfg.emailMemory) {
        delete cfg.emailMemory.oauthRefreshToken;
        delete cfg.emailMemory.oauthAccessToken;
        delete cfg.emailMemory.oauthExpiry;
        delete cfg.emailMemory.oauthEmail;
      }
      if (cfg.connectors?.email) {
        cfg.connectors.email = {};
      }
      saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });
}

// ── Email Provider Auto-Detection ────────────────────────────────────
function registerProviderHandlers(ipcMain, ctx) {
  const { detectProvider, listProviders, getProviderSettings } = ctx;

  ipcMain.handle("email-detect-provider", async (_, email) => {
    try {
      const result = await detectProvider(email);
      return result;
    } catch (e) {
      return { detected: false, error: e.message };
    }
  });

  ipcMain.handle("email-list-providers", () => {
    try {
      return listProviders();
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle("email-provider-settings", (_, providerName) => {
    try {
      return getProviderSettings(providerName);
    } catch (e) {
      return null;
    }
  });
}

// Orchestrator: wiring + one registrar per handler family (row 231 split).
function applyEmailSyncOAuthZone(ipcMain, ctx) {
  ctx.accountManager.init({ config: ctx.loadConfig(), saveConfig: ctx.saveConfig, loadConfig: ctx.loadConfig });
  registerAccountHandlers(ipcMain, ctx);
  registerSyncStartHandler(ipcMain, ctx);
  registerSyncLifecycleHandlers(ipcMain, ctx);
  registerFolderEstimateHandlers(ipcMain, ctx);
  registerSyncSettingsHandlers(ipcMain, ctx);
  registerOAuthCredsHandlers(ipcMain, ctx);
  registerOAuthSessionHandlers(ipcMain, ctx);
  registerProviderHandlers(ipcMain, ctx);
}

module.exports = { applyEmailSyncOAuthZone };
