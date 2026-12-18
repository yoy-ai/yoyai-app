// nerve-degradation-family.js — [AME C633] Wave 4 (graceful degradation chain L0-L6)
// + Wave 5 (chaos recovery-path checks + predictive latency trend) family extracted
// from nerve-resilience.js. Bodies byte-verbatim from the donor (AME C633).
// Deps contract (r121/C554/C632 idiom): ZERO module-scope captures from the donor —
// nerveBus via direct require, logger via direct require (C632 telegram-family idiom).
// Cross-call note: the donor's Wave-3 watchdog reaches _escalateDegradation through a
// typeof-guard; the donor re-imports it here so that guard keeps resolving unchanged.

const { nerveBus } = require("./nerve-bus");
const logger = require("../runtime/logger.js");

// ── Wave 4: Graceful Degradation Chain ────────────────────────────────────
//
// Instead of binary "works" or "crashes", YOY degrades gracefully:
//   L0: Full agent — all tools, all providers, all channels         (normal)
//   L1: Reduced tools — disable expensive tools (image gen, 3D)     (first sign of trouble)
//   L2: Fallback providers — primary down, using secondary keys     (API failure)
//   L3: Text-only mode — no vision, no voice, no file generation    (resource pressure)
//   L4: Emergency mode — core chat only, minimal context            (severe degradation)
//   L5: Safe mode — read-only memory, no tools at all               (cascading failures)
//   L6: Total failure — "I'm experiencing technical difficulties"   (everything down)
//

let _currentLevel = 0;

function wireGracefulDegradation(relay) {
  // Listen for subsystem failures and escalate degradation level
  nerveBus.on("status-change", ({ name, from, to, error }) => {
    // [Phase 3 fix] FAILED has no setter anywhere in the codebase (dead status),
    // so listening only for "failed" meant the L0-L6 chain NEVER escalated.
    // Real signals: DEGRADED transitions — but only when they carry an ERROR.
    //
    // [win-sync w1147b] The bus marks a subsystem DEGRADED for two very different reasons: an error burst
    // (emits `error`) and a missed heartbeat (emits NO error — "idle ≠ broken" in its own words). Escalating
    // on both meant an idle voice/TTS/MCP endpoint, or a support lane that simply had nothing to do, could
    // strip tools from a perfectly healthy session. Idle is reported, never escalated.
    if (to === "failed" || (to === "degraded" && error)) {
      _escalateDegradation(relay, name);
    } else if (to === "degraded") {
      logger.debug(`[Degradation] "${name}" idle (no error) — health only, level stays L${_currentLevel}`);
    } else if (to === "healthy" && from !== "unknown") {
      _reconcileWithHealth(relay);
    }
  });

  // [Phase 3b] heartbeat() recovery emits 'recovered' (not status-change) —
  // without this listener, de-escalation NEVER fired after a subsystem healed
  // via heartbeat. Once degraded, the label stayed degraded forever.
  nerveBus.on("recovered", () => {
    _reconcileWithHealth(relay);
  });

  // [Phase 3c] broadcast level to a global for toolsForTier's degradation gate
  nerveBus.on("degradation-change", ({ to }) => {
    global.__degradationLevel = to;
  });
  global.__degradationLevel = _currentLevel;

  // Expose degradation level for system prompt injection
  relay.getDegradationLevel = () => _currentLevel;
  relay.getDegradationInfo = () => ({
    level: _currentLevel,
    label: _degradationLabels[_currentLevel] || "Unknown",
    description: _degradationDescriptions[_currentLevel] || "",
  });

  logger.debug("[NerveEndpoints] Gradual degradation chain armed (L0-L6)");
}


/**
 * [win-sync w1136 remainder] A one-off stall must not pin the session.
 *
 * The old recovery path stepped down ONE level per event, so a single hiccup followed by silence left the
 * label (and the toolset) degraded for the rest of the process's life. Reconciliation is the honest question:
 * does the bus still report ANY issue? If it reports none, the ladder belongs at L0 regardless of how many
 * steps it climbed.
 */
function _reconcileWithHealth(relay) {
  let healthy = false;
  try {
    healthy = nerveBus.getHealthReport() === null;
  } catch (e) {
    logger.debug("[Degradation] health reconcile skipped: " + String((e && e.message) || e).slice(0, 120));
    return;
  }
  if (!healthy) {
    _deescalateDegradation(relay);
    return;
  }
  if (_currentLevel === 0) return;
  const from = _currentLevel;
  _currentLevel = 0;
  logger.warn(`[Degradation] ✅ all subsystems healthy — L${from} → L0 (was stuck)`);
  nerveBus.emit("degradation-change", { from, to: 0, label: _degradationLabels[0], triggeredBy: "reconcile" });
}

const _degradationLabels = [
  "Full Agent", "Reduced Tools", "Fallback Providers", "Text-Only Mode",
  "Emergency Mode", "Safe Mode", "Total Failure",
];

const _degradationDescriptions = [
  "All systems operational — full capabilities available.",
  "Non-essential tools temporarily disabled to conserve resources.",
  "Primary AI provider unavailable — using backup providers.",
  "Vision, voice, and file generation disabled — text chat only.",
  "Severe resource constraints — core chat with minimal context.",
  "Cascading failures detected — read-only mode, no tool execution.",
  "All subsystems have failed — limited to error messaging.",
];

function _escalateDegradation(relay, failedSubsystem) {
  const oldLevel = _currentLevel;

  // Map subsystem failures to degradation levels
  switch (failedSubsystem) {
    case "voice":
    case "document-gen":
    case "mcp-plugins":
      _currentLevel = Math.max(_currentLevel, 1); // L1
      break;
    case "smart-router":
      _currentLevel = Math.max(_currentLevel, 2); // L2
      break;
    case "channels":
      _currentLevel = Math.max(_currentLevel, 3); // L3
      break;
    case "memory":
    case "embedding":
      // [win-sync w1134] A memory/embedder stall is not "severe resource constraints". It used to jump to
      // L4 (Emergency), which removes every document generator from live chat — so one embedder hiccup left
      // the user unable to make a document and no obvious reason why. L3 (text-only) is the proportionate
      // answer; L4+ stays reserved for provider/stream collapse.
      _currentLevel = Math.max(_currentLevel, 3); // L3
      break;
    case "stream":
      // [win-sync w1136] A stream/provider error is already handled by cascade failover (auto key-switch,
      // proven live). Jumping to L5 ("Safe Mode, read-only, no tools") for a rate-limit blip stripped the
      // toolset for the rest of the session with nothing to restore it.
      break;
    // [win-sync w1147] "electron-window" is deliberately NOT mapped any more. It used to escalate to L6,
    // and L6 is a category error for the window shell: no tool depends on it, Telegram lanes kept replying
    // while the desktop UI was dead, and nothing ever re-heartbeated the window — so every lane stayed in
    // Emergency Mode for the whole session, every boot. Window health is reported (see the liveness probe in
    // window-init.js) and belongs in the health-report issue list, never in the toolset gate.
  }

  if (_currentLevel > oldLevel) {
    logger.debug(`[Degradation] ⚠️ ${_degradationLabels[oldLevel]} → ${_degradationLabels[_currentLevel]} (triggered by: ${failedSubsystem})`);
    nerveBus.emit("degradation-change", {
      from: oldLevel,
      to: _currentLevel,
      label: _degradationLabels[_currentLevel],
      triggeredBy: failedSubsystem,
    });
  }
}

function _deescalateDegradation(relay) {
  // Simple recovery: step down one level at a time
  if (_currentLevel > 0) {
    const oldLevel = _currentLevel;
    _currentLevel--;
    logger.debug(`[Degradation] ✅ ${_degradationLabels[oldLevel]} → ${_degradationLabels[_currentLevel]} (recovery)`);
    nerveBus.emit("degradation-change", {
      from: oldLevel,
      to: _currentLevel,
      label: _degradationLabels[_currentLevel],
      triggeredBy: "recovery",
    });
  }
}



// ── Wave 5: Chaos Testing + Predictive Latency Analysis ───────────────────
//
// Periodically injects simulated faults to verify recovery paths work.
// Tracks API response latency trends to predict failures before they happen.
// Runs silently — results only surface if something breaks.
//

let _chaosTimer = null;
const _latencyHistory = new Map(); // subsystem → [{ ts, latency }]
const CHAOS_TEST_INTERVAL = 4 * 3600_000; // 4 hours (non-disruptive)
const MAX_LATENCY_ENTRIES = 50;

function wireChaosAndPredictive(relay) {
  // ── Chaos Testing ─────────────────────────────────────────────────────
  // Every 4 hours, verify that recovery functions exist and are callable.
  // We do NOT actually trigger faults — we verify the safety nets are armed.
  // [AME W1110-A18] replace-not-stack: module-level handle + per-relay wire =
  // each re-wire orphaned the previous 4h interval with no way to clear it.
  if (_chaosTimer) {
    clearInterval(_chaosTimer);
    _chaosTimer = null;
  }
  _chaosTimer = setInterval(() => {
    _verifyRecoveryPaths();
  }, CHAOS_TEST_INTERVAL);

  if (_chaosTimer.unref) _chaosTimer.unref();

  // ── Predictive Latency Analysis ───────────────────────────────────────
  // Track API response times — if latency increases steadily, predict failure
  if (relay.smartRouter) {
    const origResolve = relay.smartRouter.resolve?.bind(relay.smartRouter);
    // Already wrapped by smart-router endpoint — so we piggyback on nerveBus events
    nerveBus.on("subsystem-error", ({ name }) => {
      if (name === "smart-router") {
        _analyzeLatencyTrend("smart-router");
      }
    });
  }

  logger.debug("[NerveEndpoints] Chaos testing armed (4h) + predictive latency tracking active");
}

function _verifyRecoveryPaths() {
  const recoveryChecks = [
    { subsystem: "memory", test: () => nerveBus.subsystems.get("memory")?.recoveryFn },
    { subsystem: "smart-router", test: () => nerveBus.subsystems.get("smart-router")?.recoveryFn },
    { subsystem: "voice", test: () => nerveBus.subsystems.get("voice")?.recoveryFn },
    // [Phase 4] Phase 2 added these — chaos test was never updated
    { subsystem: "scheduler", test: () => nerveBus.subsystems.get("scheduler")?.recoveryFn },
    { subsystem: "embedding", test: () => nerveBus.subsystems.get("embedding")?.recoveryFn },
    { subsystem: "quota-watch", test: () => nerveBus.subsystems.get("quota-watch")?.recoveryFn },
  ];

  let allArmed = true;
  for (const check of recoveryChecks) {
    const fn = check.test();
    if (!fn || typeof fn !== "function") {
      logger.debug(`[Chaos] ⚠️ Recovery function for "${check.subsystem}" is not armed`);
      allArmed = false;
    }
  }

  if (allArmed) {
    logger.debug("[Chaos] ✅ All recovery paths verified — safety nets armed");
  }
}

function _recordLatency(subsystem, latencyMs) {
  if (!_latencyHistory.has(subsystem)) _latencyHistory.set(subsystem, []);
  const history = _latencyHistory.get(subsystem);
  history.push({ ts: Date.now(), latency: latencyMs });
  if (history.length > MAX_LATENCY_ENTRIES) history.shift();
}

function _analyzeLatencyTrend(subsystem) {
  const history = _latencyHistory.get(subsystem);
  if (!history || history.length < 10) return; // Need at least 10 data points

  // Simple trend: compare last 5 avg vs previous 5 avg
  const recent = history.slice(-5).reduce((s, h) => s + h.latency, 0) / 5;
  const previous = history.slice(-10, -5).reduce((s, h) => s + h.latency, 0) / 5;

  // If latency increased by >50%, warn
  if (previous > 0 && recent > previous * 1.5) {
    nerveBus.error(subsystem, `Latency trending up: ${Math.round(previous)}ms → ${Math.round(recent)}ms (+${Math.round((recent / previous - 1) * 100)}%)`, {
      trend: "increasing",
      recentAvg: Math.round(recent),
      previousAvg: Math.round(previous),
      action: "predictive-failure-warning",
    });
    logger.debug(`[Predictive] ⚠️ ${subsystem} latency trend: ${Math.round(previous)}ms → ${Math.round(recent)}ms — possible upcoming failure`);
  }
}


// [AME W1110-A18] Explicit teardown for the Wave-5 chaos interval. Zero
// clearInterval(_chaosTimer) existed before this, so a disposed relay kept a
// 4h interval alive in the process forever (unreachable, uncancellable).
// Returns true only when a real handle was released.
function stopChaosAndPredictive() {
  const hadHandle = !!_chaosTimer;
  if (hadHandle) {
    clearInterval(_chaosTimer);
    _chaosTimer = null;
    logger.debug("[NerveEndpoints] Chaos testing stopped — 4h interval released");
  }
  // Drop the latency corpus too: it is per-subsystem trend data that is
  // meaningless once the relay that produced it is gone.
  _latencyHistory.clear();
  return hadHandle;
}

module.exports = {
  wireGracefulDegradation,
  wireChaosAndPredictive,
  stopChaosAndPredictive,
  _recordLatency,
  _escalateDegradation,
};
