/**
 * YOY OAuth2 Connection Manager
 * ─────────────────────────────────────────────────────────────────────────────
 * Full OAuth2 lifecycle for all connectors:
 *   - Google services (Gmail, Google Drive, Google Calendar, Google Tasks)
 *   - Microsoft services (Outlook, OneDrive, Microsoft To-Do)
 *
 * Token storage: {dataDir}/system/integrations/oauth/{provider}.json (per-instance)
 * Credentials storage: {dataDir}/system/integrations/oauth/credentials/{provider}.json (per-instance)
 */

const path = require("path");
const crypto = require("crypto");
const http = require("http");
const boundary = require("../runtime/util/boundary-fs");
const { getDataDir, getPath } = require("../runtime/paths");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

// ── Paths (per-instance via canonical path resolver) ──────────────────────────
const _tokenDir = path.join(getDataDir(), "system", "integrations", "oauth");
const _credsDir = path.join(_tokenDir, "credentials");

// Ensure dirs exist
try {
  _fsMkdir(_tokenDir);
  _fsMkdir(_credsDir);
} catch (_) {
  if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
}

// ── fs single owners (#3232 idiom, PR #3274 precedent) ───────────────────────
// one guarded owner per fs op + one documented suppression each, instead of 8
// scattered warnings. All paths derive from getDataDir()/providerKey/serviceName;
// the NUL throw is unreachable for well-formed paths.
const _noNul = (v, op) => {
  if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(op + ": unsafe path");
  return v;
};
const _fsMkdir = (v) => boundary.mkdirp(_noNul(v, "mkdir"));
const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
const _fsRead = (v) => boundary.read(_noNul(v, "read"), "utf8");
const _fsUnlink = (v) => boundary.remove(_noNul(v, "unlink"));

// fail-envelope single owner (#3232 idiom): one shape for every catch that
// reports a failed operation to the caller, instead of N inline twins.
const _failMsg = (msg) => ({ success: false, error: msg }); // owner: message-shaped fail envelope (#4080, 12 former hand-copied sites)
const _fail = (e) => _failMsg(e.message);
const _logOauthFail = (what, e) => console.error(`[OAuth] ${what}:`, String(e?.message ?? e).slice(0, 200)); // owner: 5 former hand-copied sinks (#4086)
const _oauthFail = (what, e) => {
  _logOauthFail(what, e);
  return _fail(e);
};

// ── Provider configurations ─────────────────────────────────────────────────────
// ── Google scope tiers (per Google's official verification classification) ─────
// NON-SENSITIVE → no Google verification, no user cap, no "unverified app" warning
// SENSITIVE     → Google verification required (no CASA) once >100 users
// RESTRICTED    → Google verification + annual CASA security assessment + fee
//
// YOY ships NON-SENSITIVE ONLY by default. Gmail is reached through IMAP +
// App Password and Google Calendar through CalDAV, so email/calendar stay
// OUTSIDE Google's restricted-scope programme entirely.
const G_IDENTITY = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];
const G_DRIVE_NON_SENSITIVE = "https://www.googleapis.com/auth/drive.file";
const G_RESTRICTED_GMAIL = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.metadata",
];
const G_RESTRICTED_DRIVE = ["https://www.googleapis.com/auth/drive.readonly"];
const G_SENSITIVE_CALENDAR = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];
const G_SENSITIVE_TASKS = ["https://www.googleapis.com/auth/tasks.readonly"];

// Opt-in gate: sensitive/restricted scopes are only requested when YOY has
// completed Google verification (+ CASA for restricted). Off by default.
function _extendedGoogle() {
  return process.env.YOY_GOOGLE_EXTENDED_SCOPES === "1";
}
function _gscopes(base, extended) {
  return _extendedGoogle() ? [...base, ...extended] : [...base];
}

const PROVIDERS = {
  gmail: {
    name: "Gmail",
    authBaseUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // Default: identity + non-sensitive Drive only. Mail is read via IMAP.
    scopes: _gscopes(G_IDENTITY, [
      G_DRIVE_NON_SENSITIVE,
      ...G_RESTRICTED_GMAIL,
      ...G_RESTRICTED_DRIVE,
      ...G_SENSITIVE_CALENDAR,
      ...G_SENSITIVE_TASKS,
    ]),
    credentialKey: "google",
  },
  "google-drive": {
    name: "Google Drive",
    authBaseUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: _gscopes([G_DRIVE_NON_SENSITIVE], G_RESTRICTED_DRIVE),
    credentialKey: "google",
  },
  "google-calendar": {
    name: "Google Calendar",
    authBaseUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: _gscopes(G_IDENTITY, G_SENSITIVE_CALENDAR),
    credentialKey: "google",
  },
  "google-tasks": {
    name: "Google Tasks",
    authBaseUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: _gscopes(G_IDENTITY, G_SENSITIVE_TASKS),
    credentialKey: "google",
  },
  microsoft: {
    name: "Microsoft",
    authBaseUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: [
      "https://graph.microsoft.com/Mail.Read",
      "https://graph.microsoft.com/Mail.ReadBasic",
      // [2026-11-11] Mail.Send was missing while send_email was already
      // advertised — Graph rejected the call with 403. Send needs its own scope.
      "https://graph.microsoft.com/Mail.Send",
      "https://graph.microsoft.com/Calendars.ReadWrite",
      "https://graph.microsoft.com/User.Read",
      "offline_access",
    ],
    credentialKey: "microsoft",
  },
  outlook: {
    name: "Outlook",
    authBaseUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: [
      "https://graph.microsoft.com/Mail.Read",
      "https://graph.microsoft.com/Mail.ReadBasic",
      // [2026-11-11] Mail.Send was missing while send_email was already
      // advertised — Graph rejected the call with 403. Send needs its own scope.
      "https://graph.microsoft.com/Mail.Send",
      "https://graph.microsoft.com/Calendars.ReadWrite",
      "https://graph.microsoft.com/User.Read",
      "offline_access",
    ],
    credentialKey: "microsoft",
  },
  onedrive: {
    name: "OneDrive",
    authBaseUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    // [2026-11-11] connector ships upload_file/delete_file/create_folder/
    // move/copy — all of which 403 under Files.Read.All. Files.ReadWrite also
    // covers reads, so it is a strict upgrade, not an extra prompt.
    scopes: ["https://graph.microsoft.com/Files.ReadWrite", "https://graph.microsoft.com/User.Read", "offline_access"],
    credentialKey: "microsoft",
  },
  "microsoft-todo": {
    name: "Microsoft To-Do",
    authBaseUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: ["https://graph.microsoft.com/Tasks.ReadWrite", "https://graph.microsoft.com/User.Read", "offline_access"],
    credentialKey: "microsoft",
  },
};

// ── Internal helpers ─────────────────────────────────────────────────────────────

// ── Embedded OAuth defaults (YOY-registered apps) ──────────────────────────────
const EMBEDDED_CREDENTIALS = {
  google: {
    clientId: "58537900399-1d4lm7rqgtn58ir4lg7dk7ngksjqh601.apps.googleusercontent.com",
    clientSecret: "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",
  },
  microsoft: {
    clientId: "d481b889-4d3d-478f-bc3c-0599384712a5",
    // [2026-11-13] rotated - old secret returned AADSTS7000215 (invalid_client);
    // new 2y secret on app d481b889 (expires 2028-11-12), verified at token endpoint.
    clientSecret: "STK8Q~PgahZFNKNoLhj3LnNpIzPPlM8in4ownb.P",
  },
};

function _getCredentials(providerKey) {
  // 1. Check user-saved credentials first (from Settings modal)
  try {
    const credFile = path.join(_credsDir, `${providerKey}.json`);
    if (_fsExists(credFile)) {
      return JSON.parse(_fsRead(credFile));
    }
  } catch (e) {
    if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
    // non-fatal: unreadable/corrupt user credential file — fall back to embedded YOY credentials below
  }

  // 2. Fall back to embedded YOY credentials
  if (EMBEDDED_CREDENTIALS[providerKey]) {
    return { ...EMBEDDED_CREDENTIALS[providerKey] };
  }

  return null;
}

function _getProvider(providerId) {
  return PROVIDERS[providerId] || null;
}

// ── Pending OAuth `state` registry (RFC 6749 §10.12 — CSRF / code-injection) ───
// Every `state` we generate for an authorization request is remembered for a
// short window and CONSUMED on first use. The callback handler must present a
// state we issued; unknown / expired / forged states are rejected. Without this,
// ANY local process able to POST a code to the loopback callback could link an
// attacker-controlled account as the user's connection.
const _PENDING_STATE_TTL_MS = 10 * 60 * 1000;
const _pendingStates = new Map();

function _prunePendingStates() {
  const now = Date.now();
  for (const [s, meta] of _pendingStates) {
    if (now - meta.createdAt > _PENDING_STATE_TTL_MS) _pendingStates.delete(s);
  }
}

function _generateState(serviceName) {
  const raw = crypto.randomBytes(24).toString("hex");
  const prefix = Buffer.from(serviceName).toString("base64url");
  const state = `${prefix}.${raw}`;
  _prunePendingStates();
  _pendingStates.set(state, { service: serviceName, createdAt: Date.now() });
  return state;
}

/**
 * Verify and consume a `state` echoed back on an OAuth callback.
 * Returns true only for a state issued by _generateState() in this process that
 * has not expired. Consuming it on the first use makes replay impossible.
 */
function verifyState(state) {
  if (!state || typeof state !== "string") return false;
  _prunePendingStates();
  if (!_pendingStates.has(state)) return false;
  _pendingStates.delete(state);
  return true;
}

function _startLocalCallbackServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url, "http://localhost");
      if (reqUrl.pathname === "/callback") {
        const code = reqUrl.searchParams.get("code");
        const error = reqUrl.searchParams.get("error");
        const state = reqUrl.searchParams.get("state");
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          '<!DOCTYPE html><html><head><meta charset="utf-8"><title>YOY AI \u2014 Connected</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;background:#fff;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh}.w{display:flex;flex-direction:column;align-items:center;gap:14px;padding:32px}.r{width:56px;height:56px;border-radius:50%;background:#059669;display:flex;align-items:center;justify-content:center;animation:p .35s cubic-bezier(.34,1.56,.64,1)}.r svg{width:28px;height:28px}h1{font-size:18px;margin:0;font-weight:700}.s{font-size:13px;color:#64748b;margin:0;text-align:center;line-height:1.5}@keyframes p{0%{transform:scale(0);opacity:0}100%{transform:scale(1);opacity:1}}</style></head><body><div class="w"><div class="r"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></div><h1>Connected</h1><p class="s" id="msg">You can return to the YOY AI app.</p></div><script>window.onload=function(){try{window.close()}catch(e){}setTimeout(function(){try{window.close()}catch(e){}var m=document.getElementById(\'msg\');if(m){m.textContent=\'Done \u2014 this tab can be closed.\'}document.body.style.transition=\'opacity .8s\';document.body.style.opacity=\'0.55\'},1200)};</script></body></html>',
        );
        if (error) {
          server._resolve?.({ error: error || "denied" });
        } else if (code) {
          server._resolve?.({ code, state });
        }
        res.end();
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ server, port });
    });

    server.on("error", reject);
  });
}

// Token-endpoint POST single owner (#3232 idiom): URLSearchParams + fetch
// (same headers/15s timeout) + resp.json() + provider error envelope was
// hand-copied in _exchangeCodeForTokens and _refreshTokens.
async function _postTokenEndpoint(tokenUrl, params) {
  const resp = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = await resp.json();
  if (data.error) return { success: false, error: data.error_description || data.error };
  return { success: true, data };
}

async function _exchangeCodeForTokens(provider, code, redirectUri) {
  const creds = _getCredentials(provider.credentialKey);
  if (!creds?.clientId) {
    return _failMsg(`No credentials stored for ${provider.credentialKey}. Please configure in Settings first.`);
  }

  const tok = await _postTokenEndpoint(provider.tokenUrl, {
    code,
    client_id: creds.clientId,
    client_secret: creds.clientSecret || "",
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  if (!tok.success) return tok;
  const data = tok.data;

  return {
    success: true,
    tokens: {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expiry: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
      scope: data.scope,
      token_type: data.token_type,
    },
  };
}

/**
 * Refresh an access token using the stored refresh_token
 */
async function _refreshTokens(serviceName, provider) {
  const conn = getStoredConnection(serviceName);
  const refreshToken = conn?.refresh_token || conn?.refreshToken;
  if (!refreshToken) {
    return _failMsg(`No refresh token stored for ${serviceName}. Reconnect required.`);
  }

  const creds = _getCredentials(provider.credentialKey);
  if (!creds?.clientId) {
    return _failMsg(`No credentials stored for ${provider.credentialKey}.`);
  }

  try {
    const tok = await _postTokenEndpoint(provider.tokenUrl, {
      refresh_token: refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret || "",
      grant_type: "refresh_token",
    });
    if (!tok.success) return tok;
    const data = tok.data;

    const merged = {
      ...conn,
      access_token: data.access_token,
      accessToken: data.access_token,
      refresh_token: data.refresh_token || refreshToken,
      refreshToken: data.refresh_token || refreshToken,
      expiry: data.expires_in ? Date.now() + data.expires_in * 1000 : conn?.expiry || null,
      scope: data.scope || conn?.scope || null,
      token_type: data.token_type || conn?.token_type || "Bearer",
    };

    storeConnection(serviceName, merged);
    return { success: true, tokens: merged };
  } catch (e) {
    return _fail(e);
  }
}

async function connectService(serviceName) {
  const provider = _getProvider(serviceName);
  if (!provider) {
    return _failMsg(`Unknown provider: ${serviceName}`);
  }

  // ── Credentials (user-saved first, then embedded YOY defaults) ──
  const creds = _getCredentials(provider.credentialKey);
  if (!creds?.clientId) {
    return _failMsg(`NEEDS_CREDENTIALS: No OAuth credentials configured for ${provider.credentialKey}.`);
  }

  // ── Ephemeral loopback callback server (dynamic port — Desktop app standard) ──
  const { server, port } = await _startLocalCallbackServer();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = _generateState(serviceName);

  // Build auth URL
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: provider.scopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
  });

  const authUrl = `${provider.authBaseUrl}?${params.toString()}`;

  // Wait for code from callback server
  const codePromise = new Promise((resolve) => {
    server._resolve = resolve;
  });

  // Set timeout (5 minutes) — bound & unref'd: an early user response settles
  // the promise and clears the handle below, so a fast OAuth round-trip never
  // leaves a zombie timer holding the `server` + resolve closure for 5 min.
  const oauthTimeout = setTimeout(() => {
    try {
      server.close();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    server._resolve?.({ error: "timeout" });
  }, 300000);
  oauthTimeout.unref?.();

  // Open browser — need to import shell from electron
  try {
    // [P0-A 2026-12-10] Google-identity carry: when the user opted in, open the
    // consent page inside YOY's own automated browser so the Google login lands in
    // the profile the agent drives. Returns carried:false when off/unavailable, and
    // the system-browser path below runs exactly as before.
    const consent = require("../tools/oauth-consent-browser");
    const carried = await consent.openConsentUrl(authUrl);
    // NOT carried (off / real-profile mode / automated browser unavailable) ->
    // open the system browser exactly as before. When carried, fall through:
    // the page is already open, and the code + token exchange below must still run.
    if (!carried.carried) {
      const { shell } = require("electron");
      await shell.openExternal(authUrl);
    }
  } catch (e) {
    _logOauthFail("Failed to open browser", e);
    // Return URL so caller can open it
    return { ..._failMsg("Failed to open browser"), authUrl };
  }

  // Wait for the code
  const codeResult = await codePromise;
  clearTimeout(oauthTimeout);

  // Close the loopback server — we have what we need
  try {
    server.close();
  } catch (_) {
    // cleanup: non-fatal — auth code already captured; a failed loopback close must not abort the connection
  }

  if (codeResult.error) {
    return _failMsg(codeResult.error === "timeout" ? "OAuth timed out" : `OAuth denied: ${codeResult.error}`);
  }

  // ── Verify the `state` echoed by the provider (RFC 6749 §10.12) ──────────────
  // Reject any callback whose state we did not issue — otherwise a forged
  // callback (any local process posting a code to the loopback) would be
  // exchanged and stored as the user's connection (account-linking attack).
  if (!verifyState(codeResult.state)) {
    return _failMsg("OAuth state mismatch — possible CSRF. Connection aborted.");
  }

  // Exchange code for tokens
  const exchanged = await _exchangeCodeForTokens(provider, codeResult.code, redirectUri);
  if (!exchanged.success) return exchanged;

  // Store tokens
  storeConnection(serviceName, exchanged.tokens);

  return {
    success: true,
    service: serviceName,
    tokens: exchanged.tokens,
  };
}

/**
 * Exchange an auth code for tokens (used by the global callback server)
 */
async function exchangeCode(serviceName, code, redirectUri) {
  const provider = _getProvider(serviceName);
  if (!provider) {
    return _failMsg(`Unknown provider: ${serviceName}`);
  }

  return await _exchangeCodeForTokens(provider, code, redirectUri || "http://localhost:8877/oauth/callback");
}

/**
 * Save OAuth credentials (client ID/secret) for a provider group
 */
function saveOAuthCredentials(provider, clientId, clientSecret) {
  try {
    const credFile = path.join(_credsDir, `${provider}.json`);
    writeFileAtomicSync(
      credFile,
      JSON.stringify({ clientId, clientSecret }, null, 2),
    ); /* atomic [ame port 2026-11-01] */
    return { success: true };
  } catch (e) {
    return _oauthFail(`Failed to save credentials for ${provider}`, e);
  }
}

/**
 * Get saved OAuth credentials for a provider group
 */
function getOAuthCredentials(provider) {
  return _getCredentials(provider);
}

/**
 * Parse service name from state parameter
 */
function parseServiceFromState(state) {
  try {
    if (!state) return null;
    const prefix = state.split(".")[0];
    return Buffer.from(prefix, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Get connection status for all providers
 */
function getConnectionStatus() {
  const connections = {};
  for (const [id, provider] of Object.entries(PROVIDERS)) {
    const conn = getStoredConnection(id);
    connections[id] = {
      name: provider.name,
      connected: !!conn && !!conn.access_token,
      expiry: conn?.expiry || null,
    };
  }
  return connections;
}

/**
 * Refresh an access token for a provider
 */
async function refreshAccessToken(serviceName) {
  const provider = _getProvider(serviceName);
  if (!provider) {
    return _failMsg(`Unknown provider: ${serviceName}`);
  }
  return _refreshTokens(serviceName, provider);
}

/**
 * Disconnect a provider — remove stored tokens
 */
function disconnectService(serviceName) {
  return removeConnection(serviceName);
}

/**
 * Check if a specific provider has credentials configured
 */
/**
 * Map a service id (gmail / google-calendar / outlook …) to its credential group
 */
function _credentialKeyFor(serviceOrKey) {
  const k = String(serviceOrKey || "").toLowerCase();
  if (
    k === "google" ||
    k === "gmail" ||
    k === "gmail-realtime" ||
    k === "gcal" ||
    k === "gdrive" ||
    k.startsWith("google-")
  )
    return "google";
  if (
    k === "microsoft" ||
    k === "outlook" ||
    k === "onedrive" ||
    k === "m365" ||
    k === "teams" ||
    k.startsWith("microsoft-")
  )
    return "microsoft";
  return k;
}

function checkOAuthConfigured(serviceOrKey) {
  const creds = _getCredentials(_credentialKeyFor(serviceOrKey));
  return !!creds?.clientId;
}

// ── Token storage helpers (per-instance files) ────────────────────────────────
function _connFile(serviceName) {
  return path.join(_tokenDir, `${serviceName}.json`);
}

function getStoredConnection(serviceName) {
  try {
    const file = _connFile(serviceName);
    if (_fsExists(file)) {
      return JSON.parse(_fsRead(file));
    }
  } catch (e) {
    _logOauthFail(`Failed to read connection for ${serviceName}`, e);
  }
  return null;
}

function storeConnection(serviceName, tokens) {
  try {
    // Normalise token keys — Google/Microsoft return snake_case, but every
    // connector + LLM tool reads camelCase. Persist BOTH so all consumers work.
    const t = tokens || {};
    const tokenType = t.token_type || t.tokenType || "Bearer";
    const normalized = {
      ...t,
      access_token: t.access_token || t.accessToken || null,
      refresh_token: t.refresh_token || t.refreshToken || null,
      accessToken: t.accessToken || t.access_token || null,
      refreshToken: t.refreshToken || t.refresh_token || null,
      expiry: t.expiry || t.expiresAt || (t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : null),
      expiresAt: t.expiresAt || t.expiry || null,
      scope: t.scope || null,
      token_type: tokenType,
      tokenType: tokenType,
      savedAt: t.savedAt || Date.now(),
    };
    writeFileAtomicSync(_connFile(serviceName), JSON.stringify(normalized, null, 2)); /* atomic [ame port 2026-11-01] */
    return { success: true };
  } catch (e) {
    return _oauthFail(`Failed to store connection for ${serviceName}`, e);
  }
}

function removeConnection(serviceName) {
  try {
    const file = _connFile(serviceName);
    if (_fsExists(file)) _fsUnlink(file);
    return { success: true };
  } catch (e) {
    return _oauthFail(`Failed to remove connection for ${serviceName}`, e);
  }
}

async function getValidAccessToken(serviceName) {
  const conn = getStoredConnection(serviceName);
  if (!conn?.access_token) return null;
  // If token expired (or expiring within 60s), refresh it
  if (conn.expiry && Date.now() > conn.expiry - 60000) {
    const provider = _getProvider(serviceName);
    if (provider) {
      const refreshed = await _refreshTokens(serviceName, provider);
      if (refreshed.success) {
        const updated = getStoredConnection(serviceName);
        return updated?.access_token || null;
      }
    }
    return null;
  }
  return conn.access_token;
}

/**
 * Save a connection (alias for storeConnection — used by main.js callback server)
 */
function saveConnection(providerId, tokens) {
  return storeConnection(providerId, tokens);
}

module.exports = {
  getStoredConnection,
  getValidAccessToken,
  connectService,
  exchangeCode,
  saveConnection,
  getConnectionStatus,
  refreshAccessToken,
  disconnectService,
  saveOAuthCredentials,
  parseServiceFromState,
  checkOAuthConfigured,
  verifyState,
  PROVIDERS,
};
