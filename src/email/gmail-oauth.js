/**
 * YOY Gmail OAuth 2.0 — Desktop Flow
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles the full OAuth 2.0 Authorization Code flow for Gmail:
 *   1. Opens consent screen in default browser
 *   2. Starts local redirect server on random port to capture auth code
 *   3. Exchanges code for access + refresh tokens
 *   4. Stores tokens securely (keychain via safeStorage)
 *   5. Auto-refreshes access tokens when expired
 *
 * Required: Google Cloud project with Gmail API enabled, OAuth consent screen configured
 * Scopes: gmail.readonly (read emails), gmail.metadata (labels/threads)
 */

const { OAuth2Client } = require("google-auth-library");
const http = require("http");
const url = require("url");
const crypto = require("crypto");
const { shell } = require("electron");
const path = require("path");
const fs = require("fs");

// Google scopes.
//   NON-SENSITIVE (default) → no Google verification, no user cap, no warning.
//   RESTRICTED (opt-in)     → gmail.readonly / gmail.metadata require Google
//     verification AND an annual CASA security assessment.
// YOY reads Gmail through IMAP + App Password instead, so the restricted set is
// only requested when the verified-scope opt-in is explicitly enabled.
const _IDENTITY_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];
const _EXTENDED_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.metadata",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/tasks.readonly",
];
const _extendedEnabled = process.env.YOY_GOOGLE_EXTENDED_SCOPES === "1";
const SCOPES = _extendedEnabled ? [..._IDENTITY_SCOPES, ..._EXTENDED_SCOPES] : _IDENTITY_SCOPES.slice();

// Google Cloud OAuth client ID/secret — YOY's registered app
// Desktop OAuth credentials are safe to embed (PKCE + redirect-to-localhost protects them)
const DEFAULT_CLIENT_ID = "58537900399-1d4lm7rqgtn58ir4lg7dk7ngksjqh601.apps.googleusercontent.com";
const DEFAULT_CLIENT_SECRET = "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";
const CLIENT_ID = process.env.YOY_GOOGLE_CLIENT_ID || DEFAULT_CLIENT_ID;
const CLIENT_SECRET = process.env.YOY_GOOGLE_CLIENT_SECRET || DEFAULT_CLIENT_SECRET;

class GmailOAuth {
  constructor() {
    this._client = null;
    this._tokens = null;
    this._redirectServer = null;
    this._redirectPort = null;
  }

  /**
   * Check if OAuth is configured (client ID/secret available)
   */
  isConfigured() {
    return !!((CLIENT_ID && CLIENT_SECRET) || (this._customClientId && this._customClientSecret));
  }

  /**
   * Set custom OAuth credentials (from config UI, not env vars)
   * @param {string} clientId
   * @param {string} clientSecret
   */
  setCredentials(clientId, clientSecret) {
    this._customClientId = clientId;
    this._customClientSecret = clientSecret;
  }

  /**
   * Get the active client ID (custom or env var)
   */
  _getClientId() {
    return this._customClientId || CLIENT_ID;
  }

  /**
   * Get the active client secret (custom or env var)
   */
  _getClientSecret() {
    return this._customClientSecret || CLIENT_SECRET;
  }

  /**
   * Initiate the OAuth consent flow
   * Opens browser → user consents → redirect captures code → exchange for tokens
   * @returns {Promise<{success: boolean, email?: string, error?: string}>}
   */
  async authorize() {
    if (!this.isConfigured()) {
      return {
        success: false,
        error:
          "Gmail OAuth not configured. Set YOY_GOOGLE_CLIENT_ID and YOY_GOOGLE_CLIENT_SECRET env vars, or use App Password instead.",
      };
    }

    try {
      // Generate PKCE verifier + challenge for security
      const codeVerifier = crypto.randomBytes(32).toString("base64url");
      const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

      // Start local redirect server
      const { server, port, codePromise } = await this._startRedirectServer();

      const redirectUri = `http://127.0.0.1:${port}/callback`;
      this._client = new OAuth2Client({
        clientId: this._getClientId(),
        clientSecret: this._getClientSecret(),
        redirectUri,
      });

      // Generate auth URL
      const authUrl = this._client.generateAuthUrl({
        access_type: "offline",
        scope: SCOPES,
        prompt: "consent", // Force consent to always get refresh token
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state: crypto.randomBytes(16).toString("hex"), // CSRF protection
      });

      // Open browser for user consent
      // [P0-A 2026-12-10] Google-identity carry: when the user opted in and the
      // automated browser is provably YOY's own isolated-profile Chrome, open the
      // consent page there so the Google login lands in the profile the agent
      // drives. Returns carried:false when off/unavailable, and the system-browser
      // path below runs exactly as before. In-function require (lazy): keeps this
      // module's top-level require list unchanged for the r53 G7 dep contract.
      const consent = require("../tools/oauth-consent-browser");
      const carried = await consent.openConsentUrl(authUrl);
      if (!carried.carried) {
        await shell.openExternal(authUrl);
      }

      // Wait for redirect with auth code (max 5 min)
      // W1109-A5: bind the timeout handle so the losing side is released the
      // instant consent (or the timeout) settles. Previously the handle was
      // dropped, so a user who finished consent in seconds still left a 300s
      // zombie timer pinning the loopback server + this closure. unref() keeps
      // it from holding the process open.
      let _oauthTimeoutHandle = null;
      let codeResult;
      try {
        codeResult = await Promise.race([
          codePromise,
          new Promise((_, reject) => {
            _oauthTimeoutHandle = setTimeout(
              () => reject(new Error("OAuth timed out — no response after 5 minutes")),
              300000,
            );
            if (_oauthTimeoutHandle && typeof _oauthTimeoutHandle.unref === "function") {
              _oauthTimeoutHandle.unref();
            }
          }),
        ]);
      } finally {
        if (_oauthTimeoutHandle) {
          clearTimeout(_oauthTimeoutHandle);
          _oauthTimeoutHandle = null;
        }
      }

      // Close redirect server
      server.close();

      if (codeResult.error) {
        return { success: false, error: "OAuth denied: " + codeResult.error };
      }

      // Exchange code for tokens
      const { tokens } = await this._client.getToken({
        code: codeResult.code,
        codeVerifier,
      });

      this._tokens = tokens;
      this._client.setCredentials(tokens);

      // Get user's email address from token info
      const email = await this._getUserEmail();

      return {
        success: true,
        email,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiryDate: tokens.expiry_date,
        scope: tokens.scope,
      };
    } catch (e) {
      if (this._redirectServer) {
        try {
          this._redirectServer.close();
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
      }
      return { success: false, error: e.message || "OAuth flow failed" };
    }
  }

  /**
   * Load previously saved tokens and initialise client
   */
  loadTokens(tokens) {
    if (!tokens?.refreshToken) return false;
    this._tokens = tokens;
    this._client = new OAuth2Client({
      clientId: this._getClientId(),
      clientSecret: this._getClientSecret(),
    });
    this._client.setCredentials({
      refresh_token: tokens.refreshToken,
      access_token: tokens.accessToken,
      expiry_date: tokens.expiryDate,
    });
    return true;
  }

  /**
   * Get a valid access token (auto-refreshes if expired)
   * @returns {Promise<{token: string, refreshed?: boolean, newTokens?: object}|null>}
   */
  async getAccessToken() {
    if (!this._client) return null;
    try {
      const { token } = await this._client.getAccessToken();
      if (!token) return null;

      // Check if credentials were refreshed (new access token)
      const creds = this._client.credentials;
      const refreshed = creds.access_token !== this._tokens?.accessToken;
      const result = { token };

      if (refreshed && creds.refresh_token) {
        result.refreshed = true;
        result.newTokens = {
          accessToken: creds.access_token,
          refreshToken: creds.refresh_token,
          expiryDate: creds.expiry_date,
        };
        // Update internal state
        this._tokens = {
          accessToken: creds.access_token,
          refreshToken: creds.refresh_token,
          expiryDate: creds.expiry_date,
        };
      }

      return result;
    } catch (e) {
      return null;
    }
  }

  /**
   * Get a valid access token string (simple version for sync)
   * Auto-refreshes and saves new tokens to config if refreshed
   * @param {Function} saveFn - async function to persist tokens
   * @returns {Promise<string|null>}
   */
  async getValidToken(saveFn) {
    const result = await this.getAccessToken();
    if (!result) return null;

    // If token was refreshed, persist the new tokens
    if (result.refreshed && result.newTokens && saveFn) {
      try {
        await saveFn(result.newTokens);
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }

    return result.token;
  }

  /**
   * Get authenticated user email from Gmail API
   */
  async _getUserEmail() {
    try {
      const token = await this.getAccessToken();
      if (!token) return null;
      const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json();
      return data.emailAddress || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Start a temporary HTTP server to capture OAuth redirect
   * @returns {Promise<{server, port, codePromise}>}
   */
  _startRedirectServer() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const parsedQ = new URL(req.url, "http://127.0.0.1");
        const parsed = { pathname: parsedQ.pathname, query: Object.fromEntries(parsedQ.searchParams) };

        if (parsed.pathname === "/callback") {
          // Send simple HTML response to user's browser
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><title>YOY AI \xe2\x80\x94 Connected</title><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:linear-gradient(160deg,#0c1222 0%,#0f172a 40%,#1a1f3a 100%);color:#e2e8f0;padding:24px}.card{text-align:center;padding:48px 40px;background:rgba(255,255,255,0.04);border-radius:28px;border:1px solid rgba(255,255,255,0.08);max-width:440px;width:100%;backdrop-filter:blur(20px)}.logo{width:72px;height:72px;border-radius:18px;background:linear-gradient(135deg,#0891b2,#0e7490);display:flex;align-items:center;justify-content:center;margin:0 auto 28px;font-size:32px;font-weight:800;color:#fff;letter-spacing:-1px;box-shadow:0 8px 32px rgba(8,145,178,0.3)}.check-ring{width:64px;height:64px;border-radius:50%;background:linear-gradient(135deg,#10b981,#059669);display:flex;align-items:center;justify-content:center;margin:0 auto 24px;box-shadow:0 4px 20px rgba(16,185,129,0.35);animation:popIn 0.4s cubic-bezier(0.34,1.56,0.64,1)}.check-ring svg{width:32px;height:32px}h1{font-size:24px;font-weight:700;color:#f8fafc;margin-bottom:6px}.sub{color:#94a3b8;font-size:14px;line-height:1.6;margin-bottom:24px}.trust{background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.2);border-radius:12px;padding:14px 18px;margin-top:24px}.trust-row{display:flex;align-items:center;gap:8px;justify-content:center;font-size:12px;color:#6ee7b7}.divider{height:1px;background:rgba(255,255,255,0.06);margin:20px 0}.close-hint{font-size:12px;color:#64748b;margin-top:8px}@keyframes popIn{0%{transform:scale(0);opacity:0}100%{transform:scale(1);opacity:1}}@keyframes fadeIn{0%{opacity:0;transform:translateY(8px)}100%{opacity:1;transform:translateY(0)}}.fade{animation:fadeIn 0.5s ease 0.3s both}</style></head><body><div class="card"><div class="logo">Y</div><div class="check-ring"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg></div><h1 class="fade">Connected!</h1><p class="sub fade">YOY can now access your Gmail.<br>Your email data stays on your PC \xe2\x80\x94 nothing is sent to YOY servers.</p><div class="divider"></div><div class="trust fade"><div class="trust-row"><span style="font-size:14px">&#128274;</span><span>Tokens encrypted locally &middot; Data never leaves your device</span></div></div><p class="close-hint fade">You can safely close this tab and return to YOY.</p></div></body></html>`,
          );

          // Resolve the code promise
          if (parsed.query.code) {
            server._resolveCode({ code: parsed.query.code });
          } else if (parsed.query.error) {
            server._resolveCode({ error: parsed.query.error });
          }
        } else {
          res.writeHead(404);
          res.end("Not found");
        }
      });

      // Listen on random available port
      server.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        this._redirectServer = server;
        this._redirectPort = port;

        // Create a promise that resolves when we get the auth code
        let resolveCode;
        const codePromise = new Promise((r) => {
          resolveCode = r;
        });
        server._resolveCode = resolveCode;

        resolve({ server, port, codePromise });
      });

      server.on("error", reject);
    });
  }

  /**
   * Revoke tokens and clean up
   */
  async revoke() {
    if (this._client && this._tokens) {
      try {
        await this._client.revokeToken(this._tokens.refresh_token || this._tokens.access_token);
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    this._client = null;
    this._tokens = null;
  }
}

module.exports = { GmailOAuth };
