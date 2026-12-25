const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger.js");
/**
 * NerveBus — YOY's Central Nervous System
 *
 * A lightweight event bus that connects all subsystem health signals.
 * No source code exposure. No ML. Threshold-based alerts only.
 * Closed-source compatible — reports runtime state, not code.
 *
 * Architecture:
 *   Subsystem → nerve.emit('subsystem-name', { status, detail })
 *   NerveBus → aggregates, detects anomalies, exposes status
 *   LLM → reads nerve.getHealthReport() (injected into system prompt)
 *
 * v2: Tuned thresholds — passive subsystems (memory, embedding) get longer
 * timeouts. Stale heartbeats degrade (not fail) to prevent false recovery.
 */

const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

// Wave 2: Sanitize error details for encrypted builds — strip file paths
function _sanitizeForRelease(text) {
  if (!text || typeof text !== "string") return text;
  // Remove absolute file paths (keep filenames only)
  return text
    .replace(/\/Users\/[^ \]]+/g, "~")
    .replace(/\/home\/[^ \]]+/g, "~")
    .replace(/[A-Z]:\\[^ \]]+/g, "~");
}

const STATUS = {
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  FAILED: "failed",
  UNKNOWN: "unknown",
};

// Thresholds — single source of truth
const THRESHOLDS = {
  // How long before we consider a subsystem unresponsive
  heartbeatTimeoutMs: {
    default: 90_000, // 90 seconds — active processes
    stream: 120_000, // 2 minutes — streams can be slow
    scheduler: 300_000, // 5 minutes — scheduler runs on longer cycles
    embedding: 600_000, // 10 minutes — passive service, only active when embedding ops run
    memory: 600_000, // 10 minutes — passive store, not an active process. Idle ≠ broken.
  },
  // Error rate threshold — if subsystem errors exceed this in the window, flag degraded
  errorRateWindow: 300_000, // 5-minute rolling window
  errorRateThreshold: 5, // 5 errors in 5 minutes = degraded (raised from 3 — was too sensitive)
  // Consecutive failures before auto-recovery kicks in
  consecutiveFailuresForRecovery: 5, // Raised from 3 — avoid premature recovery
  // Max auto-recovery attempts before escalating to LLM
  maxRecoveryAttempts: 2,
  // Subsystems where stale heartbeat should NOT auto-recover (re-initializing is dangerous)
  noAutoRecoverOnStale: ["memory", "embedding"],
};

class NerveBus extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, SubsystemState>} */
    this.subsystems = new Map();
    /** @type {Array<HealthEvent>} */
    this.eventLog = [];
    this.maxEventLog = 200; // Keep last 200 events — prevents memory leak
    this._healthCheckInterval = null;
    this._started = false;
    // Wave 2: Persistence
    this._stateFile = null;
    this._saveTimer = null;
  }

  // ── Registration ─────────────────────────────────────────────────────

  /**
   * Register a subsystem with the nerve bus.
   * @param {string} name - Unique subsystem identifier (e.g., 'stream', 'embedding')
   * @param {object} [options]
   * @param {number} [options.heartbeatTimeoutMs] - Override default heartbeat timeout
   * @param {function} [options.recoveryFn] - Async function to call for auto-recovery
   * @param {string[]} [options.dependsOn] - Names of subsystems this one depends on
   */
  register(name, options = {}) {
    this.subsystems.set(name, {
      name,
      status: STATUS.UNKNOWN,
      lastHeartbeat: null,
      lastError: null,
      errorCount: 0, // In current window
      errorTimestamps: [], // For rolling window calculation
      consecutiveFailures: 0,
      recoveryAttempts: 0,
      lastRecoveryAt: null,
      heartbeatTimeoutMs:
        options.heartbeatTimeoutMs || THRESHOLDS.heartbeatTimeoutMs[name] || THRESHOLDS.heartbeatTimeoutMs.default,
      recoveryFn: options.recoveryFn || null,
      dependsOn: options.dependsOn || [],
      metadata: {}, // Subsystem can store arbitrary state here
    });
    this._logEvent(name, "registered", `Subsystem "${name}" registered`);
  }

  // ── Heartbeat — subsystem says "I'm alive" ───────────────────────────

  /**
   * Subsystem calls this to report it's alive and working.
   * @param {string} name - Subsystem name
   * @param {object} [detail] - Optional extra info (e.g., queue depth, model name)
   */
  heartbeat(name, detail = {}) {
    const sub = this.subsystems.get(name);
    if (!sub) return; // Not registered — silent ignore

    const prevStatus = sub.status;
    sub.lastHeartbeat = Date.now();
    sub.status = STATUS.HEALTHY;
    sub.metadata = { ...sub.metadata, ...detail };

    // If recovering from degraded/failed, log it
    if (prevStatus === STATUS.DEGRADED || prevStatus === STATUS.FAILED) {
      this._logEvent(name, "recovered", `Recovered from ${prevStatus}`);
      // [FIX 2026-12-21] heartbeat-path recovery has no ladder attempt; emit
      // attempt:0 so listeners stop logging 'recovered on attempt undefined'
      // (8106/day in keep-alive.out).
      this.emit("recovered", { name, from: prevStatus, to: STATUS.HEALTHY, attempt: sub.recoveryAttempts ?? 0 });
    }
  }

  // ── Error reporting ──────────────────────────────────────────────────

  /**
   * Subsystem reports an error. NerveBus tracks frequency and escalates.
   * @param {string} name
   * @param {string|Error} error
   * @param {object} [detail]
   */
  error(name, error, detail = {}) {
    const sub = this.subsystems.get(name);
    if (!sub) return;

    const errorMsg = typeof error === "string" ? error : error?.message || String(error);
    sub.lastError = errorMsg;
    // [Phase 4c] Merge error detail into metadata (heartbeat-style) so
    // getStatus()/getHealthReport()/prompt injection carry error context.
    if (detail && typeof detail === "object" && Object.keys(detail).length > 0) {
      sub.metadata = { ...sub.metadata, ...detail, lastErrorAt: Date.now() };
    }
    sub.errorTimestamps.push(Date.now());

    // Trim to rolling window
    const windowStart = Date.now() - THRESHOLDS.errorRateWindow;
    sub.errorTimestamps = sub.errorTimestamps.filter((t) => t >= windowStart);
    sub.errorCount = sub.errorTimestamps.length;

    // Determine new status
    const prevStatus = sub.status;
    if (sub.errorCount >= THRESHOLDS.errorRateThreshold) {
      sub.status = STATUS.DEGRADED;
      sub.consecutiveFailures++;
    }

    this._logEvent(name, "error", _sanitizeForRelease(errorMsg), detail);

    if (prevStatus !== sub.status) {
      this.emit("status-change", { name, from: prevStatus, to: sub.status, error: errorMsg });
    }

    // Auto-recovery attempt — fires on transition AND on every subsequent error
    // while already degraded. [Phase 2b fix] The old code only checked inside the
    // status-change emit, which fires ONCE (HEALTHY->DEGRADED). After that the
    // subsystem stays DEGRADED forever — consecutiveFailures grew silently but
    // recovery never re-attempted. This was the "broken stays broken" dead zone.
    if (
      sub.status === STATUS.DEGRADED &&
      sub.consecutiveFailures >= THRESHOLDS.consecutiveFailuresForRecovery &&
      sub.recoveryFn &&
      sub.recoveryAttempts < THRESHOLDS.maxRecoveryAttempts
    ) {
      this._attemptRecovery(name);
    }

    this.emit("subsystem-error", { name, error: errorMsg, detail, status: sub.status });
  }

  // ── Warning reporting (non-error observations; no escalation) ─────────
  // [FIX 2026-09-08] nerve-endpoints.js watchdog calls nerveBus.warn() but this
  // method never existed → TypeError inside the watchdog's own error path,
  // breaking the detection chain exactly when a hang WAS detected.
  warn(name, message, detail = {}) {
    if (!this.subsystems.has(name)) return;
    this._logEvent(name, "warn", _sanitizeForRelease(String(message)), detail);
    this.emit("subsystem-warning", { name, message: String(message), detail });
  }

  // ── Status query ─────────────────────────────────────────────────────

  /**
   * Get health report for LLM injection. Returns null if all healthy (zero token cost).
   * Only returns issues that need LLM awareness.
   * @returns {object|null} Health report or null if all healthy
   */
  getHealthReport() {
    const issues = [];
    for (const [name, sub] of this.subsystems) {
      if (sub.status !== STATUS.HEALTHY && sub.status !== STATUS.UNKNOWN) {
        issues.push({
          subsystem: name,
          status: sub.status,
          lastError: sub.lastError,
          consecutiveFailures: sub.consecutiveFailures,
          recoveryAttempts: sub.recoveryAttempts,
          dependsOn: sub.dependsOn.filter((d) => {
            const dep = this.subsystems.get(d);
            return dep && dep.status !== STATUS.HEALTHY;
          }),
        });
      }
    }
    return issues.length > 0 ? { timestamp: Date.now(), issues } : null;
  }

  /**
   * Get full status of a specific subsystem.
   * @param {string} name
   * @returns {object|null}
   */
  getStatus(name) {
    const sub = this.subsystems.get(name);
    if (!sub) return null;
    return {
      name: sub.name,
      status: sub.status,
      lastHeartbeat: sub.lastHeartbeat,
      lastError: sub.lastError,
      errorCount: sub.errorCount,
      consecutiveFailures: sub.consecutiveFailures,
      recoveryAttempts: sub.recoveryAttempts,
      metadata: sub.metadata,
    };
  }

  /**
   * Get all subsystem statuses (for UI /status command).
   */
  getAllStatuses() {
    const result = {};
    for (const [name, sub] of this.subsystems) {
      result[name] = {
        status: sub.status,
        lastHeartbeat: sub.lastHeartbeat ? new Date(sub.lastHeartbeat).toISOString() : null,
        lastError: sub.lastError,
        errorCount: sub.errorCount,
      };
    }
    return result;
  }

  /**
   * Is a specific subsystem healthy right now?
   */
  isHealthy(name) {
    const sub = this.subsystems.get(name);
    return sub ? sub.status === STATUS.HEALTHY : false;
  }

  // ── Manual recovery trigger ──────────────────────────────────────────

  /**
   * LLM can trigger recovery for a subsystem via /heal command.
   */
  async triggerRecovery(name) {
    const sub = this.subsystems.get(name);
    if (!sub) return { success: false, error: `Unknown subsystem: ${name}` };
    if (!sub.recoveryFn) return { success: false, error: `No recovery function for: ${name}` };
    return this._attemptRecovery(name);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────

  start() {
    if (this._started) return;
    this._started = true;

    // Wave 2: Load persisted health state
    this._loadPersistedState();

    // Periodic health check — detect stale heartbeats
    this._healthCheckInterval = setInterval(() => {
      this._checkStaleHeartbeats();
    }, 30_000); // Every 30 seconds

    // Wave 2: Persist health state every 5 minutes (survive restarts)
    this._saveTimer = setInterval(() => {
      this._persistState();
    }, 300_000); // 5 min

    this._logEvent("nerve-bus", "started", "Nerve system active");
    logger.debug("[NerveBus] U0001f9e0 Nervous system active — monitoring subsystems");
  }

  // Wave 2: Set persistence file path (called from main.js with userData dir)
  setPersistencePath(dataDir) {
    if (!dataDir) return;
    this._stateFile = getPath("nerveHealthState", dataDir);
  }

  // Wave 2: Load previously persisted health state
  _loadPersistedState() {
    if (!this._stateFile) return;
    try {
      if (!chatroomFs.existsSync(this._stateFile)) return;
      const data = JSON.parse(chatroomFs.readFileSync(this._stateFile, "utf8"));
      // Restore subsystem error history (don't restore HEALTHY status — fresh start)
      for (const [name, saved] of Object.entries(data.subsystems || {})) {
        if (this.subsystems.has(name)) {
          const sub = this.subsystems.get(name);
          // POISON-COUNTER GUARD (crash-loop fix):
          // A fresh process must NOT inherit a runaway counter from the previous
          // process lifetime (observed: stream at 5,150 consecutive failures —
          // restored verbatim on every restart, so the health report never cleared).
          //   - errorCount: rolling 5-min window → old errors are stale, reset to 0
          //   - consecutiveFailures: cap at the recovery threshold so recovery
          //     logic can still trigger if the failure is REAL, but a stale
          //     lifetime counter can never pre-poison the new process
          //   - recoveryAttempts: cap at max so we don't start exhausted
          sub.errorCount = 0;
          sub.consecutiveFailures = Math.min(saved.consecutiveFailures || 0, THRESHOLDS.consecutiveFailuresForRecovery);
          sub.recoveryAttempts = Math.min(saved.recoveryAttempts || 0, THRESHOLDS.maxRecoveryAttempts);
          sub.lastRecoveryAt = saved.lastRecoveryAt || null;
        }
      }
      // Restore event log tail
      if (data.eventLog && Array.isArray(data.eventLog)) {
        this.eventLog = data.eventLog.slice(-50); // Last 50 events
      }
      logger.debug("[NerveBus] Loaded persisted health state");
    } catch (err) {
      // Intentional: corrupt/unreadable state file → fresh start (non-fatal, safe to ignore).
      // Poison-counter guard above makes fresh-start equivalent to a healthy reset.
      logger.warn(
        "[NerveBus] Health state unreadable — starting fresh (non-fatal):",
        err && err.message ? err.message : String(err),
      );
    }
  }

  // Wave 2: Persist health state to disk
  _persistState() {
    if (!this._stateFile) return;
    try {
      const state = {
        timestamp: Date.now(),
        subsystems: {},
        eventLog: this.eventLog.slice(-50),
      };
      for (const [name, sub] of this.subsystems) {
        state.subsystems[name] = {
          status: sub.status,
          errorCount: sub.errorCount,
          consecutiveFailures: sub.consecutiveFailures,
          recoveryAttempts: sub.recoveryAttempts,
          lastRecoveryAt: sub.lastRecoveryAt,
          lastError: _sanitizeForRelease(sub.lastError),
        };
      }
      writeFileAtomicSync(this._stateFile, JSON.stringify(state, null, 2)); /* atomic [b77/b86 port 2026-11-01] */
    } catch (_) {
      // Intentional: persistence is best-effort — a failed state write must not
      // crash YOY (non-fatal, safe to ignore; next _saveTimer cycle retries).
    }
  }

  stop() {
    // Wave 2: Persist state before shutdown
    this._persistState();
    if (this._healthCheckInterval) {
      clearInterval(this._healthCheckInterval);
      this._healthCheckInterval = null;
    }
    if (this._saveTimer) {
      clearInterval(this._saveTimer);
      this._saveTimer = null;
    }
    this._started = false;
    this._logEvent("nerve-bus", "stopped", "Nerve system shut down");
  }

  // ── Internal ─────────────────────────────────────────────────────────

  _checkStaleHeartbeats() {
    const now = Date.now();
    for (const [name, sub] of this.subsystems) {
      if (sub.status === STATUS.UNKNOWN) continue; // Never heartbeated — skip

      const elapsed = now - (sub.lastHeartbeat || 0);
      if (elapsed > sub.heartbeatTimeoutMs) {
        const prevStatus = sub.status;
        // v2 FIX: Stale heartbeat → DEGRADED, not FAILED.
        // A missed heartbeat means "might be slow/idle", not "definitely broken".
        // Only actual errors (nerveBus.error) escalate to FAILED via consecutiveFailures.
        if (prevStatus === STATUS.HEALTHY) {
          sub.status = STATUS.DEGRADED;
          this._logEvent(
            name,
            "stale",
            `No heartbeat for ${Math.round(elapsed / 1000)}s — marking degraded (idle ≠ broken)`,
          );
          this.emit("status-change", { name, from: prevStatus, to: STATUS.DEGRADED });
          this.emit("stale", { name, elapsed, threshold: sub.heartbeatTimeoutMs });

          // v2 FIX: Do NOT auto-recover on stale heartbeat for passive subsystems.
          // Re-initializing memory/embedding mid-operation is dangerous and causes real crashes.
          // Only recover if this subsystem is NOT in the noAutoRecoverOnStale list.
          const noAutoRecover = THRESHOLDS.noAutoRecoverOnStale.includes(name);
          if (sub.recoveryFn && sub.recoveryAttempts < THRESHOLDS.maxRecoveryAttempts && !noAutoRecover) {
            this._attemptRecovery(name);
          } else if (noAutoRecover) {
            this._logEvent(name, "stale-skip", `Stale heartbeat for passive subsystem — no auto-recovery (safe mode)`);
          }
        }
      }
    }
  }

  async _attemptRecovery(name) {
    const sub = this.subsystems.get(name);
    if (!sub?.recoveryFn) return { success: false, error: "No recovery function" };

    sub.recoveryAttempts++;
    sub.lastRecoveryAt = Date.now();
    this._logEvent(name, "recovery-start", `Attempt ${sub.recoveryAttempts}/${THRESHOLDS.maxRecoveryAttempts}`);
    this.emit("recovery-start", { name, attempt: sub.recoveryAttempts });

    try {
      const result = await sub.recoveryFn();
      if (result && result.success !== false) {
        sub.consecutiveFailures = 0;
        sub.errorTimestamps = [];
        sub.errorCount = 0;
        // [D18-F003] Restore the recovery budget after a SUCCESSFUL heal.
        // Previously recoveryAttempts was only ever incremented (or cleared by
        // the manual watchdog reset), so it was a LIFETIME counter: after
        // maxRecoveryAttempts heals a subsystem could never auto-recover again
        // for the rest of the process lifetime — the nervous system silently
        // went dead. maxRecoveryAttempts is meant to bound FAILED attempts
        // before escalating, not to permanently exhaust a healthy subsystem.
        sub.recoveryAttempts = 0;
        sub.status = STATUS.HEALTHY;
        this._logEvent(name, "recovery-success", `Recovered on attempt ${sub.recoveryAttempts}`);
        this.emit("recovered", { name, to: STATUS.HEALTHY, attempt: sub.recoveryAttempts });
        return { success: true };
      } else {
        this._logEvent(name, "recovery-failed", `Recovery returned failure: ${result?.error || "unknown"}`);
        return { success: false, error: result?.error || "Recovery returned failure" };
      }
    } catch (e) {
      this._logEvent(name, "recovery-error", e.message);
      return { success: false, error: e.message };
    }
  }

  /**
   * Reset a subsystem's failure counters (watchdog escalation path).
   * Sets status back to UNKNOWN so the next heartbeat reports healthy
   * instead of carrying a poisoned degraded state. Does NOT kill tasks —
   * purely a counter/state reset.
   */
  resetSubsystem(name) {
    const sub = this.subsystems.get(name);
    if (!sub) return false;
    sub.status = STATUS.UNKNOWN;
    sub.errorCount = 0;
    sub.errorTimestamps = [];
    sub.consecutiveFailures = 0;
    sub.recoveryAttempts = 0;
    sub.lastError = null;
    sub.lastRecoveryAt = null;
    this._logEvent(name, "reset", `Subsystem "${name}" counters reset by watchdog escalation`);
    return true;
  }

  _logEvent(subsystem, type, message, detail = {}) {
    this.eventLog.push({
      timestamp: Date.now(),
      subsystem,
      type,
      message,
      detail,
    });
    // Trim to max
    if (this.eventLog.length > this.maxEventLog) {
      this.eventLog = this.eventLog.slice(-this.maxEventLog);
    }
  }

  /**
   * Get recent events for debugging or LLM context.
   * @param {number} [limit=20]
   * @param {string} [subsystem] - Filter by subsystem name
   */
  getEvents(limit = 20, subsystem = null) {
    const events = subsystem ? this.eventLog.filter((e) => e.subsystem === subsystem) : this.eventLog;
    return events.slice(-limit);
  }
}

// Singleton — shared between main.js and relay.js
const nerveBus = new NerveBus();
module.exports = { nerveBus, STATUS, THRESHOLDS };
