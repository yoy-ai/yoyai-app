const logger = require("../runtime/logger.js");
/**
 * NerveEndpoints — NerveBus instrumentation wrappers for YOY subsystems.
 * Wave 2/3/4 resilience and Wave 1 endpoint families live in their own modules.
 */

const { nerveBus, STATUS, THRESHOLDS } = require("./nerve-bus");
// [AME C34] Wave 2/3/4 resilience family lives in nerve-resilience.js now
// (byte-verbatim move, r40 guards prove it). Destructured at module scope so
// the dispatcher calls and the stream latency hook keep working unchanged.
const {
  wireResourceGuard,
  wireQuotaWatch,
  wireSelfHealingWatchdog,
  wireGracefulDegradation,
  wireChaosAndPredictive,
  _recordLatency,
  _touchStreamActivity,
} = require("./nerve-resilience");
// [P0 FIX 2026-10-28] _touchStreamActivity is an explicit setter exported by
// nerve-resilience.js. The old code assigned `_lastStreamActivity = Date.now()`
// as an IMPLICIT GLOBAL, so the owning module's hang-detector never saw stream
// activity. Comment kept OUTSIDE the destructuring braces on purpose — the
// dead-import guard parses this block textually and would read a trailing
// comment as an exported identifier name.

// [Phase 3] module-level relay ref so getHealthPromptInjection can read
// the degradation chain without a relay parameter (agent.js calls it bare).
let relayRef = null;

// ── Endpoint definitions ────────────────────────────────────────────────

function wireNerveEndpoints(relay) {
  // [Phase 4] relayRef safety: heal button (qa-handlers) calls this with NO relay.
  // Old code wiped relayRef to undefined → degradation injection died silently.
  if (relay) relayRef = relay; // [Phase 3] for degradation info in prompt injection
  if (!relay) {
    // Re-arm only — never wipe state
    if (relayRef && relayRef.__nerveWired) nerveBus.start();
    return;
  }
  // [Phase 4] Double-wire guard: calling wireNerveEndpoints twice on the same
  // relay re-wrapped _processMessage/resolve/reportFailure AGAIN → double
  // error counting. Idempotent now.
  if (relay.__nerveWired) {
    logger.debug("[NerveEndpoints] Already wired — re-arming bus only");
    nerveBus.start();
    return;
  }
  relay.__nerveWired = true;

  logger.debug("[NerveEndpoints] 🔌 Wiring nerve endpoints into relay subsystems...");

  // v2 endpoints (existing — verified working)
  wireStreamEndpoint(relay);
  wireSmartRouterEndpoint(relay);
  wireSchedulerEndpoint(relay);
  wireMemoryEndpoint(relay);
  wireContextEndpoint(relay);
  wireTimerMonitor(relay);

  // v3 endpoints (Wave 1 — 6 new subsystems)
  wireVoiceEndpoint(relay);
  wireChannelEndpoint(relay);
  wireMCPPluginEndpoint(relay);
  wireDocumentGenEndpoint(relay);
  wireIntegrationDriftEndpoint(relay);
  wireSmartMonitorEndpoint(relay);
  wireExtractEndpoint(relay); // 2026-09-18: extraction heartbeat now observable

  nerveBus.start();
  wireNotificationBridge(relay);

  // Wave 3: Self-healing watchdog
  wireSelfHealingWatchdog(relay);

  // Wave 4: Graceful degradation chain
  wireGracefulDegradation(relay);

  // Wave 5: Chaos testing + predictive latency
  wireChaosAndPredictive(relay);

  // [Phase 4] Proactive detection: memory pressure + quota bursts
  wireResourceGuard(relay);
  wireQuotaWatch(relay);

  // ── Security-scan endpoint (Tier1-C PII + Tier2-3 injection telemetry) ──
  // Passive, observation-only: never heartbeats, so its status stays UNKNOWN and
  // is excluded from health reports / stale checks by design — but nerveBus.warn()
  // events ARE recorded in the nerve event log. Without this registration
  // nerveBus.warn("security-scan", ...) is silently ignored (unregistered).
  nerveBus.register("security-scan", { heartbeatTimeoutMs: 600_000, recoveryFn: null });

  logger.debug("[NerveEndpoints] ✅ All 12 nerve endpoints + watchdog + degradation + chaos + predictive active");
}

// ── 1. Stream Endpoint ──────────────────────────────────────────────────

// Single owner for the stream-call wrapping mechanism: ONE heartbeat payload
// shape and ONE error path. Per-call success extras ride the optional hook.
function _wrapStreamCall(relay, phase, orig, onSuccess) {
  return async (...args) => {
    const t0 = Date.now();
    try {
      const result = await orig(...args);
      if (onSuccess) onSuccess(Date.now() - t0);
      nerveBus.heartbeat("stream", { lastModel: relay._modelResolution?.model || "unknown" });
      return result;
    } catch (e) {
      nerveBus.error("stream", e, { phase });
      throw e;
    }
  };
}

function wireStreamEndpoint(relay) {
  nerveBus.register("stream", {
    heartbeatTimeoutMs: 120_000,
    recoveryFn: null,
  });

  const origHandleMessage = relay._processMessage?.bind(relay);
  if (origHandleMessage) {
    relay._processMessage = _wrapStreamCall(relay, "_processMessage", origHandleMessage);
  }

  const origRun = relay.yar?.run?.bind(relay.yar);
  if (origRun) {
    relay.yar.run = _wrapStreamCall(relay, "yar.run", origRun, (ms) => {
      _recordLatency("stream", ms);
      _touchStreamActivity(); // P0 FIX 2026-10-28: explicit setter (was an implicit global)
    });
  }
}

// [AME u308] Endpoint wiring groups moved to nerve-endpoints-groups.js
// (byte-verbatim carve, guards prove identity). Destructured at module scope so
// the orchestrator below keeps calling them by bare name.
const {
  wireSmartRouterEndpoint,
  wireSchedulerEndpoint,
  wireMemoryEndpoint,
  wireContextEndpoint,
  wireTimerMonitor,
  wireNotificationBridge,
  wireVoiceEndpoint,
  wireChannelEndpoint,
  wireMCPPluginEndpoint,
  wireDocumentGenEndpoint,
  wireExtractEndpoint,
  wireIntegrationDriftEndpoint,
  wireSmartMonitorEndpoint,
} = require("./nerve-endpoints-groups");

/**
 * Get formatted status for /status command.
 */
function getFormattedStatus() {
  const statuses = nerveBus.getAllStatuses();
  const lines = ["🧠 **YOY Nerve System Status**\n"];

  for (const [name, info] of Object.entries(statuses)) {
    const icon =
      info.status === "healthy" ? "🟢" : info.status === "degraded" ? "🟡" : info.status === "failed" ? "🔴" : "⚪";
    const ago = info.lastHeartbeat
      ? ` (${Math.round((Date.now() - new Date(info.lastHeartbeat).getTime()) / 1000)}s ago)`
      : "";
    lines.push(`${icon} **${name}**: ${info.status}${ago}`);
    if (info.lastError) {
      lines.push(`   Last error: ${info.lastError}`);
    }
  }

  return lines.join("\n");
}

module.exports = {
  wireNerveEndpoints,
  getFormattedStatus,
  nerveBus,
  STATUS,
  getHealthPromptInjection: () => {
    const report = nerveBus.getHealthReport();
    if (!report) return "";
    // Per-subsystem SELF-HEAL GUIDANCE — tells the LLM not just WHAT is broken
    // but HOW to recover it. This is the bridge between detection and action.
    const HEAL = {
      memory:
        "MEMORY DEGRADED — before relying on stored memories, verify with memory_read. If recall returns empty/stale, rebuild with: save a fresh memory_write of critical session facts. Tell the user memory is degraded if answers depend on it.",
      "smart-router":
        "FAILOVER DEGRADED — routing may be stuck. Avoid hammering the failing provider; prefer tools that don't need LLM calls for verification. If a call fails, do NOT retry more than once — switch task and report.",
      voice:
        "VOICE DEGRADED — TTS/STT may be unavailable. Do not promise voice output. If the user asked for speech, explain voice is temporarily down and deliver text instead.",
      channels:
        "CHANNEL DELIVERY DEGRADED — messages may be delayed or dropped on some channels. After sending important files/results, confirm delivery verbally and suggest the user check their other devices.",
      "mcp-plugins":
        "MCP PLUGINS DEGRADED — some skills may be unavailable. If a skill tool fails, fall back to built-in tools (shell_exec, file ops) instead of retrying the plugin.",
      renderer:
        "RENDERER DEGRADED — the desktop UI may be frozen or stale. Results are still processed correctly; suggest the user restart the app if the window looks stuck.",
      scheduler:
        "SCHEDULER DEGRADED — scheduled tasks may not fire. If the user relies on a reminder, state it may be missed and offer to verify manually.",
      "local-embedder":
        "EMBEDDER DEGRADED — semantic memory search is offline; keyword search still works. Memory recall may be less precise.",
      "resource-guard":
        "SYSTEM MEMORY CRITICAL — the machine is running out of RAM. STOP heavy operations now: no image/video generation, no bulk file processing, no parallel tool calls. Prefer text-only answers. If memory does not recover, warn the user to save work and restart.",
      "quota-watch":
        "API QUOTA/RATE-LIMIT STORM — providers are rejecting calls (429/quota). Do NOT retry the same provider; avoid unnecessary LLM calls; batch questions into one response. Suggest the user check Settings → API Keys if it persists.",
      relay:
        "RELAY DEGRADED — message pipeline under stress. Keep responses short and avoid heavy tool loops this turn.",
    };
    let prompt = "\n\n## YOY SYSTEM HEALTH ALERT\n";
    // [Phase 3] Degradation level tells the LLM which capability tier is active
    // (L0 Full Agent ... L6 Total Failure). Consumers: none before — now here.
    try {
      const dg = typeof relayRef !== "undefined" && relayRef?.getDegradationInfo ? relayRef.getDegradationInfo() : null;
      if (dg && dg.level > 0) {
        prompt += `**DEGRADATION MODE ACTIVE — ${dg.label} (L${dg.level}/L6)**\n${dg.description}\n`;
      }
    } catch (e) {
      // non-fatal: degradation banner is enrichment, the issue list below is the fallback — log so a broken getDegradationInfo is visible
      logger.debug(`[Nerve] degradation-level banner skipped (${e && e.message ? e.message : e})`);
    }
    prompt += "Some subsystems are degraded. Adjust behavior accordingly:\n";
    for (const issue of report.issues) {
      const guide =
        HEAL[issue.subsystem] ||
        `SUBSYSTEM '${issue.subsystem}' is ${issue.status} (${issue.consecutiveFailures} consecutive failures). Avoid features that depend on it.`;
      prompt += `- **${issue.subsystem}** [${issue.status}] — ${guide}\n`;
      if (issue.lastError) prompt += `  last error: ${String(issue.lastError).slice(0, 120)}\n`;
    }
    return prompt;
  },
};
