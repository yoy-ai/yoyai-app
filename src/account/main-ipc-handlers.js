const logger = require("../runtime/logger.js");
const { SOCIAL_PROVIDERS } = require("./account-manager.js");
const { ipcMain } = require("electron");
/**
 * Main Process IPC Handlers for Account System
 *
 * These handlers bridge the renderer process (login.html / index.html)
 * to the AccountManager in the main process.
 *
 * Usage in main.js:
 *   const { AccountManager } = require('./account/account-manager');
 *   const { registerAccountHandlers } = require('./account/main-ipc-handlers');
 *
 *   const accountManager = new AccountManager(app.getPath('userData'));
 *   registerAccountHandlers(accountManager);
 *
 *   // Initialize on app ready
 *   app.whenReady().then(async () => {
 *     const session = await accountManager.initialize();
 *     if (!session.loggedIn) {
 *       // Show login.html instead of index.html
 *       mainWindow.loadFile('src/renderer/login.html');
 *     } else {
 *       mainWindow.loadFile('src/renderer/index.html');
 *     }
 *   });
 */

/**
 * Single owner for the account-IPC catch shape: log the channel-tagged error,
 * return the uniform failure envelope. Ten handlers carried this exact
 * console.error + return pair inline before the beat-0340 dup-logic fold.
 */
function _ipcFail(channel, e) {
  console.error(`[IPC] ${channel} error:`, e.message);
  return { success: false, error: e.message };
}

// ─── Registrars: one owner per mechanism family (queue row 6.2 split) ───────
// Every handler body below is a verbatim relocation out of the old 303-line
// registerAccountHandlers() (was lines 44-346). Channel names, catch shapes,
// envelopes and comments are byte-identical; only their owner function moved.
// registerAccountHandlers() itself is now wiring-only.

/**
 * Auth flows whose failure shape is the uniform _ipcFail envelope.
 */
function _registerAuthHandlers(accountManager) {
  // Sign up new user
  ipcMain.handle("account-sign-up", async (event, email, password, displayName, country) => {
    try {
      logger.debug("[IPC] account-sign-up:", email, "country:", country);
      const result = await accountManager.signUp(email, password, displayName, country);
      return { success: true, data: result };
    } catch (e) {
      return _ipcFail("account-sign-up", e);
    }
  });

  // Sign in existing user
  ipcMain.handle("account-sign-in", async (event, email, password) => {
    try {
      logger.debug("[IPC] account-sign-in:", email);
      const result = await accountManager.signIn(email, password);
      return { success: true, data: result };
    } catch (e) {
      return _ipcFail("account-sign-in", e);
    }
  });

  // Sign out current user
  ipcMain.handle("account-sign-out", async () => {
    try {
      logger.debug("[IPC] account-sign-out");
      await accountManager.signOut();
      return { success: true };
    } catch (e) {
      return _ipcFail("account-sign-out", e);
    }
  });

  // Request password reset
  ipcMain.handle("account-reset-password", async (event, email) => {
    try {
      logger.debug("[IPC] account-reset-password:", email);
      const result = await accountManager.resetPassword(email);
      return { success: result };
    } catch (e) {
      return _ipcFail("account-reset-password", e);
    }
  });

  // Skip login (continue as free tier)
  ipcMain.handle("account-skip-login", async () => {
    try {
      logger.debug("[IPC] account-skip-login");
      return { success: true, tier: "free" };
    } catch (e) {
      return _ipcFail("account-skip-login", e);
    }
  });

  // Resend verification email — routes through the REAL session truth
  // (client.user) and the tested W148 sendMagicLink primitive. The previous
  // body called phantom AccountManager APIs (getCurrentSession() /
  // resendVerificationEmail()) that never existed, so every invocation threw
  // "getCurrentSession is not a function" and the resend door never worked
  // (row 268 / A1 account:signin, 2026-11-22).
  ipcMain.handle("account-resend-verification", async () => {
    try {
      const email = accountManager.client?.user?.email;
      if (!email) {
        return { success: false, error: "Not signed in" };
      }
      return await accountManager.sendMagicLink(email);
    } catch (e) {
      return _ipcFail("account-resend-verification", e);
    }
  });
}

/**
 * U-B1 close account: Supabase edge-function call with the honest
 * deployState envelope (not_deployed / server_error / rejected / network).
 */
function _registerCloseAccountHandler(accountManager) {
  // ── U-B1 (2026-11-10): Close account — ban + full data retention ──────────
  // Boss directive: user closes THEIR account (blocked from signing in again),
  // but ALL data is kept (no table deletes). Calls the `close-account` edge
  // function with the user's own token; the service key lives only on the
  // Supabase edge runtime — never in the app binary.
  // If the function is not deployed (404) or the network fails, we fail SOFT
  // with an honest actionable error instead of a dead end.
  ipcMain.handle("account-close", async () => {
    try {
      logger.debug("[IPC] account-close");
      const token = accountManager.client.accessToken;
      if (!token) {
        return { success: false, error: "not_signed_in", deployState: "not_signed_in" };
      }
      const url = `${accountManager.client.url}/functions/v1/close-account`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let res;
      try {
        res = await globalThis.fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: "{}",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 404) {
        // Edge function not deployed yet — honest fallback, renderer shows mailto.
        return { success: false, error: "not_deployed", deployState: "not_deployed" };
      }
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.ok) {
        return { success: true, data: body };
      }
      return {
        success: false,
        error: body.error || `http_${res.status}`,
        deployState: res.status >= 500 ? "server_error" : "rejected",
      };
    } catch (e) {
      console.error("[IPC] account-close error:", e.message);
      return { success: false, error: e.message, deployState: "network" };
    }
  });
}

/**
 * Read-only account queries; every failure returns its documented soft
 * default (guest status, "free" tier, false, null, pending gate).
 */
function _registerStatusHandlers(accountManager) {
  // Get current account status
  ipcMain.handle("account-get-status", async () => {
    // Safe guest-mode default — returned if accountManager not yet initialised
    // (e.g. renderer fires before initAccountSystem() completes) or if it throws
    const GUEST = { loggedIn: false, email: null, displayName: null, tier: "free", subscription: null };
    try {
      if (!accountManager) return GUEST;
      return accountManager.getStatus();
    } catch (e) {
      console.error("[IPC] account-get-status error:", e.message);
      return GUEST;
    }
  });

  // Get current tier
  ipcMain.handle("account-get-tier", async () => {
    try {
      return accountManager.getTier();
    } catch (e) {
      console.error("[IPC] account-get-tier error:", e.message);
      return "free";
    }
  });

  // Check feature availability
  ipcMain.handle("account-has-feature", async (event, feature) => {
    try {
      return accountManager.hasFeature(feature);
    } catch (e) {
      console.error("[IPC] account-has-feature error:", e.message);
      return false;
    }
  });

  // Check app config from Supabase
  ipcMain.handle("account-check-app-config", async () => {
    try {
      return await accountManager.checkAppConfig();
    } catch (e) {
      return null;
    }
  });

  // ── Activation gate ──────────────────────────────────────────────────────
  ipcMain.handle("account-check-activation", async () => {
    try {
      return await accountManager.checkActivationGate();
    } catch (e) {
      console.error("[IPC] account-check-activation error:", e.message);
      return { status: "pending", reason: null, displayName: null };
    }
  });
}

/**
 * Usage-tracking session lifecycle (start / end / event log).
 */
function _registerUsageHandlers(accountManager) {
  // ── Usage tracking ───────────────────────────────────────────────────────
  ipcMain.handle("account-start-session", async () => {
    try {
      const sessionId = await accountManager.startUsageSession();
      return { sessionId };
    } catch (e) {
      return { sessionId: null };
    }
  });

  ipcMain.handle("account-end-session", async (_, sessionId, stats) => {
    try {
      await accountManager.endUsageSession(sessionId, stats || {});
      return { success: true };
    } catch (e) {
      return { success: false };
    }
  });

  ipcMain.handle("account-log-event", async (_, sessionId, eventType, eventData) => {
    try {
      await accountManager.logUsageEvent(sessionId, eventType, eventData || {});
      return { success: true };
    } catch (e) {
      return { success: false };
    }
  });
}

/**
 * Beta program: signup and feedback both pass the manager's own result
 * envelope through untouched.
 */
function _registerBetaHandlers(accountManager) {
  // Beta signup
  ipcMain.handle("account-sign-up-beta", async (_, email, password, profileData) => {
    try {
      logger.debug("[IPC] account-sign-up-beta:", email);
      const result = await accountManager.signUpBeta(email, password, profileData);
      return result;
    } catch (e) {
      return _ipcFail("account-sign-up-beta", e);
    }
  });

  // Submit beta feedback
  ipcMain.handle("account-submit-feedback", async (_, feedbackData) => {
    try {
      logger.debug("[IPC] account-submit-feedback:", feedbackData?.reportType);
      const result = await accountManager.submitFeedback(feedbackData);
      return result;
    } catch (e) {
      return _ipcFail("account-submit-feedback", e);
    }
  });
}

/**
 * Profile / device writes (Issue #41 edit profile, Migration 006 device row).
 */
function _registerProfileHandlers(accountManager) {
  // ── Edit Profile (Issue #41) ─────────────────────────────────────────────
  // Called via window.YOY.invoke('account:updateProfile', { first_name, last_name, ... })
  ipcMain.handle("account:updateProfile", async (_, updates) => {
    try {
      logger.debug("[IPC] account:updateProfile:", Object.keys(updates || {}).join(", "));
      await accountManager.updateProfile(updates);
      return { success: true };
    } catch (e) {
      return _ipcFail("account:updateProfile", e);
    }
  });

  // account:registerDevice — called on startup to register home machine in Supabase
  // Wires to accountManager.registerDevice() (Migration 006 required)
  ipcMain.handle("account:registerDevice", async () => {
    try {
      await accountManager.registerDevice();
      return { success: true };
    } catch (e) {
      return _ipcFail("account:registerDevice", e);
    }
  });
}

/**
 * Social OAuth sign-in (Google / Apple / Microsoft / Facebook) — ONE
 * registration loop, driven by SOCIAL_PROVIDERS.
 */
function _registerSocialSignInHandlers(accountManager) {
  // ── Social OAuth sign-in (Google / Apple / Microsoft / Facebook) ──────────
  // ONE registration loop, driven by SOCIAL_PROVIDERS, instead of four hand-copied
  // handlers. Adding a provider there wires it here automatically, so a provider can
  // never again exist in the backend while its channel is silently missing.
  //
  // The catch MUST NOT invent a friendlier message. The old Google handler answered
  // "Google sign-in coming soon" for EVERY failure — including "provider not enabled
  // in Supabase", a dead network, and a 3-minute timeout. The user got a dead button
  // and a lie. Always surface the real reason.
  for (const provider of SOCIAL_PROVIDERS) {
    const method = "signInWith" + provider.charAt(0).toUpperCase() + provider.slice(1);
    ipcMain.handle(`account-${provider}-sign-in`, async () => {
      try {
        const result = await accountManager[method]();
        return (
          result || {
            success: false,
            error: `${provider} sign-in returned no result — please try again.`,
          }
        );
      } catch (e) {
        console.error(`[IPC] account-${provider}-sign-in error:`, e.message);
        return { success: false, error: e.message || `${provider} sign-in failed` };
      }
    });
  }
}

/**
 * Email one-time link (W148) — payload objects, not positional strings.
 */
function _registerMagicLinkHandlers(accountManager) {
  // ── Email one-time link (W148) — the route the signup offer advertises ────
  // Payload objects, not positional strings: the renderer sends {email} and
  // {email, code}, and a future field can be added without a second channel.
  // The catch MUST NOT invent a friendlier sentence — AccountManager already
  // carries the client's real reason (rate limit, bad address, network...).
  ipcMain.handle("account-send-magic-link", async (_event, payload) => {
    try {
      const input = payload && typeof payload === "object" ? payload : { email: payload };
      const result = await accountManager.sendMagicLink(input.email, {
        source: input.source || "desktop",
        redirectTo: input.redirectTo,
      });
      return { success: true, data: result };
    } catch (e) {
      console.error("[IPC] account-send-magic-link error:", e.message);
      return { success: false, error: e.message || "Couldn't send the sign-in link." };
    }
  });

  ipcMain.handle("account-verify-magic-link", async (_event, payload) => {
    try {
      const input = payload && typeof payload === "object" ? payload : {};
      const result = await accountManager.verifyMagicLink(input.email, input.code, {
        type: input.type === "email" ? "email" : "magiclink",
      });
      return { success: true, data: result };
    } catch (e) {
      console.error("[IPC] account-verify-magic-link error:", e.message);
      return { success: false, error: e.message || "Couldn't complete email sign-in." };
    }
  });
}

/**
 * Register all account-related IPC handlers
 * @param {AccountManager} accountManager - Instance of AccountManager
 */
function registerAccountHandlers(accountManager) {
  _registerAuthHandlers(accountManager);
  _registerCloseAccountHandler(accountManager);
  _registerStatusHandlers(accountManager);
  _registerUsageHandlers(accountManager);
  _registerBetaHandlers(accountManager);
  _registerProfileHandlers(accountManager);
  _registerSocialSignInHandlers(accountManager);
  _registerMagicLinkHandlers(accountManager);
  logger.debug("[Account] IPC handlers registered");
}

module.exports = { registerAccountHandlers };
