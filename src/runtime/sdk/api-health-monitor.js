/**
 * API Health Monitor — Background health checking with circuit breaker
 *
 * Proactively checks API key health on a configurable interval.
 * Circuit breaker states: CLOSED (healthy) → OPEN (dead) → HALF-OPEN (testing)
 * Auto-recovers dead keys after cooldown.
 *
 * v2.0 (2026-05-13): Refined by Charles Hill
 * - All pings use FREE endpoints (GET /models) — zero token burn
 * - Default poll: 1hr (informational), manual check on-demand
 * - Rich error decoding: quota, auth, billing, model-not-found, server, network
 * - Error details surfaced to UI for each key badge
 * - Quota/rate-limit detection via real-call error passthrough (reportFailure)
 * - Health data consumed by SmartRouter via getHealthyKeys()
 */

const fs = require("fs");
const crypto = require("crypto");
const logger = require("../logger.js");
const { getPath } = require("../paths"); // canonical path map
const pingFamily = require("./api-health-monitor-ping-family"); // AME C571: provider pings
const healthRecordFamily = require("./api-health-monitor-health-record-family"); // AME C593: health-state records
const reportFamily = require("./api-health-monitor-report-family"); // AME C594: failure/success reporting
const queryFamily = require("./api-health-monitor-query-family"); // AME C595: query/status accessors
const cooldownFamily = require("./api-health-monitor-cooldown-family"); // AME C596: cooldown/circuit-breaker queries
const balanceFamily = require("./api-health-monitor-balance-family"); // 2026-11-08: zero-token credit probe
const { probeQuotaRevival, revivalDue } = require("./api-health-quota-revival"); // 2026-12-07 Boss: real-chat revival after reset

// ── Helper: 8-hex fingerprint (sync, no deps) ─────────────────────────────
function hashes_sha8(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 8);
}

const { STATE, ERROR_TYPE, ERROR_LABELS } = require("./api-health-monitor-consts"); // AME C593: shared circuit-breaker consts (dual-const p3-162 pattern)

// ── Defaults (v2: 1hr poll, 15s timeout, reasonable thresholds) ───
const DEFAULTS = {
  pollIntervalMs: 60 * 60 * 1000, // 1 hour — informational only
  // [2026-12-08 Boss] The preference list must come BACK: a cooled top-preference key used to wait for the
  // hourly poll before anyone noticed it worked again. This sweep re-tests only keys whose own reset time
  // has passed, every 5 minutes (one token per probe, and nothing at all while the gate is closed).
  revivalSweepMs: 5 * 60 * 1000,
  degradedThreshold: 2,
  deadThreshold: 5,
  halfOpenCooldownMs: 2 * 60 * 1000,
  recoveryCooldownMs: 5 * 60 * 1000,
  maxCooldownMs: 30 * 60 * 1000,
  // FIX 2026-09-14 (Brian): a quota exhaustion is a money problem — it does NOT heal
  // in 30 minutes. Retrying a dead-quota key every 30 min silently killed user turns
  // mid-task. Billing problems take even longer to fix.
  quotaCooldownMs: 6 * 60 * 60 * 1000,
  billingCooldownMs: 24 * 60 * 60 * 1000,
  // B2 (2026-09-18): a dead model id (404) locks only that (key, model) pair, never
  // the whole key — the same key usually works fine on a different model.
  modelCooldownMs: 30 * 60 * 1000,
  checkTimeoutMs: 15 * 1000, // 15s per ping — reasonable
  historyMaxEntries: 20,
};

class APIHealthMonitor {
  // [2026-11-23 00:25 Charles, ported from window-sandbox 4180a65ee] `apiKeys` exists in two field shapes: the array of
  // {provider,key,...} entries this monitor writes, and a legacy object map ({openai:"sk-..."} / {openai:{key,...}})
  // left by older builds. Iterating the object form threw "keys is not iterable" from the Test-all button, which looked
  // like a provider outage. One normaliser, used by every reader.
  _keyList(value) {
    if (Array.isArray(value)) return value.filter((k) => k && typeof k === "object");
    if (value && typeof value === "object") {
      return Object.entries(value).map(([provider, v]) =>
        v && typeof v === "object" ? { provider, ...v } : { provider, key: v },
      );
    }
    return [];
  }

  constructor(config = {}, opts = {}) {
    this.config = config;
    this.opts = { ...DEFAULTS, ...opts };
    // Injectable for tests (and for a future provider-specific prober): the real-chat revival probe.
    this._probeQuotaRevival = this.opts.probeQuotaRevival || probeQuotaRevival;
    this._state = new Map();
    this._pollTimer = null;
    this._revivalTimer = null;
    this._healthCheckFailures = 0; // 2026-09-15: observable silent-failure counter
    this._listeners = new Map();
    this._running = false;
    this._dataDir = config.dataDir || "";
    this._stateFile = this._dataDir ? getPath("apiHealth", this._dataDir) : null;
    this._loadState();
  }

  start(apiKeys) {
    if (this._running) return;
    this._running = true;
    const keys = this._keyList(apiKeys || this.config.apiKeys);
    logger.debug(
      "[APIHealthMonitor] Starting — " +
        keys.length +
        " keys, polling every " +
        Math.round(this.opts.pollIntervalMs / 60000) +
        "min",
    );

    for (const key of keys) {
      const keyId = this._keyId(key);
      if (!this._state.has(keyId)) this._state.set(keyId, this._newHealth(key));
    }

    // Prune stale keys — remove state entries for keys no longer in config
    this._pruneStaleKeys(keys);

    this._purgeLegacyKeyIds();

    // 2026-09-09 fix: keys with NO lastCheck were never pinged (old Check All
    // iterated stale array). Ping them now so statuses populate on startup.
    const unchecked = keys.filter((k) => {
      if (!k?.key) return false;
      const h = this._state.get(this._keyId(k));
      return h && !h.lastCheck;
    });
    // FIX 2026-09-27 (David): startup pings fired before the network stack was
    // ready — a "fetch failed" storm on boot marked ALL keys dead in one sweep.
    // Give the process a grace period before the first ping wave.
    const _startupPingFail = (label) => (err) => {
      this._healthCheckFailures++;
      logger.warn("[APIHealthMonitor] Startup ping FAILED (silent before) [" + label + "]: " + (err && err.message));
    };
    if (unchecked.length > 0) {
      logger.debug("[APIHealthMonitor] Startup: pinging " + unchecked.length + " never-checked key(s) after 8s grace");
      setTimeout(() => {
        this.checkAll(unchecked).catch(_startupPingFail("unchecked"));
      }, 8000);
    }

    setTimeout(() => {
      this._immediateRecoveryCheck(keys).catch(_startupPingFail("recovery"));
    }, 12000);

    // [2026-12-08 Boss] fast revival cadence — see _revivalSweep()
    this._revivalTimer = setInterval(() => {
      this._revivalSweep().catch((e) => logger.warn("[APIHealthMonitor] revival sweep failed: " + (e && e.message)));
    }, this.opts.revivalSweepMs);
    if (this._revivalTimer.unref) this._revivalTimer.unref();

    this._pollTimer = setInterval(() => {
      // Invariant: read the key set at fire time, never a captured snapshot —
      // updateConfig() replaces apiKeys while the monitor runs, so closing over
      // `keys` would ping deleted keys and skip newly added ones.
      this.checkAll(this.config.apiKeys || keys).catch((err) => {
        this._healthCheckFailures++;
        // 2026-09-15: was logger.debug => a permanently failing health monitor was
        // invisible, so dead keys were never cooled down and every turn re-hit the
        // same wall ("agent stops, no response"). Now visible at warn level.
        logger.warn("[APIHealthMonitor] Poll FAILED (x" + this._healthCheckFailures + "): " + (err && err.message));
      });
    }, this.opts.pollIntervalMs);

    if (this._pollTimer.unref) this._pollTimer.unref();
  }

  stop() {
    if (this._revivalTimer) {
      clearInterval(this._revivalTimer);
      this._revivalTimer = null;
    }
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    this._running = false;
    logger.debug("[APIHealthMonitor] Stopped");
  }

  updateConfig(config) {
    this.config = config;
    this._dataDir = config.dataDir || "";
    this._stateFile = this._dataDir ? getPath("apiHealth", this._dataDir) : null;

    // Sync key registry: register new keys + prune stale ones
    const keys = this._keyList(config.apiKeys);
    for (const key of keys) {
      if (!key?.key) continue;
      const keyId = this._keyId(key);
      if (!this._state.has(keyId)) {
        this._state.set(keyId, this._newHealth(key));
        logger.debug("[APIHealthMonitor] Registered new key on config sync: " + keyId);
      }
    }
    this._pruneStaleKeys(keys);

    this._purgeLegacyKeyIds();

    // Re-check newly-registered keys immediately (user just saved — wants fresh status)
    const newIds = keys.filter((k) => k?.key).map((k) => this._keyId(k));
    const unchecked = newIds.filter((id) => {
      const h = this._state.get(id);
      return h && !h.lastCheck;
    });
    if (unchecked.length > 0) {
      const toCheck = keys.filter((k) => k?.key && unchecked.includes(this._keyId(k)));
      this.checkAll(toCheck).catch((e) => logger.debug("[APIHealthMonitor] Post-sync recheck error:", e.message));
    }

    this._saveState();
  }

  /**
   * [2026-12-08 Boss] Re-test cooled keys on a short cadence and promote them back.
   *
   * Boss's rule: preference order is the contract — key 1 first, then 2, 3, 4 — and a key that recovers
   * must return to its place. Before this, the only automatic re-check was the HOURLY poll, so a top key
   * that came back stayed unused for up to an hour.
   *
   * Only keys that are locked AND whose own gate (quotaResetAt / cooldownUntil) has passed are probed, so
   * the steady cost is one token per waiting key per >=10 minutes, and zero while everything is healthy.
   */
  async _revivalSweep() {
    const keys = this._keyList(this.config.apiKeys);
    let probed = 0;
    for (const key of keys) {
      if (!key || !key.key) continue;
      const keyId = this._keyId(key);
      const h = this._state.get(keyId);
      if (!h || h.status === STATE.HEALTHY) continue;
      const t = h.errorType;
      if (t !== ERROR_TYPE.QUOTA_EXCEEDED && t !== ERROR_TYPE.BILLING_INVALID && t !== ERROR_TYPE.AUTH_INVALID)
        continue;
      if (!revivalDue(h, Date.now()).due) continue;
      probed += 1;
      try {
        await this.checkKey(key, {});
      } catch (e) {
        logger.debug("[APIHealthMonitor] revival sweep: checkKey threw for " + keyId + ": " + (e && e.message));
      }
    }
    if (probed > 0) logger.info("[APIHealthMonitor] revival sweep: re-tested " + probed + " waiting key(s)");
    return probed;
  }

  async checkAll(apiKeys, opts = {}) {
    const keys = this._keyList(apiKeys || this.config.apiKeys);
    const results = [];
    for (const key of keys) {
      if (!key?.key) continue;
      try {
        results.push(await this.checkKey(key, opts));
      } catch (err) {
        // Observability: the failure is already carried in the result row, but a
        // checkAll exception used to leave zero monitor-level trail.
        logger.debug("[APIHealthMonitor] checkAll: checkKey threw for " + this._keyId(key) + ":", err.message);
        results.push({ keyId: this._keyId(key), error: err.message });
      }
    }
    return results;
  }

  /**
   * Boss directive 2026-12-07 — a locked key must be re-checked and, when it works again, put
   * back at its preference position. That needs REAL evidence: this sends one chat token and
   * only for a key that is already locked out, so the cost of being wrong is a single token and
   * the cost of being right is the fleet leaving a worse key hours earlier.
   *
   * Returns a checkKey-shaped result when it acted, or null when nothing was due (the caller
   * then runs the normal ping/skip path).
   */
  async _tryQuotaRevival(keyEntry, keyId, health, opts = {}) {
    if (opts.force) return null; // an explicit user test owns its own path
    if (!health || health.status === STATE.HEALTHY) return null;
    const t = health.errorType;
    if (t !== ERROR_TYPE.QUOTA_EXCEEDED && t !== ERROR_TYPE.BILLING_INVALID && t !== ERROR_TYPE.AUTH_INVALID)
      return null;

    const dueInfo = revivalDue(health, Date.now());
    if (!dueInfo.due) return null;

    health.lastRevivalProbe = Date.now();
    const _probe = this._probeQuotaRevival || probeQuotaRevival;
    const probe = await _probe({
      provider: keyEntry.provider,
      apiKey: keyEntry.key,
      model: keyEntry.model,
      baseURL: keyEntry.baseURL,
      timeoutMs: this.opts.checkTimeoutMs,
    });

    if (probe.ok) {
      health.revivalProbeFails = 0;
      // A real chat call answered — this is the evidence the money lock was waiting for.
      this._recordCheckSuccess(health, probe.latencyMs, false, null);
      health.cooldownUntil = null;
      health.quotaExhausted = false;
      this._saveState();
      logger.info(
        "[APIHealthMonitor] " +
          keyId +
          ": quota lock LIFTED by real chat probe (" +
          probe.latencyMs +
          "ms) — back to its preference position",
      );
      return { keyId, status: health.status, latencyMs: probe.latencyMs, revived: true };
    }

    if (probe.stillLocked) {
      health.revivalProbeFails = Number(health.revivalProbeFails || 0) + 1;
      this._saveState();
      logger.debug("[APIHealthMonitor] " + keyId + ": revival probe still locked — " + probe.reason);
      return { keyId, status: health.status, stillLocked: true, error: probe.reason, revived: false };
    }

    // network / 5xx / unsupported → change nothing about the lock, try again on the next cadence.
    // The attempt itself IS a fact worth keeping: lastRevivalProbe was set above, and not saving it
    // means an offline relaunch re-probes (one chat token) on every cadence instead of backing off.
    this._saveState();
    logger.debug("[APIHealthMonitor] " + keyId + ": revival probe inconclusive — " + probe.reason);
    return null;
  }

  async checkKey(keyEntry, opts = {}) {
    const keyId = this._keyId(keyEntry);
    const provider = keyEntry.provider;
    const apiKey = keyEntry.key;

    // [2026-12-12 A1 P0, wizard "Key works!"] `ok` is the explicit boolean verdict of THIS probe. The first-run wizard
    // (onboarding-wizard.js obwKeyVerdict) and nothing else decides a pass from it. It is never derived from
    // identity fields (keyId/model) nor from `status`, which is the key's STANDING circuit-breaker state: a network
    // failure is deliberately not counted against the key, so a previously healthy key still reports
    // status:"healthy" after a probe that proved nothing. Consumers that only read status/latencyMs are unchanged.
    if (!apiKey || !provider) return { keyId, status: STATE.UNKNOWN, error: "Missing key or provider", ok: false };

    // 2026-09-18 (Brian, B3): a connectivity ping (GET /models) CANNOT prove that a
    // quota-exhausted / billing-dead / auth-invalid key works again — the endpoint
    // answers fine while chat is still blocked. The hourly poll used to revive such a
    // key to HEALTHY and wipe its 6h/24h cooldown, so the dead key was handed to the
    // next turn and killed it mid-task. While the money/identity lock is active we do
    // not ping at all; only real evidence (a successful chat call) or an explicit
    // user-initiated test (force: true) may lift it.
    const _preHealth = this._getOrCreateHealth(keyEntry);

    // Boss 2026-12-07 — before the money-lock skip below, ask whether the lock's own reset time
    // has passed and, if so, test with a REAL chat call. A key that answers goes back to HEALTHY
    // and therefore back to its preference position on the very next selection.
    const _revivalResult = await this._tryQuotaRevival(keyEntry, keyId, _preHealth, opts);
    if (_revivalResult) return _revivalResult;
    if (!opts.force && this._isMoneyLocked(_preHealth, Date.now())) {
      const _minsLeft = Math.round(((_preHealth.cooldownUntil || 0) - Date.now()) / 60000);
      logger.debug(
        "[APIHealthMonitor] " +
          keyId +
          ": ping skipped - money/identity lockdown (" +
          (_preHealth.errorType || "?") +
          ", " +
          _minsLeft +
          "m left)",
      );
      return {
        keyId,
        status: _preHealth.status,
        latencyMs: null,
        error: _preHealth.lastErrorDetail || null,
        errorType: _preHealth.errorType,
        errorLabel: _preHealth.errorLabel,
        skipped: "money-lockdown",
      };
    }

    const startTime = Date.now();
    let result;
    try {
      result = await this._pingProvider(provider, apiKey, keyEntry);
    } catch (err) {
      // Observability: the error is already carried into the result row; this
      // line only guarantees a monitor-level trail for ping-layer exceptions.
      logger.debug("[APIHealthMonitor] checkKey: ping threw for " + keyId + ":", err.message);
      result = { success: false, error: err.message, status: err.status || err.code, headers: err.headers || null };
    }

    const latencyMs = Date.now() - startTime;
    const health = this._getOrCreateHealth(keyEntry);
    health.lastCheck = Date.now();
    health.latencyMs = latencyMs;

    if (result.success) {
      // A passive/poll ping cannot clear a money lock; an explicit user-initiated
      // test (force: true) is deliberate evidence (e.g. they just topped the account up).
      this._recordCheckSuccess(health, latencyMs, !opts.force, result.headers);

      // [2026-11-08 BALANCE-PROBE] Zero-token credit visibility.
      // The QUOTA-VISIBILITY fix only worked for providers that emit
      // x-ratelimit-remaining on GET /models — most do not, so a fully drained
      // account still rendered a green "Healthy" badge. Probe the provider's
      // free ACCOUNT endpoint (no completions, no tokens) and persist the reading.
      // DISPLAY ONLY: never read by routing, so a wrong/absent reading cannot
      // stall a turn; it can only make the badge more honest.
      const _balAgeMs = Date.now() - Number(health.balanceCheckedAt || 0);
      if (opts.force || _balAgeMs > (this.opts.balanceCacheMs || 600000)) {
        let _bal = null;
        try {
          _bal = await this._probeBalance(provider, apiKey, keyEntry);
        } catch (_balErr) {
          // Observability: display-only probe; null keeps the badge honest.
          // Never log headers or the key — message only.
          logger.debug(
            "[APIHealthMonitor] balance probe threw for " + keyId + ":",
            (_balErr && _balErr.message) || String(_balErr),
          );
          _bal = null;
        }
        health.balanceCheckedAt = Date.now();
        if (_bal) {
          health.balanceText = _bal.balanceText;
          health.balanceValue = _bal.balanceValue;
          health.balanceCurrency = _bal.currency;
          health.balanceExhausted = _bal.exhausted;
          health.balanceSource = _bal.source;
          if (_bal.detail) health.balanceDetail = _bal.detail;
        } else {
          // [2026-11-18 STALE-BALANCE] Probe ran and returned nothing (auth
          // failure / endpoint down / shape change). Keeping the previous
          // reading renders a DEAD key as funded — measured live on the
          // Windows fleet: an invalid DeepSeek key showed "$489.54 left"
          // for 13 days. Clear it.
          health.balanceText = null;
          health.balanceValue = null;
          health.balanceCurrency = null;
          health.balanceExhausted = null;
          health.balanceSource = null;
          health.balanceDetail = null;
        }
      }
    } else {
      const errorType = this._classifyError(result.error, result.status, result.headers);
      const errorLabel = ERROR_LABELS[errorType] || "Error";
      this._recordCheckFailure(health, errorType, result.error, errorLabel);
      // [2026-11-18 STALE-BALANCE] A key that just FAILED its ping has no
      // trustworthy balance display either — clear it so a dead key can never
      // render as funded (the invalid-DeepSeek-key class).
      health.balanceText = null;
      health.balanceValue = null;
      health.balanceCurrency = null;
      health.balanceExhausted = null;
      health.balanceSource = null;
      health.balanceDetail = null;
    }

    this._saveState();
    this._emitChange(keyId, health);

    return {
      keyId,
      status: health.status,
      latencyMs,
      error: result.success ? null : result.error,
      errorType: result.success ? null : health.errorType,
      errorLabel: result.success ? null : health.errorLabel,
      ok: result.success === true,
    };
  }

  // ── Query/status accessors (getStatus/getAllStatuses/getHealthyKeys/getSummary) → api-health-monitor-query-family.js (AME C595, former L285-346) ──

  on(event, callback) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(callback);
  }

  off(event, callback) {
    this._listeners.get(event)?.delete(callback);
  }

  /**
   * Remove state entries for keys that are no longer in the user's config.
   * Fixes "4 keys but 12 health states" bug — stale entries from deleted keys.
   */
  _pruneStaleKeys(currentKeys) {
    if (!currentKeys || currentKeys.length === 0) return;
    const activeIds = new Set(currentKeys.map((k) => this._keyId(k)));
    let pruned = 0;
    for (const [keyId] of this._state) {
      if (!activeIds.has(keyId)) {
        this._state.delete(keyId);
        pruned++;
      }
    }
    if (pruned > 0) {
      logger.debug(
        "[APIHealthMonitor] Pruned " + pruned + " stale key(s) — now tracking " + this._state.size + " active keys",
      );
      this._saveState();
    }
  }

  /**
   * Drop state whose keyId carries no key fingerprint (legacy "provider:index").
   * Key ids now embed a fingerprint, so a REPLACED key gets a new id and the old
   * one is pruned by _pruneStaleKeys(); without this purge a migrated install
   * keeps the previous key's DEAD/auth_invalid state and the badge lies.
   * Single owner: both start() and updateConfig() need exactly this.
   */
  _purgeLegacyKeyIds() {
    let purged = 0;
    for (const [keyId] of this._state) {
      if (/^[a-z0-9_-]+:([0-9a-f]{8}|nofp:\d+)$/.test(keyId)) continue;
      this._state.delete(keyId);
      purged++;
    }
    if (purged === 0) return;
    logger.debug(
      "[APIHealthMonitor] Purged " + purged + " legacy/unfingerprinted state entr" + (purged === 1 ? "y" : "ies"),
    );
    this._saveState();
  }

  async _immediateRecoveryCheck(keys) {
    const now = Date.now();
    const needsCheck = [];
    for (const key of keys) {
      if (!key?.key) continue;
      const keyId = this._keyId(key);
      const health = this._state.get(keyId);
      if (!health) continue;
      if (health.status === STATE.DEAD && health.cooldownUntil && health.cooldownUntil <= now) {
        health.status = STATE.HALF_OPEN;
        needsCheck.push(key);
        logger.debug("[APIHealthMonitor] Startup recovery: " + keyId + " -> HALF_OPEN");
      }
    }
    if (needsCheck.length > 0) await Promise.allSettled(needsCheck.map((k) => this.checkKey(k)));
  }

  _saveState() {
    if (!this._stateFile) return;
    try {
      const data = {};
      for (const [keyId, health] of this._state) {
        data[keyId] = {
          status: health.status,
          failCount: health.failCount,
          consecutiveFails: health.consecutiveFails,
          lastFail: health.lastFail,
          lastSuccess: health.lastSuccess,
          lastCheck: health.lastCheck,
          cooldownUntil: health.cooldownUntil,
          errorType: health.errorType,
          errorLabel: health.errorLabel,
          lastErrorDetail: health.lastErrorDetail,
          latencyMs: health.latencyMs,
          modelDeadUntil: health.modelDeadUntil || null,
          modelDeadName: health.modelDeadName || "",
          modelFailCount: health.modelFailCount || 0,
          // [2026-11-08 QUOTA-OBSERVED] Without these the badge forgets that a key
          // was drained the moment the app restarts — the user then trusts a dead
          // key again. Persisted as display-only facts (routing still uses
          // errorType/cooldownUntil above).
          quotaExhausted: health.quotaExhausted === true,
          quotaSource: health.quotaSource || null,
          quotaResetAt: health.quotaResetAt || null,
          quotaRemaining: health.quotaRemaining === undefined ? null : health.quotaRemaining,
          quotaObservedAt: health.quotaObservedAt || null,
          balanceText: health.balanceText || null,
          balanceValue: health.balanceValue === undefined ? null : health.balanceValue,
          balanceExhausted: health.balanceExhausted === true,
          // FIX 2026-12-10 (A6 kill-restart-offline-quota): the revival probe's backoff
          // (10 -> 20 -> 40 -> 60 min) lived only in memory, so every relaunch reset it and
          // a still-locked key was re-probed — one chat token each — from the shortest gap again.
          lastRevivalProbe: health.lastRevivalProbe || null,
          revivalProbeFails: health.revivalProbeFails || 0,
          history: health.history,
        };
      }
      fs.mkdirSync(require("path").dirname(this._stateFile), { recursive: true });
      fs.writeFileSync(this._stateFile, JSON.stringify(data, null, 2), "utf-8");
    } catch (err) {
      logger.debug("[APIHealthMonitor] Save failed:", err.message);
    }
  }

  _loadState() {
    if (!this._stateFile) return;
    try {
      if (!fs.existsSync(this._stateFile)) return;
      const raw = fs.readFileSync(this._stateFile, "utf-8");
      const data = JSON.parse(raw);
      for (const [keyId, saved] of Object.entries(data)) {
        this._state.set(keyId, {
          keyId,
          provider: keyId.split(":")[0],
          model: "",
          status: saved.status || STATE.UNKNOWN,
          failCount: saved.failCount || 0,
          consecutiveFails: saved.consecutiveFails || 0,
          lastFail: saved.lastFail || null,
          lastSuccess: saved.lastSuccess || null,
          lastCheck: saved.lastCheck || null,
          cooldownUntil: saved.cooldownUntil || null,
          errorType: saved.errorType || null,
          errorLabel: saved.errorLabel || null,
          lastErrorDetail: saved.lastErrorDetail || null,
          latencyMs: saved.latencyMs || null,
          modelDeadUntil: saved.modelDeadUntil || null,
          modelDeadName: saved.modelDeadName || "",
          modelFailCount: saved.modelFailCount || 0,
          // [2026-11-08 QUOTA-OBSERVED] display-only facts, restored so the badge
          // still says "Quota spent" after a restart instead of a false green.
          quotaExhausted: saved.quotaExhausted === true,
          quotaSource: saved.quotaSource || null,
          quotaResetAt: saved.quotaResetAt || null,
          quotaRemaining:
            saved.quotaRemaining === null || saved.quotaRemaining === undefined ? undefined : saved.quotaRemaining,
          quotaObservedAt: saved.quotaObservedAt || null,
          balanceText: saved.balanceText || null,
          balanceValue:
            saved.balanceValue === null || saved.balanceValue === undefined ? undefined : saved.balanceValue,
          balanceExhausted: saved.balanceExhausted === true,
          lastRevivalProbe: saved.lastRevivalProbe || null,
          revivalProbeFails: saved.revivalProbeFails || 0,
          history: saved.history || [],
        });
      }
      logger.debug("[APIHealthMonitor] Loaded " + this._state.size + " persisted states");
    } catch (err) {
      logger.debug("[APIHealthMonitor] Load failed (fresh start):", err.message);
    }
  }

  _keyId(keyEntry) {
    if (!keyEntry || typeof keyEntry !== "object") return "unknown:-1";
    const provider = keyEntry.provider || "unknown";
    const keys = this._keyList(this.config.apiKeys);
    const idx = keys.indexOf(keyEntry);
    // Fingerprint: 8 hex chars of SHA-256(provider + key tail) — detects key replacement at same slot
    let fp = "";
    try {
      const tail = (keyEntry.key || "").slice(-12);
      fp = String(hashes_sha8(provider + ":" + tail)).slice(0, 8);
    } catch (_fpErr) {
      // Observability: hash/coercion failure degrades to provider:nofp:<idx> —
      // previously with zero trail, which made duplicate-id bugs undebuggable.
      logger.debug(
        "[APIHealthMonitor] key fingerprint failed for " + provider + ":",
        (_fpErr && _fpErr.message) || String(_fpErr),
      );
    }
    // 2026-09-14 FIX: position-independent id (must match SmartRouter._routeKey).
    // Previously `provider:index:fp` — SmartRouter reorders apiKeys, so the same key
    // alternated between `:0:` and `:1:` and the DEAD/cooldown state never applied.
    if (!fp) return provider + ":nofp:" + idx;
    return provider + ":" + fp;
  }

  _emitChange(keyId, health) {
    const cbs = this._listeners.get("health-change");
    if (!cbs) return;
    for (const cb of cbs) {
      try {
        cb(keyId, { ...health });
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
  }
}

// ── Provider ping family, mixed in (AME C571 verbatim extraction) ──
Object.assign(APIHealthMonitor.prototype, pingFamily);
Object.assign(APIHealthMonitor.prototype, healthRecordFamily); // AME C593
Object.assign(APIHealthMonitor.prototype, reportFamily); // AME C594
Object.assign(APIHealthMonitor.prototype, queryFamily); // AME C595
Object.assign(APIHealthMonitor.prototype, cooldownFamily); // AME C596
Object.assign(APIHealthMonitor.prototype, balanceFamily); // 2026-11-08: _probeBalance

module.exports = { APIHealthMonitor, STATE };
