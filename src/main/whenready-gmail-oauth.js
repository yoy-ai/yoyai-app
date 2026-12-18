// ── Gmail OAuth credential load — extracted from src/main.js whenReady (AME C190, verbatim) ──
// Ctx deps: { loadConfig, gmailOAuth } — injected at call site (both in main.js scope).
const { makeWarnOnce, emsg: _emsg } = require("../tools/warn-once-owner"); // single owner for bounded warn-once
const _warnOnce = makeWarnOnce("whenready-gmail-oauth");
module.exports = function ({ loadConfig, gmailOAuth }) {
  // Load Gmail OAuth credentials from config on startup
  try {
    const _gmailCfg = loadConfig();
    const _em = _gmailCfg.emailMemory || {};
    // email-oauth-save-creds writes oauthClientId / oauthClientSecret. Read those keys (the
    // old googleClientId / googleClientSecret pair stays supported as a fallback), or a user's
    // own Google app is dropped on every restart.
    const _clientId = _em.oauthClientId || _em.googleClientId;
    const _clientSecret = _em.oauthClientSecret || _em.googleClientSecret;
    if (_clientId && _clientSecret) {
      gmailOAuth.setCredentials(_clientId, _clientSecret);
    }
    // Tokens written by Google Sign-in live in config; hand them to the OAuth client so the
    // first sync after a restart can refresh them.
    if (_em.oauthRefreshToken) {
      gmailOAuth.loadTokens({
        refreshToken: _em.oauthRefreshToken,
        accessToken: _em.oauthAccessToken,
        expiryDate: _em.oauthExpiry,
      });
    }
  } catch (e) {
    _warnOnce("cred-load", "gmail oauth credential load failed: " + _emsg(e));
  } // [bounded: max one warn per process]
};
