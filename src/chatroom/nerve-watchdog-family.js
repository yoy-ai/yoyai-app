// ═══════════════════════════════════════════════════════════════════════════
// nerve-watchdog-family.js — Wave 3 self-healing watchdog family, extracted
// from nerve-resilience.js (AME Cycle 640, 2026-11-04). Chunks are byte-verbatim:
//   • the 5 stream-state decls (watchdog interval / activity / hang flags)
//   • wireSelfHealingWatchdog — PASSIVE observe-and-log watchdog (never aborts;
//     agent.js task timeout governs) + degraded-stream escalation reset
//   • _touchStreamActivity — [P0 FIX 2026-10-28] explicit activity setter
// Consumers: nerve-resilience.js re-exports both symbols (C633 idiom);
// nerve-endpoints.js dispatcher + stream hook are untouched upstream.
// Deps: logger + nerve-bus + degradation-family only (fail-loud requires).
// ═══════════════════════════════════════════════════════════════════════════
const logger = require("../runtime/logger.js");
const { nerveBus, THRESHOLDS } = require("./nerve-bus");
const { _escalateDegradation } = require("./nerve-degradation-family");

let _watchdogInterval = null;
let _lastStreamActivity = 0;
let _streamInProgress = false;
let _hangWarningSent = false;
let _lastStreamEscalation = 0; // cooldown for watchdog escalation

function wireSelfHealingWatchdog(relay) {
  // Task timeouts REMOVED — tasks run until completion.
  // Watchdog only OBSERVES and LOGS — never aborts.
  // Track stream activity — updated during streaming AND tool calls
  if (relay.yar) {
    const origRun = relay.yar.run?.bind(relay.yar);
    if (origRun) {
      relay.yar.run = async (...args) => {
        _streamInProgress = true;
        _lastStreamActivity = Date.now();
        _hangWarningSent = false;
        
        // Intercept onStream/onStep callbacks to update activity during the run
        const opts = args[0];
        if (opts && typeof opts === 'object') {
          const _origOnStream = opts.onStream;
          const _origOnStep = opts.onStep;
          
          opts.onStream = (chunk) => {
            _lastStreamActivity = Date.now(); // Stream chunk received — still alive
            if (_origOnStream) return _origOnStream(chunk);
          };
          opts.onStep = (stepData) => {
            _lastStreamActivity = Date.now(); // Tool step completed — still alive
            if (_origOnStep) return _origOnStep(stepData);
          };
        }
        
        try {
          const result = await origRun(...args);
          _streamInProgress = false;
          return result;
        } catch (e) {
          _streamInProgress = false;
          throw e;
        }
      };
    }
  }

  // [AME W1110-A18] replace-not-stack. This handle is MODULE-level while the
  // `__nerveWired` idempotency guard is PER-RELAY: a second relay (hot-restart,
  // test harness, re-require) armed a second 30s interval and the previous one
  // became permanently unreachable — it kept ticking against a dead relay.
  if (_watchdogInterval) {
    clearInterval(_watchdogInterval);
    _watchdogInterval = null;
  }

  // Watchdog check every 30 seconds
  _watchdogInterval = setInterval(() => {
    const now = Date.now();

    // ════════════════════════════════════════════════════════════════════════
    // PASSIVE WATCHDOG — OBSERVE AND LOG ONLY. NEVER ABORT.
    // ════════════════════════════════════════════════════════════════════════
    // The nerve watchdog was originally designed to auto-abort "stuck" streams.
    // However, this KILLED legitimate long-running tasks (multi-step tool calls,
    // file reads, code analysis) that legitimately take >5-10 minutes.
    //
    // The agent.js task timeout (30 min standard / 60 min advanced / 24h unlimited)
    // is the PROPER place for task-level timeouts. This watchdog should NEVER
    // override that — it should only observe and log.
    //
    // Design: Log warning at 10 min (informational), log critical at 25 min,
    // but DO NOT ABORT. The agent.js timeout will handle genuine hangs.

    // Check 1: Silent hang DETECTION ONLY — log, do NOT abort
    if (_streamInProgress && (now - _lastStreamActivity) > 600_000 && !_hangWarningSent) {
      const elapsed = Math.round((now - _lastStreamActivity) / 1000);
      logger.warn(`[Watchdog] ⚠️ Stream silent for ${elapsed}s — still running, NOT aborting (agent.js timeout governs)`);
      nerveBus.warn("stream", `Long-running task detected (${elapsed}s silent) — observing, not intervening`);
      _hangWarningSent = true;
    }

    // Re-warn every 10 minutes if still silent (helps debugging without killing)
    if (_streamInProgress && (now - _lastStreamActivity) > 600_000 && _hangWarningSent) {
      const elapsedMin = Math.round((now - _lastStreamActivity) / 60000);
      if (elapsedMin % 10 === 0 && elapsedMin > 0) {
        logger.warn(`[Watchdog] ⚠️ Still running — ${elapsedMin}min elapsed (unlimited — no timeout)`);
      }
    }

    // Check 2: Stream degraded for 10+ min — escalate: reset the poisoned
    // subsystem state so the next heartbeat re-arms healthy. Passive during
    // active streams (activity resets the window); only fires when the stream
    // has been genuinely idle+degraded for 10 minutes.
    const streamStatus = nerveBus.getStatus("stream");
    if (
      streamStatus &&
      streamStatus.status === "degraded" &&
      (now - (_lastStreamActivity || now)) > 600_000 &&
      streamStatus.consecutiveFailures >= THRESHOLDS.consecutiveFailuresForRecovery
    ) {
      if (now - _lastStreamEscalation > 600_000) {
        _lastStreamEscalation = now;
        logger.error(
          `[Watchdog] 🔴 Stream degraded 10+ min with ${streamStatus.consecutiveFailures} consecutive failures — resetting subsystem so recovery can re-arm`
        );
        nerveBus.resetSubsystem("stream");
        if (typeof _escalateDegradation === "function") _escalateDegradation(relay, "stream");
      }
    }

    // Check 3: Context exhaustion — monitored via relay context stats
    if (relay._contextStats && relay._contextStats.usagePercent > 90) {
      nerveBus.error("memory", `Context window at ${relay._contextStats.usagePercent}% — approaching exhaustion`, {
        usagePercent: relay._contextStats.usagePercent,
        action: "context-compaction-recommended",
      });
    }
  }, 30_000);

  if (_watchdogInterval.unref) _watchdogInterval.unref();
  logger.debug("[NerveEndpoints] 🐕 Self-healing watchdog active");
}


// [P0 FIX 2026-10-28] Explicit setter: nerve-endpoints.js was assigning
// `_lastStreamActivity = Date.now()` as an IMPLICIT GLOBAL (undeclared here),
// so this module's own hang-detector never saw those updates. Non-strict mode
// hid the ReferenceError; the watchdog simply stayed blind.
function _touchStreamActivity() {
  _lastStreamActivity = Date.now();
}

// [AME W1110-A18] Explicit teardown. Before this the module armed a 30s interval
// and exposed ZERO release path — `grep -c "clearInterval(_watchdogInterval)" src`
// was 0, so every relay disposal left a live watchdog ticking against a dead
// relay (log spam + wasted CPU every 30s, forever, in the same process).
// Returns true only when a real handle was released; a second call is a clean
// no-op so teardown sequences can call it unconditionally.
function stopSelfHealingWatchdog() {
  const hadHandle = !!_watchdogInterval;
  if (hadHandle) {
    clearInterval(_watchdogInterval);
    _watchdogInterval = null;
  }
  // Reset stream-state so a later re-wire starts from a clean slate instead of
  // inheriting a stale "in progress" flag from the previous relay's last run.
  _streamInProgress = false;
  _hangWarningSent = false;
  _lastStreamActivity = 0;
  if (hadHandle) logger.debug("[NerveEndpoints] 🐕 Self-healing watchdog stopped — interval released");
  return hadHandle;
}

module.exports = {
  wireSelfHealingWatchdog,
  stopSelfHealingWatchdog,
  _touchStreamActivity,
};