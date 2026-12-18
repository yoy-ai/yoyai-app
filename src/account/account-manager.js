/**
 * YOY Account Manager
 * Handles login/register, session persistence, tier checking, profile sync
 */
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write.js");
const { SupabaseClient } = require("./supabase-client");
const { applyAccountUsageMethods } = require("./account-manager-usage");

// ONE owner for every fire-and-forget rejection: bounded 200-char trail, never throws.
function noteSwallowed(site, e) {
  const msg = e && e.message ? e.message : String(e);
  logger.debug("[Account] swallowed " + site + ": " + msg.slice(0, 200));
}

/**
 * ONE owner for the hand-copied `[catch]` debug trail (17 copies collapsed here).
 * Same semantics as before: gated on global.YOY_DEBUG, bounded trail, never throws.
 */
function noteCaught(e) {
  if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
}

/**
 * ONE owner for the "this teardown step must not fail the release" shape: run it,
 * trail the error if it throws, never propagate. Collapses 11 hand-copied try/catch
 * blocks that each carried an identical noteCaught body.
 */
function quiet(fn) {
  try {
    return fn();
  } catch (e) {
    noteCaught(e);
    return undefined;
  }
}

// [W1110-A25] Social sign-in loopback flow — exactly one owner, settle-once teardown.
// The loopback http server is created inside _signInWithProvider and never exported, so
// the only reference that keeps it (and its `request` closure) reachable is this slot.
let _activeSocialFlow = null;

// Idempotent: safe from the success path, the provider-error path, the timeout path, the
// openExternal-throw path AND from a superseding attempt. Clears the 3-minute timer,
// rejects anything still waiting, detaches the request handler, destroys keep-alive
// sockets, then closes the server — once. Second and later calls are no-ops.
function _releaseSocialFlow(flow, reason) {
  if (!flow || flow.settled === true) return false;
  flow.settled = true;
  if (_activeSocialFlow === flow) _activeSocialFlow = null;

  if (flow.timer) {
    quiet(() => clearTimeout(flow.timer));
    flow.timer = null;
  }

  // Answer the abandoned caller instead of letting it hang for the full 3 minutes. Its
  // rejection is already handled by the `.catch(() => {})` attached in the flow, so this
  // can never surface as an unhandled rejection.
  if (typeof flow.rejectPending === "function") {
    const rejectPending = flow.rejectPending;
    flow.rejectPending = null;
    quiet(() =>
      rejectPending(
        new Error(
          reason === "superseded"
            ? "Sign-in superseded by a newer attempt — the earlier browser tab can be closed."
            : "Sign-in cancelled.",
        ),
      ),
    );
  }

  const server = flow.server;
  flow.server = null;
  if (server) {
    // Private to this flow (created a few lines above, never handed out), so blanket
    // removal is safe here — unlike the shared-emitter cases where removeAllListeners
    // would steal a legitimate listener. This is what stops the listening socket from
    // retaining the `request` closure.
    for (const ev of ["request", "connection", "error"]) quiet(() => server.removeAllListeners(ev));
    // A browser tab can hold a keep-alive socket open, which keeps the server object (and
    // this whole closure graph) alive after close(). Drop those sockets first.
    quiet(() => typeof server.closeAllConnections === "function" && server.closeAllConnections());
    // One swallow handler for the teardown window only: a late 'error' arriving on a
    // zero-listener server is an uncaught exception in the main process.
    quiet(() => server.on("error", () => {}));
    quiet(() => server.close());
  }
  return true;
}

class AccountManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.sessionPath = getPath("sessionFile", dataDir);
    this.client = new SupabaseClient(
      "https://yinasmcktrvvwlehbhzv.supabase.co",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlpbmFzbWNrdHJ2dndsZWhiaHp2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI4MTg3MzMsImV4cCI6MjA4ODM5NDczM30.V796Jaio14UvVch6ACoMsyhJL6nE7Gv8tKRhL9rOfRg",
    );
    this.profile = null;
    this.subscription = null;
    this.foundingMember = null;
    this.isLoggedIn = false;
  }

  // Initialize — restore session from disk
  // Design contract: sign-in is required ONCE (first registration) and on explicit sign-out only.
  // On every restart/reboot the session is restored automatically from session.json.
  async initialize() {
    // [TAIL-001] Timer id for the 3s startup race guard, captured so it can be
    // cleared once the race settles. An uncleared timer keeps the Node event
    // loop alive for 3s after a successful getUser() (open handle / vitest hang).
    let startupTimer = null;
    try {
      if (fs.existsSync(this.sessionPath)) {
        let saved = null;
        try {
          saved = JSON.parse(fs.readFileSync(this.sessionPath, "utf8"));
        } catch (parseErr) {
          // Self-heal: a truncated/corrupt session.json used to throw here, get swallowed by the
          // outer catch (logged as "No saved session") and stay on disk forever -> the user was
          // permanently signed out on every startup until the file was deleted by hand.
          const badPath = this.sessionPath + ".corrupt-" + Date.now();
          try {
            fs.renameSync(this.sessionPath, badPath);
            logger.debug("[Account] Corrupt session file quarantined: " + parseErr.message + " -> " + badPath);
          } catch (quarantineErr) {
            // The self-heal itself failed: the corrupt file is still in place and
            // will fail the next parse too — report that, never claim success.
            logger.debug("[Account] Quarantine rename failed, corrupt session left in place:", quarantineErr.message);
          }
        }
        if (!saved) {
          return { loggedIn: false };
        }
        this.client.fromJSON(saved);

        // --- Step 1: Try online verification (3s timeout for fast startup) ---
        let user = null;
        let networkError = false;
        try {
          const userPromise = this.client.getUser();
          const timeout = new Promise((_, rej) => {
            startupTimer = setTimeout(() => rej(new Error("timeout")), 3000);
          });
          user = await Promise.race([userPromise, timeout]);
        } catch (e) {
          networkError = true; // Network down or timeout — do NOT force re-login
          logger.debug("[Account] Network check failed on startup (offline?):", e.message);
        }

        if (user) {
          this.isLoggedIn = true;
          await this.loadProfile();
          await this.loadSubscription();
          await this.loadFoundingMember();
          logger.debug("[Account] Session restored for:", user.email);
          // Proactive refresh: if access token will expire within 10 min, refresh now
          try {
            await this.client.refreshSession();
            this.saveSession();
          } catch (_) {
            noteCaught(_);
          }
          const activation = await this.checkActivationGate();
          return { loggedIn: true, user, profile: this.profile, activation };
        }

        // --- Step 2: Token may have expired — try refresh ---
        if (!networkError) {
          try {
            await this.client.refreshSession();
            this.isLoggedIn = true;
            await this.loadProfile();
            await this.loadSubscription();
            await this.loadFoundingMember();
            this.saveSession();
            logger.debug("[Account] Session refreshed successfully");
            const activation = await this.checkActivationGate();
            return { loggedIn: true, user: this.client.user, profile: this.profile, activation };
          } catch (e) {
            logger.debug("[Account] Session refresh failed — credentials revoked, need re-login");
            // Auth error (bad refresh token) — safe to clear and force re-login
            return { loggedIn: false };
          }
        }

        // --- Step 3: Offline fallback — trust local session ---
        // Network was unavailable at startup (e.g. PC auto-launch before internet is up).
        // We have a saved session with a user object — trust it and continue.
        // Profile/subscription load skipped until online (non-blocking).
        if (this.client.user?.id) {
          this.isLoggedIn = true;
          logger.debug("[Account] Offline startup — trusting local session for:", this.client.user.email);
          this.loadProfile().catch((e) => noteSwallowed("offline-startup loadProfile", e));
          this.loadSubscription().catch((e) => noteSwallowed("offline-startup loadSubscription", e));
          this.loadFoundingMember().catch((e) => noteSwallowed("offline-startup loadFoundingMember", e));
          return { loggedIn: true, user: this.client.user, profile: null, activation: null, offline: true };
        }
      }
    } catch (e) {
      logger.debug("[Account] No saved session:", e.message);
    } finally {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
    }
    return { loggedIn: false };
  }

  // ONE owner of the appVersion lookup (3 hand-copied blocks); "unknown" when electron absent.
  _appVersion() {
    try {
      return require("electron").app.getVersion();
    } catch (e) {
      noteSwallowed("appVersion lookup", e);
      return "unknown";
    }
  }

  // Sign up
  async signUp(email, password, displayName, country) {
    const result = await this.client.signUp(email, password, displayName);
    if (this.client.accessToken) {
      this.isLoggedIn = true;
      this.saveSession();
      await this.loadProfile();
      // Save country to profile if provided
      if (country) {
        try {
          await this.updateProfile({ country });
        } catch (e) {
          logger.debug("[Account] Country save error (non-critical):", e.message);
        }
      }
    }
    return result;
  }

  // ONE owner of the post-auth sync (4 hand-copied blocks): 3 surfaces + non-blocking prefill.
  async _syncAfterAuth() {
    await this._flushPendingConsent();
    await this.loadProfile();
    await this.loadSubscription();
    await this.loadFoundingMember();
    this.prefillPersonalityFromProfile().catch((e) => noteSwallowed("post-auth personality prefill", e));
  }

  // A1 gdpr-consent-pending-verify (2026-11-23): the only writer of gdpr_consent is the signup upsert, which
  // requires a session. Email-confirm mode creates the user first and the session later, so the tick is parked in
  // user_metadata at signup and has to be flushed on the first session. Deliberately NOT bootstrapProfileIfMissing():
  // that one upserts tier:"free" and would downgrade a beta account to free. This writes consent columns only.
  async _flushPendingConsent() {
    const userId = this.client.user?.id;
    const meta = this.client.user?.user_metadata || {};
    if (!userId) return false;
    const consentPending = meta.gdpr_consent === true && this.profile?.gdpr_consent !== true;
    // A beta signup that went through email-confirm never ran its profile upsert; the whole
    // beta row is parked in user_metadata (see _signupMeta). Replay it here with the profile facts
    // plus is_beta — the flag is what marks a beta member, NOT the tier column.
    // [2026-12-08 11:38 Brian, measured on the live project] user_profiles.tier has a CHECK constraint
    // (tier_check) that REJECTS "beta": a POST with tier:"beta" answers 400 "violates check constraint
    // ...user_profiles_tier_check", while free / pro / ultimate are accepted. Until this fix the replay
    // below always failed on that constraint, the error was swallowed as non-critical, and every
    // email-confirm signup stayed on the bootstrap row: tier free, is_beta false, names/city/country
    // null and activation_status "pending" (round-6 E2E, support+test6@). tier:"beta" also maps to pro
    // in getTier()/resolveTier, so it would have granted paid features for free had the DB accepted it.
    // Paid tier stays whatever the row has (default free); a future subscription is the only thing
    // that should raise it. NEVER bootstrapProfileIfMissing(): it would drop the beta facts.
    const betaPending = meta.is_beta_signup === true && this.profile?.is_beta !== true;
    if (!consentPending && !betaPending) return false;
    try {
      if (betaPending) {
        const nowIso = new Date().toISOString();
        await this.client.upsert("user_profiles", {
          id: userId,
          display_name: meta.full_name || [meta.first_name, meta.last_name].filter(Boolean).join(" ").trim(),
          first_name: meta.first_name || "",
          last_name: meta.last_name || "",
          phone: meta.phone || "",
          city: meta.city || "",
          state: meta.state || "",
          country: meta.country || "",
          is_beta: true,
          beta_joined_at: meta.beta_joined_at || nowIso,
          beta_referral_source: meta.beta_referral_source || "",
          email_consent: meta.email_consent === true,
          gdpr_consent: meta.gdpr_consent === true,
          gdpr_consent_at: meta.gdpr_consent_at || (meta.gdpr_consent === true ? nowIso : null),
          activation_status: "active",
          activated_at: nowIso,
          activated_by: "auto",
          last_seen_at: nowIso,
          app_version: this._appVersion(),
        });
        return true;
      }
      await this.client.upsert("user_profiles", {
        id: userId,
        gdpr_consent: true,
        gdpr_consent_at: meta.gdpr_consent_at || new Date().toISOString(),
        ...(meta.email_consent === true ? { email_consent: true } : {}),
      });
      return true;
    } catch (e) {
      logger.debug("[Account] Pending signup flush failed (non-critical):", e.message);
      return false;
    }
  }

  // Sign in
  async signIn(email, password) {
    const result = await this.client.signIn(email, password);
    this.isLoggedIn = true;
    this.saveSession();
    await this._syncAfterAuth();
    // Update last_seen_at on sign-in
    const userId = this.client.user?.id;
    if (userId) {
      const appVersion = this._appVersion();
      this.client
        .updateUserProfile(userId, { last_seen_at: new Date().toISOString(), app_version: appVersion })
        .catch((e) => noteSwallowed("signIn last_seen_at", e));
    }
    const activation = await this.checkActivationGate();
    return { user: this.client.user, profile: this.profile, subscription: this.subscription, activation };
  }

  // Sign in with Google (OAuth PKCE via Supabase)
  // Desktop flow: loopback server → system browser → catch ?code= → exchange.
  // Delegates to the shared provider flow so all social providers ride ONE code path
  // (a fix in that path fixes every provider at once). W123 removed the 60-line copy.
  async signInWithGoogle() {
    return this._signInWithProvider("google");
  }

  // Sign in with Apple (OAuth PKCE via Supabase) — same desktop loopback flow as Google.
  async signInWithApple() {
    return this._signInWithProvider("apple");
  }

  // Sign in with Microsoft (OAuth PKCE via Supabase)
  async signInWithMicrosoft() {
    return this._signInWithProvider("microsoft");
  }

  // Sign in with Facebook (OAuth PKCE via Supabase)
  async signInWithFacebook() {
    return this._signInWithProvider("facebook");
  }

  // ── Email one-time link (magic link / typed code) — Bible §3 ───────────────
  // The signup offer has always told users "go to the Account tab, we'll email
  // you a one-time link". Until W148 that sentence was false at every layer:
  // SupabaseClient.sendMagicLink()/verifyOtp() were implemented and tested but
  // had ZERO production callers, and no IPC channel existed. W148 gives the
  // offer a real door instead of a polite dead end.
  //
  // Both methods surface the client's own reason (invalid_email / rate_limited /
  // network / send_failed / verify_failed) instead of a generic "failed" — the
  // renderer shows it verbatim, so the user always knows what to do next.
  async sendMagicLink(email, opts = {}) {
    const res = await this.client.sendMagicLink(email, opts);
    if (!res || res.ok !== true) {
      const err = new Error(res?.message || "Couldn't send the sign-in link — please try again.");
      err.code = res?.error || "send_failed";
      err.retryable = res && res.retryable === true;
      if (res && Number.isFinite(res.retryAfterMs)) err.retryAfterMs = res.retryAfterMs;
      throw err;
    }
    return { email: res.email };
  }

  // Adopt the session produced by verifyOtp() exactly like a password sign-in
  // does: same token fields, same profile/subscription load, same activation
  // gate. Skipping any of these leaves the UI looking signed-in while every
  // downstream call runs as anon.
  async verifyMagicLink(email, code, opts = {}) {
    const res = await this.client.verifyOtp(email, code, opts);
    if (!res || res.ok !== true) {
      const err = new Error(res?.message || "That link or code didn't work — request a fresh one.");
      err.code = res?.error || "verify_failed";
      err.retryable = res && res.retryable === true;
      throw err;
    }
    this.isLoggedIn = true;
    this.saveSession();
    await this._syncAfterAuth();
    const activation = await this.checkActivationGate();
    return {
      user: this.client.user,
      profile: this.profile,
      subscription: this.subscription,
      activation,
    };
  }

  // Generic social OAuth sign-in (Apple / Microsoft / others) — mirrors signInWithGoogle's
  // desktop loopback + PKCE flow. Provider must be enabled in the Supabase dashboard.
  async _signInWithProvider(provider) {
    // Validate BEFORE binding a port: an unknown provider must not cost a socket.
    if (!Array.isArray(SOCIAL_PROVIDERS) || !SOCIAL_PROVIDERS.includes(provider)) {
      throw new Error(`${provider} is not a supported sign-in provider`);
    }

    const http = require("http");
    const { shell } = require("electron");

    // [W1110-A25] Settle-once BEFORE binding a new port. Two clicks in a row (or a retry
    // while the browser tab is still open) used to leave the FIRST loopback server
    // listening forever with its `request` closure, plus a live 3-minute timer — and the
    // caller never learned, because the abandoned promise's rejection is swallowed below.
    _releaseSocialFlow(_activeSocialFlow, "superseded");

    const flow = { server: null, timer: null, rejectPending: null, settled: false };
    _activeSocialFlow = flow;

    let codePromise = null;

    // Everything from the port bind onwards sits inside ONE try/finally, so a failure at
    // ANY step releases the loopback server. Before this, createOAuthFlow ran outside the
    // try — a throw there leaked a listening socket on every attempt.
    try {
      const server = http.createServer();
      flow.server = server;
      const port = await new Promise((resolve, reject) => {
        const onBindError = (err) => reject(err);
        server.once("error", onBindError);
        server.listen(0, "127.0.0.1", () => {
          // Bind succeeded — the one-shot rejection hook has done its job; leaving it
          // attached means a later server error would be answered by a settled promise
          // (a silent no-op) instead of being reported.
          quiet(() => server.removeListener("error", onBindError));
          resolve(server.address().port);
        });
      });
      // A superseding attempt may have landed while the port was binding. Do not go on to
      // open a browser tab for a flow that already lost its ownership.
      if (flow.settled === true) throw new Error("Sign-in cancelled.");
      const redirectTo = `http://127.0.0.1:${port}/callback`;

      const { url, verifier } = this.client.createOAuthFlow(provider, redirectTo);

      codePromise = new Promise((resolve, reject) => {
        flow.rejectPending = reject;
        flow.timer = setTimeout(() => reject(new Error("Sign-in timed out (3 minutes). Please try again.")), 180000);
        // Desktop app: a pending sign-in must never be the reason the process stays alive.
        if (typeof flow.timer.unref === "function") flow.timer.unref();

        const onRequest = (req, res) => {
          let u = null;
          try {
            u = new URL(req.url, redirectTo);
          } catch (_) {
            // A malformed request target used to throw straight out of an event handler,
            // i.e. an uncaught exception in the main process. Answer 400 and move on.
            quiet(() => res.writeHead(400).end());
            return;
          }
          if (u.pathname !== "/callback") {
            res.writeHead(404).end();
            return;
          }
          const err = u.searchParams.get("error_description") || u.searchParams.get("error");
          const code = u.searchParams.get("code");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            err
              ? "<html><body style='font-family:sans-serif;text-align:center;padding:60px'><h2>Sign-in failed</h2><p>You can close this tab.</p></body></html>"
              : "<html><body style='font-family:sans-serif;text-align:center;padding:60px'><h2>\u2705 Signed in to YOY</h2><p>You can close this tab and return to the app.</p></body></html>",
          );
          if (flow.timer) {
            clearTimeout(flow.timer);
            flow.timer = null;
          }
          if (err) reject(new Error(err));
          else if (code) resolve(code);
          else reject(new Error("No authorization code returned"));
        };
        flow.onRequest = onRequest;
        server.on("request", onRequest);
      });

      // A rejection nobody awaits is a process-level crash in the main process. When
      // shell.openExternal fails we leave this promise behind, so it must already be
      // handled. Awaiting it below still works: each consumer handles it separately.
      codePromise.catch((e) => noteSwallowed("social auth-code abandoned", e));

      await shell.openExternal(url);
      const code = await codePromise;
      await this.client.exchangeCodeForSession(code, verifier);
      this.isLoggedIn = true;
      this.saveSession();
      await this._syncAfterAuth();
      this.bootstrapProfileIfMissing().catch((e) => noteSwallowed("social bootstrapProfileIfMissing", e));
      return {
        success: true,
        user: this.client.user,
        profile: this.profile,
        subscription: this.subscription,
        activation: await this.checkActivationGate(),
      };
    } finally {
      // ONE settle point: success, provider error, timeout, openExternal throw and
      // supersede all funnel through here — timer cleared, listeners detached, sockets
      // destroyed, server closed exactly once.
      _releaseSocialFlow(flow, "settled");
    }
  }

  // Create a user_profiles row on first OAuth sign-in (no-op if it already exists)
  async bootstrapProfileIfMissing() {
    const userId = this.client.user?.id;
    if (!userId || this.profile) return;
    const email = this.client.user?.email || "";
    const meta = this.client.user?.user_metadata || {};
    try {
      // A1 gdpr-consent-pending-verify (2026-11-23): the consent the user gave at signup was stored in
      // user_metadata because no session existed to upsert a profile with. Persist it here on first
      // successful post-verification sign-in, so a pending-confirm signup no longer loses its consent.
      const _consentFromSignup =
        meta.gdpr_consent === true
          ? {
              gdpr_consent: true,
              gdpr_consent_at: meta.gdpr_consent_at || new Date().toISOString(),
            }
          : {};
      await this.client.upsert("user_profiles", {
        id: userId,
        email,
        display_name: meta.full_name || meta.name || email.split("@")[0],
        avatar_url: meta.avatar_url || null,
        tier: "free",
        created_at: new Date().toISOString(),
        ...(meta.email_consent === true ? { email_consent: true } : {}),
        ..._consentFromSignup,
      });
      await this.loadProfile();
    } catch (e) {
      logger.debug("[Account] Profile bootstrap skipped:", e.message);
    }
  }

  // Sign out
  async signOut() {
    await this.client.signOut();
    this.isLoggedIn = false;
    this.profile = null;
    this.subscription = null;
    try {
      fs.unlinkSync(this.sessionPath);
    } catch (e) {
      noteCaught(e);
    }
  }

  // Password reset
  async resetPassword(email) {
    return this.client.resetPassword(email);
  }

  // Load user profile from Supabase
  async loadProfile() {
    if (!this.client.user) return null;
    try {
      const profiles = await this.client.query("user_profiles", {
        filter: `id=eq.${this.client.user.id}`,
        single: true,
      });
      this.profile = profiles;
      return this.profile;
    } catch (e) {
      logger.debug("[Account] Profile load error:", e.message);
      return null;
    }
  }

  // Load subscription
  async loadSubscription() {
    if (!this.client.user) return null;
    try {
      const subs = await this.client.query("subscriptions", {
        filter: `user_id=eq.${this.client.user.id}&status=in.(active,trialing)`,
        limit: 1,
      });
      this.subscription = subs?.[0] || null;
      return this.subscription;
    } catch (e) {
      logger.debug("[Account] Subscription load error:", e.message);
      return null;
    }
  }

  // Load founding-member badge — server issues the number (cap 100k).
  // Claim is idempotent: re-claim returns the SAME number, never a new one.
  async loadFoundingMember() {
    if (!this.client?.user) return null;
    try {
      const claim = await this.client.rpc("claim_founding_member", {
        p_email: this.client.user.email || null,
      });
      if (claim?.data?.ok) {
        this.foundingMember = {
          memberNumber: claim.data.member_number,
          badgeSlug: claim.data.badge_slug,
          tier: claim.data.tier,
          alreadyMember: !!claim.data.already_member,
        };
      } else {
        this.foundingMember = null;
      }
      return this.foundingMember;
    } catch (e) {
      logger.debug("[Account] Founding member load error:", e.message);
      return null;
    }
  }

  // Get current tier (beta treated as pro)
  getTier() {
    // W161 (Boss 2026-10-31): HQ fleet is ALWAYS Pro — HQ agents must never
    // be metered as free users by the Deep Task quota or any capability gate.
    // Env-driven (YOY_BUILD_CONFIG set only in HQ builds): standard product
    // behaviour is byte-identical when the env is absent.
    if (process.env.YOY_BUILD_CONFIG) return "pro";
    if (!this.isLoggedIn) return "free";
    const t = this.subscription?.tier || this.profile?.tier || "free";
    return t === "beta" ? "pro" : t;
  }

  // Beta signup — creates auth user + upserts profile with beta fields
  async signUpBeta(email, password, profileData) {
    try {
      // A1 gdpr-consent-pending-verify (2026-11-23): consent must be captured with the signup REQUEST,
      // not with the signup RESPONSE. When Supabase is in email-confirm mode it returns no session, so
      // this.client.accessToken is empty, the upsert below is skipped, and the tick the user gave on
      // #acc-su-gdpr used to be silently dropped forever. user_metadata is written at user creation and
      // is readable after verification, so the post-verify bootstrap can persist it.
      const _signupMeta = {
        is_beta_signup: true,
        gdpr_consent: !!profileData.gdprConsent,
        gdpr_consent_at: profileData.gdprConsent ? new Date().toISOString() : null,
        email_consent: !!profileData.emailConsent,
        // A1 acc-signup-consent-write-requires-session (2026-11-23 23:45 follow-up): email-confirm
        // mode skips the beta upsert below entirely, so park the WHOLE beta profile in
        // user_metadata for the post-verify flush. Without this, tier=beta / is_beta / names /
        // phone / city / state / country / referral are silently dropped for every email-confirm
        // beta signup — consent was only the symptom that got noticed.
        first_name: profileData.firstName || "",
        last_name: profileData.lastName || "",
        phone: profileData.phone || "",
        city: profileData.city || "",
        state: profileData.state || "",
        country: profileData.country || "",
        beta_referral_source: profileData.referralSource || "",
        beta_joined_at: new Date().toISOString(),
      };
      const result = await this.client.signUp(
        email,
        password,
        profileData.firstName + " " + profileData.lastName,
        _signupMeta,
      );
      // [2026-11-23 12:30 A1 signup-duplicate-email, measured FAIL at 05:29 on inst-a1-dup@9373]
      // Supabase's /auth/v1/signup deliberately obfuscates an EXISTING address (account-enumeration protection):
      // it answers 200 with a user whose `identities` array is empty and no session. We used to read that as success and
      // told the user to check an inbox that will never receive anything. `identities.length === 0` is the documented
      // "already registered" signal, so decide on it before the session branch below and before any profile upsert.
      // [2026-12-08 02:05 Brian, measured on the live project] The real client THROWS "An account
      // with this email already exists" on a duplicate, and a duplicate signup never produces a
      // session, so `this.client.user` is always null here. Reading only `client.user` made this
      // guard unreachable. Decide on the RETURNED body as well (flat shape, as returned by REST).
      const _signupReturned = result && typeof result === "object" ? result : null;
      const _signupIdentities = _signupReturned
        ? _signupReturned.user
          ? _signupReturned.user.identities
          : _signupReturned.identities
        : undefined;
      const _signupUser = this.client.user;
      const _signupIsDuplicate =
        (Array.isArray(_signupIdentities) && _signupIdentities.length === 0) ||
        (_signupUser && Array.isArray(_signupUser.identities) && _signupUser.identities.length === 0);
      if (_signupIsDuplicate) {
        return {
          success: false,
          code: "EMAIL_TAKEN",
          error: "An account already exists for this email. Sign in instead.",
        };
      }
      // A1 gdpr-consent-nosession (2026-11-23 23:35): a signup that produced NO session is not a success we can
      // act on. Before this, the function fell through to `return { success: true, user }` while the upsert below
      // was skipped, so the caller got success with nothing persisted and no way to tell "confirm your email" from
      // "you are signed in". Answer honestly: success:false + an explicit code, and let the caller route to the
      // verify-email page. The consent ticked at signup is already parked in user_metadata (see _signupMeta) and
      // is flushed by _flushPendingConsent() on the first session.
      if (!this.client.accessToken) {
        return {
          success: false,
          code: "EMAIL_CONFIRM_REQUIRED",
          needsEmailConfirm: true,
          user: this.client.user,
          error: "Confirm your email address to activate this account.",
        };
      }
      if (this.client.accessToken) {
        this.isLoggedIn = true;
        this.saveSession();
        // Upsert user_profiles with beta fields
        const userId = this.client.user?.id;
        if (userId) {
          try {
            const appVersion = this._appVersion();
            await this.client.upsert("user_profiles", {
              id: userId,
              display_name: (profileData.firstName + " " + profileData.lastName).trim(),
              first_name: profileData.firstName || "",
              last_name: profileData.lastName || "",
              phone: profileData.phone || "",
              city: profileData.city || "",
              state: profileData.state || "",
              country: profileData.country || "",
              is_beta: true,
              beta_joined_at: new Date().toISOString(),
              beta_referral_source: profileData.referralSource || "",
              email_consent: !!profileData.emailConsent,
              gdpr_consent: !!profileData.gdprConsent,
              gdpr_consent_at: profileData.gdprConsent ? new Date().toISOString() : null,
              // Auto-activate beta signups immediately
              activation_status: "active",
              activated_at: new Date().toISOString(),
              activated_by: "auto",
              last_seen_at: new Date().toISOString(),
              app_version: appVersion,
            });
            // The row just landed inside THIS call — mark the cache so _flushPendingConsent()
            // (invoked by _syncAfterAuth below, before loadProfile) does not replay it.
            this.profile = Object.assign({}, this.profile, {
              is_beta: true,
              gdpr_consent: !!profileData.gdprConsent,
            });
          } catch (e) {
            logger.debug("[Account] Beta profile upsert error (non-critical):", e.message);
          }
        }
        await this._syncAfterAuth();
      }
      return { success: true, user: this.client.user };
    } catch (e) {
      // [2026-12-08 02:20 Brian] The client throws the EMAIL_TAKEN sentinel for a duplicate address.
      // Without the code the renderer cannot tell a duplicate from a retryable failure, so the user
      // got a generic error instead of being routed to sign in.
      if (e && (e.code === "EMAIL_TAKEN" || e.message === "EMAIL_TAKEN")) {
        return {
          success: false,
          code: "EMAIL_TAKEN",
          error: "An account already exists for this email. Sign in instead.",
        };
      }
      console.error("[Account] signUpBeta error:", e.message);
      return { success: false, error: e.message };
    }
  }

  // Submit beta feedback — inserts to beta_reports table
  async submitFeedback(feedbackData) {
    try {
      const appVersion = this._appVersion();
      const result = await this.client.insert("beta_reports", {
        user_id: this.client.user?.id || null,
        user_email: this.client.user?.email || feedbackData.email || null,
        report_type: feedbackData.reportType || "feedback",
        title: feedbackData.title || "Untitled",
        description: feedbackData.description || "",
        app_version: appVersion,
        platform: "desktop",
      });
      return { success: true, reportId: result?.id || null };
    } catch (e) {
      console.error("[Account] submitFeedback error:", e.message);
      return { success: false, error: e.message };
    }
  }

  // Check app config from Supabase — silent fail if table doesn't exist
  async checkAppConfig() {
    try {
      const rows = await this.client.query("app_config", {
        filter: "key=eq.app_version",
        limit: 1,
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (row?.value) return { latestVersion: row.value };
      return null;
    } catch (e) {
      return null; // Silent fail
    }
  }

  // Auto-prefill personality fields from Supabase profile
  async prefillPersonalityFromProfile() {
    try {
      if (!this.profile) return;
      const personalityPath = require("path").join(this.dataDir, "personality.json");
      let personality = {};
      if (require("fs").existsSync(personalityPath)) {
        try {
          personality = JSON.parse(require("fs").readFileSync(personalityPath, "utf8"));
        } catch (e) {
          noteCaught(e);
        }
      }
      let changed = false;
      if (!personality.userName && this.profile.display_name) {
        personality.userName = this.profile.display_name;
        changed = true;
      }
      if (!personality.userCountry && this.profile.country) {
        personality.userCountry = this.profile.country;
        changed = true;
      }
      if (!personality.userSuburb && (this.profile.city || this.profile.suburb)) {
        personality.userSuburb = this.profile.city || this.profile.suburb;
        changed = true;
      }
      if (changed) {
        // AME I6 2026-10-28: atomic temp-file + rename. The loader above swallows a JSON
        // parse error and falls back to `{}`, so a crash/full-disk mid-write used to leave a
        // truncated personality.json that was then silently overwritten with ONLY the three
        // prefill fields — losing every other user preference. Rename is atomic on NTFS/POSIX.
        writeFileAtomicSync(personalityPath, JSON.stringify(personality, null, 2));
        logger.debug("[Account] Personality prefilled from profile");
      }
    } catch (e) {
      logger.debug("[Account] prefillPersonalityFromProfile error (non-critical):", e.message);
    }
  }

  // Check if feature is available for current tier
  hasFeature(feature) {
    const tier = this.getTier();
    const FEATURES = {
      free: ["basic_chat", "basic_memory", "basic_tools", "semantic_search", "3_projects", "5_skills"],
      pro: [
        "basic_chat",
        "basic_memory",
        "basic_tools",
        "semantic_search",
        "10_projects",
        "15_skills",
        "cloud_sync",
        "analytics",
        "advanced_memory",
        "weekly_consolidation",
      ],
      ultimate: [
        "basic_chat",
        "basic_memory",
        "basic_tools",
        "semantic_search",
        "unlimited_projects",
        "unlimited_skills",
        "cloud_sync",
        "analytics",
        "advanced_memory",
        "weekly_consolidation",
        "external_learning",
        "deep_consolidation",
        "priority_support",
      ],
    };
    return (FEATURES[tier] || FEATURES.free).includes(feature);
  }

  // Update profile
  async updateProfile(updates) {
    if (!this.client.user) throw new Error("Not logged in");
    const boundedUpdates = { ...updates };
    if (Object.prototype.hasOwnProperty.call(boundedUpdates, "display_name")) {
      boundedUpdates.display_name = Array.from(String(boundedUpdates.display_name || ""))
        .slice(0, 100)
        .join("");
    }
    const result = await this.client.update("user_profiles", boundedUpdates, `id=eq.${this.client.user.id}`);
    this.profile = { ...this.profile, ...boundedUpdates };
    return result;
  }
}

// [AME C644] apply carved usage/activation/session-persistence family (byte-verbatim, account-manager-usage.js)
applyAccountUsageMethods(AccountManager);

// W123 — the single source of truth for which social providers the app offers.
// NOTE: each provider must ALSO be enabled in the Supabase dashboard (Auth → Providers).
// If it is not enabled, sign-in fails with the provider's own error (never a fake
// "coming soon") so the user learns what is actually wrong.
const SOCIAL_PROVIDERS = Object.freeze(["google", "apple", "microsoft", "facebook"]);

module.exports = { AccountManager, SOCIAL_PROVIDERS };
