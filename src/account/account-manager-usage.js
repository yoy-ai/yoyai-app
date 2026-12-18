// [AME C644] account usage/activation/session-persistence family — extracted byte-verbatim
// from account-manager.js L634-L811 (7 methods). Applied onto AccountManager.prototype
// via Object.assign (u225 mixin pattern, zero circular require).
// logger required directly (same dir-depth as account-manager.js); atomic writes go
// through the writeFileAtomicSync() owner, so this file requires no fs/path of its own.
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write.js");

// Single owner for the "non-critical" catch trail + appVersion lookup (was 6 drifting copies).
// Bounded, unconditional-first: a debug-gated trail is a swallow, so the first hit
// per label always records and repeats are capped (same shape as swallowed()).
const _ncSeen = new Map();
const nonCritical = (label, err) => {
  const n = (_ncSeen.get(label) || 0) + 1;
  _ncSeen.set(label, n);
  if (n === 1) logger.warn(`[Account] ${label} (non-critical):`, (err && err.message) || err);
  else if (n === 10) logger.warn(`[Account] ${label}: further errors suppressed`);
};
function getAppVersion() {
  try {
    return require("electron").app.getVersion();
  } catch (err) {
    nonCritical("appVersion lookup failed", err);
    return "unknown";
  }
}

// Every method below references only `this.*` fields (client/profile/subscription/
// isLoggedIn/sessionPath/getTier) — identical behaviour once mixed in.
class AccountUsageMethods {
  // Register (or update) this machine as the user's home machine in sync_metadata.
  // Called on every app startup after successful auth — non-blocking, non-critical.
  async registerDevice() {
    if (!this.client.user?.id) return;
    try {
      const os = require("os");
      const platform = process.platform; // 'win32' | 'darwin' | 'linux'
      const arch = process.arch; // 'x64' | 'arm64'
      const deviceName = os.hostname();

      // Stable device ID: hash of hostname + username — unique per machine, survives reboots
      const crypto = require("crypto");
      const deviceId = crypto
        .createHash("sha256")
        .update(`${os.hostname()}::${os.userInfo().username}`)
        .digest("hex")
        .substring(0, 32);

      const appVersion = getAppVersion();

      // Upsert sync_metadata — one row per device per user
      await this.client.upsert("sync_metadata", {
        user_id: this.client.user.id,
        device_id: deviceId,
        device_name: deviceName,
        platform,
        arch,
        app_version: appVersion,
        last_sync_at: new Date().toISOString(),
        is_home: true,
      });

      // Mirror platform onto user_profiles for quick admin lookup + update channel routing
      await this.client.update(
        "user_profiles",
        {
          primary_platform: platform,
          primary_arch: arch,
        },
        `id=eq.${this.client.user.id}`,
      );

      logger.debug(`[Account] Device registered: ${deviceName} (${platform}/${arch}) v${appVersion}`);
    } catch (e) {
      nonCritical("registerDevice error", e);
    }
  }

  // ── Activation Gate ────────────────────────────────────────────────────────

  // Check activation status from Supabase — called after every auth
  async checkActivationGate() {
    if (!this.client.user?.id) return { status: "pending", reason: null, displayName: null };
    return this.client.getActivationStatus(this.client.user.id);
  }

  // ── Usage Tracking ─────────────────────────────────────────────────────────

  // Start a usage session — called on launch after successful auth
  async startUsageSession() {
    if (!this.isLoggedIn || !this.client.user?.id) return null;
    try {
      const appVersion = getAppVersion();
      const rows = await this.client.insert("usage_sessions", {
        user_id: this.client.user.id,
        started_at: new Date().toISOString(),
        app_version: appVersion,
        platform: process.platform,
        messages_sent: 0,
        ai_calls_made: 0,
        tools_used: [],
        models_used: [],
        features_used: [],
        is_complete: false,
      });
      const sessionId = Array.isArray(rows) ? rows[0]?.id : rows?.id || null;
      if (sessionId) logger.debug("[Account] Usage session started:", sessionId);
      return sessionId;
    } catch (e) {
      nonCritical("startUsageSession error", e);
      return null;
    }
  }

  // End a usage session — called on app close
  async endUsageSession(sessionId, stats = {}) {
    if (!sessionId) return;
    try {
      const startedAt = stats.startedAt || Date.now();
      const durationSeconds = Math.floor((Date.now() - startedAt) / 1000);
      await this.client.update(
        "usage_sessions",
        {
          ended_at: new Date().toISOString(),
          duration_seconds: durationSeconds,
          messages_sent: stats.messages || 0,
          ai_calls_made: stats.aiCalls || 0,
          tools_used: stats.toolsUsed ? [...stats.toolsUsed] : [],
          models_used: stats.modelsUsed ? [...stats.modelsUsed] : [],
          features_used: stats.featuresUsed ? [...stats.featuresUsed] : [],
          is_complete: true,
        },
        `id=eq.${sessionId}`,
      );
      logger.debug("[Account] Usage session ended:", sessionId, `(${durationSeconds}s)`);
    } catch (e) {
      nonCritical("endUsageSession error", e);
    }
  }

  // Log a usage event — fire-and-forget, non-critical
  async logUsageEvent(sessionId, eventType, eventData = {}) {
    if (!this.isLoggedIn || !this.client.user?.id || !eventType) return;
    try {
      await this.client.insert("usage_events", {
        user_id: this.client.user.id,
        session_id: sessionId || undefined,
        event_type: eventType,
        event_data: eventData,
        occurred_at: new Date().toISOString(),
      });
    } catch (e) {
      nonCritical(`logUsageEvent (${eventType}) failed`, e);
    }
  }

  // Save session to disk
  saveSession() {
    try {
      // Atomic replace owned by writeFileAtomicSync(): it mkdir -p's the parent, names its temp
      // with pid+ts+random and unlinks its own temp on failure. The previous pid-only temp
      // ("${sessionPath}.tmp-${pid}") gave two writers in THIS process one shared path, so the
      // rename loser died ENOENT. Crash/full-disk mid-write still cannot leave a half-written
      // session.json behind (which used to force a permanent re-login).
      writeFileAtomicSync(this.sessionPath, JSON.stringify(this.client.toJSON(), null, 2));
    } catch (e) {
      console.error("[Account] Save session error:", e.message);
    }
  }

  // Get account status for UI
  getStatus() {
    return {
      loggedIn: this.isLoggedIn,
      email: this.client.user?.email || null,
      displayName: this.profile?.display_name || null,
      tier: this.getTier(),
      activationStatus: this.profile?.activation_status || (this.isLoggedIn ? "active" : null),
      subscription: this.subscription
        ? {
            status: this.subscription.status,
            currentPeriodEnd: this.subscription.current_period_end,
            cancelAtPeriodEnd: this.subscription.cancel_at_period_end,
          }
        : null,
    };
  }
}

function applyAccountUsageMethods(Class) {
  // NOTE: class-syntax methods are NON-enumerable, so Object.assign would copy nothing.
  // Copy each own method explicitly (u225 mixin semantics, enumerable like object-literal).
  const src = AccountUsageMethods.prototype;
  for (const name of Object.getOwnPropertyNames(src)) {
    if (name !== "constructor") Class.prototype[name] = src[name];
  }
  return Class;
}

module.exports = { applyAccountUsageMethods };
