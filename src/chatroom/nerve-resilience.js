// ═══════════════════════════════════════════════════════════════════════════
// nerve-resilience.js — Wave 2/3/4 resilience family, extracted from
// nerve-endpoints.js (AME Cycle 34, 2026-10-18). Zone body is byte-verbatim
// from lines 702–1189 of the original; the round-trip is pinned by r40
// guards (src/tests/unit/r40-nerve-resilience-split.test.js).
//   • self-healing watchdog (silent hang / context exhaustion / stuck prompt)
//   • resource-guard (RAM runaway + critical embedder unload) + quota-watch
//   • graceful degradation chain L0–L6 + chaos testing + predictive latency
// Deps: logger + nerve-bus only (fail-loud requires at top).
// ═══════════════════════════════════════════════════════════════════════════
const logger = require("../runtime/logger.js");
const { nerveBus, THRESHOLDS } = require("./nerve-bus");

// ── Wave 2: Health State Persistence ──────────────────────────────────────
// ── Wave 3: Self-Healing Watchdog ─────────────────────────────────────────
//
// Monitors for 3 critical failure modes that other endpoints don't catch:
// 1. Silent hang — stream started but no chunks for 2+ minutes
// 2. Context exhaustion — context window >90% full
// 3. Stuck prompt — LLM called but no response for 3+ minutes
//

// [AME C640] Wave-3 self-healing watchdog family lives in nerve-watchdog-family.js
// now (byte-verbatim move: the 5 stream-state decls + wireSelfHealingWatchdog +
// the P0 _touchStreamActivity explicit setter). Destructured at module scope so
// the module.exports surface below and the head's dispatcher/stream-hook calls
// keep working unchanged. Comment OUTSIDE the braces — dead-import guard parses
// destructuring blocks textually (cf. nerve-endpoints.js C34 / C633 note).
const {
  wireSelfHealingWatchdog,
  _touchStreamActivity,
} = require("./nerve-watchdog-family");

// ── Phase 4: Proactive Detection Endpoints ────────────────────────────────
//
// Goal: catch incidents like the 2026-08-22 memory blowout (93% RAM, 1.1GB
// free, stream interruptions) BEFORE they crash YOY. Detection → NerveBus →
// degradation chain → prompt injection = the AI knows and adapts.

let _resourceGuardTimer = null;
const RESOURCE_POLL_MS = 30_000; // 30s — fast enough for memory runaway
const MEMORY_CRITICAL_FREE_PCT = 0.10; // <10% free → error (Aug incident hit 7%)
const MEMORY_WARN_FREE_PCT = 0.18; // <18% free → warning metadata only

// [AME C644] Available-memory probe family lives in nerve-memory-family.js
// now (byte-verbatim move: the [P0 2026-10-28] doc block + the _vmStatWarned
// one-shot + _availableMemory darwin vm_stat probe). Destructured at module
// scope so wireResourceGuard's 30 s poll and the module.exports surface below
// keep working unchanged. Comment OUTSIDE the braces — the dead-import guard
// parses destructuring blocks textually (cf. nerve-endpoints.js C34 note).
const { _availableMemory } = require("./nerve-memory-family");

function wireResourceGuard(relay) {

  nerveBus.register("resource-guard", {
    heartbeatTimeoutMs: 120_000, // 2 min — we self-report every 30s
    recoveryFn: async () => {
      // Soft recovery: ask V8 to compact + report what's left
      if (global.gc) {
        global.gc();
        return { success: true, note: "Manual GC requested" };
      }
      return { success: true, note: "gc not exposed — monitor only (restart app if pressure persists)" };
    },
  });

  const check = () => {
    try {
      const { total, free, freePct } = _availableMemory();
      const detail = {
        freePct: Math.round(freePct * 100),
        freeGB: +(free / 1073741824).toFixed(2),
        totalGB: +(total / 1073741824).toFixed(2),
      };

      if (freePct < MEMORY_CRITICAL_FREE_PCT) {
        // CRITICAL — feeds errorCount → DEGRADED → escalation chain L3
        nerveBus.error("resource-guard", `System memory critical: ${detail.freePct}% free (${detail.freeGB}GB)`, detail);
        // FIX 2026-10-08: actively free ~1.3GB — unload embedder child when
        // critical (lazy-restarts on next embed() demand). Prevents macOS
        // jetsam from killing the whole Electron app (48h evidence: 8 revives).
        try {
          const LocalEmbedder = require("../memory/local-embedder");
          if (LocalEmbedder.isReady()) {
            LocalEmbedder.shutdown();
            nerveBus.heartbeat("resource-guard", { ...detail, action: "embedder-unloaded-critical" });
          }
        } catch (_unloadErr) {
          logger.debug(`[NerveEndpoints] critical embedder unload failed: ${_unloadErr?.message || _unloadErr}`);
        }
        if (relay._notifyDesktop) {
          // Was a bare silent catch — a desktop-notify failure during MEMORY
          // CRITICAL left zero trail while the app was about to be jetsammed.
          try {
            relay._notifyDesktop("nerve-resource-critical", detail);
          } catch (_notifyErr) {
            logger.debug(`[NerveEndpoints] resource-critical desktop notify failed: ${_notifyErr?.message || _notifyErr}`);
          }
        }
      } else {
        // Healthy or warning — heartbeat carries the trend
        nerveBus.heartbeat("resource-guard", {
          ...detail,
          ...(freePct < MEMORY_WARN_FREE_PCT ? { warning: "memory pressure building" } : {}),
        });
      }
    } catch (_pollErr) {
      logger.debug(`[NerveEndpoints] resource-guard poll failed: ${_pollErr?.message || _pollErr}`);
    }
  };

  check(); // first reading immediately at startup

  // W1110-A15 — REPLACE-NOT-STACK + real teardown.
  // Before: the module-level handle was simply overwritten. A second wire (fresh
  // relay instance after a re-init / heal, or the wiring retried after the outer
  // try/catch in relay-core-wiring swallowed a mid-sequence throw) silently
  // dropped the previous 30 s poll: its closure kept pinning the OLD relay and
  // kept heartbeating nerveBus every half minute, with no handle left to clear
  // it. Same release pattern as the #1439 renderer sweep (bind once, clear
  // before re-arm, always unref).
  if (_resourceGuardTimer) {
    clearInterval(_resourceGuardTimer);
    _resourceGuardTimer = null;
  }
  _resourceGuardTimer = setInterval(check, RESOURCE_POLL_MS);
  if (_resourceGuardTimer.unref) _resourceGuardTimer.unref();

  logger.debug("[NerveEndpoints] 🛡️ Resource guard armed (30s memory poll, critical <10% free)");
}

// ── Phase 4: Quota Watch — 429/quota burst detector ───────────────────────
//
// api-health-monitor ALREADY classifies QUOTA_EXCEEDED / RATE_LIMITED via
// reportFailure(keyId, error). We bridge that into NerveBus so a quota storm
// degrades smart-router, notifies the user, and teaches the LLM to stop
// hammering providers.

let _quotaEvents = []; // [{ ts, keyId, provider }]
const QUOTA_WINDOW_MS = 300_000; // 5 min rolling
const QUOTA_BURST_THRESHOLD = 3; // 3 quota/429 events in 5 min = storm

function wireQuotaWatch(relay) {
  nerveBus.register("quota-watch", {
    heartbeatTimeoutMs: 3600_000, // 1 hour — passive, only active on API calls
    recoveryFn: async () => {
      // Reset router scores so failover re-probes providers fresh
      if (relay.smartRouter && typeof relay.smartRouter.resetAll === "function") {
        relay.smartRouter.resetAll();
        _quotaEvents = [];
        return { success: true, note: "Router scores reset — providers re-probed fresh" };
      }
      _quotaEvents = [];
      return { success: true, note: "Event window cleared" };
    },
  });

  if (!relay.healthMonitor || typeof relay.healthMonitor.reportFailure !== "function") return;

  const origReport = relay.healthMonitor.reportFailure.bind(relay.healthMonitor);
  relay.healthMonitor.reportFailure = (keyId, error) => {
    try {
      // Classify BEFORE original mutates state — reuse the monitor's own decoder
      const hm = relay.healthMonitor;
      const errType = hm._classifyError
        ? hm._classifyError(
            typeof error === "string" ? error : error?.message || "",
            typeof error === "object" ? error.status || error.code : null,
            typeof error === "object" ? error.headers || null : null,
          )
        : null;

      if (errType === "quota_exceeded" || errType === "rate_limited" || errType === "billing_invalid") {
        const now = Date.now();
        _quotaEvents.push({ ts: now, keyId, type: errType });
        _quotaEvents = _quotaEvents.filter((e) => now - e.ts <= QUOTA_WINDOW_MS);

        const providers = [...new Set(_quotaEvents.map((e) => String(e.keyId).split(":")[0]))];
        // [Phase 4b] Every quota rejection is a REAL error — count each one.
        // Bus threshold (5 in 5 min) = DEGRADED; storm note fires at 3+.
        const isStorm = _quotaEvents.length >= QUOTA_BURST_THRESHOLD;
        nerveBus.error(
          "quota-watch",
          isStorm
            ? `Quota/rate-limit storm: ${_quotaEvents.length} events in 5 min (${providers.join(", ")})`
            : `Quota/rate-limit rejection (${providers.join(", ")})`,
          {
            events: _quotaEvents.length,
            providers,
            ...(isStorm ? { types: [...new Set(_quotaEvents.map((e) => e.type))] } : {}),
          },
        );
      }
    } catch (_bridgeErr) {
      logger.debug(`[NerveEndpoints] quota-watch classify failed: ${_bridgeErr?.message || _bridgeErr}`);
    }
    return origReport(keyId, error);
  };

  logger.debug("[NerveEndpoints] ⏳ Quota watch armed (3+ quota/429 events in 5 min = storm)");
}

// Task timeout refs REMOVED — all tasks run unlimited. Watchdog is passive observer only.




// [AME C633] Wave 4/5 degradation+chaos family lives in nerve-degradation-family.js
// now (byte-verbatim move). Destructured at module scope so the module.exports
// surface below and the Wave-3 watchdog's typeof-guarded _escalateDegradation call
// keep working unchanged. Comment OUTSIDE the braces — dead-import guard parses
// destructuring blocks textually (cf. nerve-endpoints.js C34 note).
const {
  wireGracefulDegradation,
  wireChaosAndPredictive,
  _recordLatency,
  _escalateDegradation,
} = require("./nerve-degradation-family");


/**
 * W1110-A15 — teardown for the 30 s resource poll (shutdown / test isolation).
 * Idempotent: returns false when nothing was armed. Without this the only
 * reference to the armed handle was module-private, so no caller could ever
 * release it.
 * @returns {boolean} true when an armed handle was cleared
 */
function disposeResourceGuard() {
  if (!_resourceGuardTimer) return false;
  clearInterval(_resourceGuardTimer);
  _resourceGuardTimer = null;
  return true;
}

module.exports = {
  _touchStreamActivity,
  wireResourceGuard,
  disposeResourceGuard,
  wireQuotaWatch,
  wireSelfHealingWatchdog,
  wireGracefulDegradation,
  wireChaosAndPredictive,
  _recordLatency,
  _availableMemory,
};
