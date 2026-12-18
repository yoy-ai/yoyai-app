/**
 * NerveEndpoints — endpoint wiring groups
 *
 * [AME u308 2026-11-04] Byte-verbatim carve from nerve-endpoints.js (lines 157-733).
 * Endpoint wiring functions moved here unchanged; the orchestrator
 * (wireNerveEndpoints) and the stream endpoint stay in nerve-endpoints.js
 * and call these by name (module-scope destructuring).
 */
const logger = require("../runtime/logger.js");
const { nerveBus, STATUS } = require("./nerve-bus");

// ── [W1110-A14 2026-11-10] Bounded degrade trail for this module's own wiring
// failures. The nerve bus is the self-monitoring organ: its own wiring was the
// one class of death it could not report. Five expected-path catches below
// (desktop notify / TTS probe / extraction router require / extraction health
// probe / integration-drift check) destroyed their error outright, so an
// endpoint could stop answering forever with nothing in any log to say why —
// the exact shape of the 25-day silent extraction starvation.
//
// Delay + bounded: these run on 60s / 1h / 6h ticks and a broken probe throws
// on EVERY tick, so a plain logger.warn would be a log flood. _trailOnce()
// returns true only the FIRST time a key fires in this process and counts the
// rest; callers keep their previous behaviour byte-for-byte (same heartbeat,
// same return value) — only the death becomes visible.
const _trailSeen = new Set();
const _trailCounts = Object.create(null);

function _trailOnce(key) {
  _trailCounts[key] = (_trailCounts[key] || 0) + 1;
  if (_trailSeen.has(key)) return false;
  _trailSeen.add(key);
  return true;
}

// ONE owner for the plugin-tool prefix gate (hand-copied in both arms before).
const _PLUGIN_PREFIXES = ["mcp_", "cli-", "ai-"];
const _isPluginTool = (n) => typeof n === "string" && _PLUGIN_PREFIXES.some((p) => n.startsWith(p));

// Single owner for the recoveryFn failure envelope (4 sites below).
const _nerveFail = (e) => ({ success: false, error: e.message });

// Single owner for the "call through → heartbeat on success → report the throw
// on the bus → rethrow" wrapper. Six hand-copied bodies pre-edit: the 4 memory
// methods (via _wrapMemMethod), store.getSession, store.search, embedding
// embed/embedBatch and smart-monitor runRoutine.
//
// `shape` is EXPLICIT, never inferred from the return value: store.getSession
// and store.search are called by callers WITHOUT await, so wrapping them in an
// async function would silently turn their return value into a Promise. Every
// other site was already async-wrapped, so callers already received a Promise
// and those must keep returning one.
// beat/err may be a plain object or a function of the call args (embedBatch
// reports args[0].length; runRoutine stamps Date.now() at beat time).
function _wrapBus(target, method, busName, { beat, err, shape = "async" }) {
  const orig = target?.[method]?.bind(target);
  if (typeof orig !== "function") return;
  const meta = (m, args) => (typeof m === "function" ? m(args) : m);

  if (shape === "sync") {
    target[method] = (...args) => {
      let result;
      try {
        result = orig(...args);
      } catch (e) {
        nerveBus.error(busName, e, meta(err, args));
        throw e;
      }
      nerveBus.heartbeat(busName, meta(beat, args));
      return result;
    };
    return;
  }

  target[method] = async (...args) => {
    try {
      const result = await orig(...args);
      nerveBus.heartbeat(busName, meta(beat, args));
      return result;
    } catch (e) {
      nerveBus.error(busName, e, meta(err, args));
      throw e;
    }
  };
}

// ── 2. Smart Router Endpoint ────────────────────────────────────────────

function wireSmartRouterEndpoint(relay) {
  if (!relay.smartRouter) return;

  nerveBus.register("smart-router", {
    heartbeatTimeoutMs: 180_000,
    recoveryFn: async () => {
      if (relay.smartRouter && typeof relay.smartRouter.resetAll === "function") {
        relay.smartRouter.resetAll();
        return { success: true };
      }
      return { success: false, error: "No resetAll method" };
    },
  });

  const origResolve = relay.smartRouter.resolve?.bind(relay.smartRouter);
  if (origResolve) {
    relay.smartRouter.resolve = (...args) => {
      const result = origResolve(...args);
      if (result) nerveBus.heartbeat("smart-router", { activeRoute: result });
      return result;
    };
  }

  const origNotify = relay._notifyDesktop?.bind(relay);
  if (origNotify) {
    relay._notifyDesktop = (event, data) => {
      if (event === "failover" && data) {
        nerveBus.error("smart-router", `Failover: ${data.from} → ${data.to}`, {
          from: data.from,
          to: data.to,
          error: data.error,
        });
      }
      return origNotify(event, data);
    };
  }
}

// ── 3. Scheduler Endpoint ───────────────────────────────────────────────

function wireSchedulerEndpoint(relay) {
  if (!relay.scheduler) {
    nerveBus.register("scheduler", { heartbeatTimeoutMs: 300_000, dependsOn: ["stream"] });
    return;
  }

  nerveBus.register("scheduler", {
    heartbeatTimeoutMs: 300_000,
    dependsOn: ["stream"],
    recoveryFn: async () => {
      // Re-arm every active timer from the persisted store. Mirrors startup
      // _restoreScheduledTasks() — clears stuck setTimeout refs and reschedules
      // overdue tasks (fires in 1min instead of silently skipping).
      const sched = relay.scheduler;
      if (!sched || typeof sched._restoreScheduledTasks !== "function") {
        return { success: false, error: "scheduler not available" };
      }
      try {
        // Clear existing armed timers to avoid double-fire
        if (sched._timers) {
          for (const t of sched._timers.values()) clearTimeout(t);
          sched._timers.clear();
        }
        sched._restoreScheduledTasks();
        return { success: true, note: "All timers re-armed from store" };
      } catch (e) {
        return _nerveFail(e);
      }
    },
  });

  const scheduler = relay.scheduler;
  if (scheduler.on) {
    scheduler.on("task-executed", (task) => {
      nerveBus.heartbeat("scheduler", { lastTask: task?.id || "unknown" });
    });
    scheduler.on("task-execution-failed", (task, error) => {
      nerveBus.error("scheduler", error, { taskId: task?.id });
    });
  }
}

// ── 4. Memory System Endpoint (v2 — wraps ALL operations) ──────────────

function wireMemoryEndpoint(relay) {
  if (!relay.memorySystem) return;

  // v2: Memory is a passive store. Long timeout, NO auto-recovery on stale.
  // Re-initializing memory mid-operation causes real crashes.
  nerveBus.register("memory", {
    heartbeatTimeoutMs: 600_000, // 10 minutes — passive store, idle is normal
    recoveryFn: async () => {
      if (relay.memorySystem && typeof relay.memorySystem.initialize === "function") {
        try {
          await relay.memorySystem.initialize();
          return { success: true };
        } catch (e) {
          return _nerveFail(e);
        }
      }
      return { success: false, error: "Cannot reinitialize" };
    },
  });

  const mem = relay.memorySystem;

  // Helper: wrap a method to heartbeat on success, error on failure
  function _wrapMemMethod(methodName) {
    _wrapBus(mem, methodName, "memory", { beat: { type: methodName }, err: { method: methodName } });
  }

  // Wrap ALL memory operations — not just save
  _wrapMemMethod("saveConversation");
  _wrapMemMethod("searchMemory");
  _wrapMemMethod("answerWithMemory");
  _wrapMemMethod("getSession");

  // Also wrap store-level methods if they exist. shape:"sync" — these two are
  // called without await, so they must keep returning the raw value.
  if (mem._store) {
    const store = mem._store;
    _wrapBus(store, "getSession", "memory", {
      beat: { type: "getSession" },
      err: { method: "store.getSession" },
      shape: "sync",
    });
    _wrapBus(store, "search", "memory", {
      beat: { type: "store.search" },
      err: { method: "store.search" },
      shape: "sync",
    });
  }

  // Monitor embedding service
  if (mem.embeddingService) {
    nerveBus.register("embedding", {
      heartbeatTimeoutMs: 600_000, // 10 minutes — passive service
      dependsOn: ["memory"],
      recoveryFn: async () => {
        // LocalEmbedder auto-restarts its child on crash (with cooldown), but a
        // give-up state (5 consecutive crashes) or killed child needs a nudge.
        // initialize() is idempotent: if healthy it's a no-op; if dead it respawns.
        try {
          const le = require("../memory/local-embedder");
          if (le && typeof le.initialize === "function") {
            await le.initialize();
            return { success: true, note: "local-embedder re-initialized" };
          }
          return { success: false, error: "local-embedder module unavailable" };
        } catch (e) {
          return _nerveFail(e);
        }
      },
    });

    const emb = mem.embeddingService;

    _wrapBus(emb, "embed", "embedding", { beat: { type: "embed" }, err: { method: "embed" } });
    _wrapBus(emb, "embedBatch", "embedding", {
      beat: (args) => ({ type: "embedBatch", count: args[0]?.length || 0 }),
      err: { method: "embedBatch" },
    });
  }
}

// ── 5. Context Endpoint ─────────────────────────────────────────────────

function wireContextEndpoint(relay) {
  // No-op: legacy contextManager removed. ACO v2 governs context window directly.
}

// ── 6. Timer Monitor ────────────────────────────────────────────────────

function wireTimerMonitor(relay) {
  nerveBus.register("timers", { heartbeatTimeoutMs: 90_000 });

  const origSetInterval = global.setInterval;
  const activeTimers = new Map();

  global.setInterval = (fn, interval, ...args) => {
    const id = origSetInterval(function () {
      try {
        nerveBus.heartbeat("timers", { count: activeTimers.size });
        const r = fn.apply(this, args);
        if (r && typeof r.catch === "function") {
          r.catch((e) => nerveBus.error("timers", e));
        }
        return r;
      } catch (e) {
        nerveBus.error("timers", e);
        throw e;
      }
    }, interval);

    activeTimers.set(id, { interval, createdAt: Date.now() });
    return id;
  };

  const origClearInterval = global.clearInterval;
  global.clearInterval = (id) => {
    activeTimers.delete(id);
    return origClearInterval(id);
  };
}

// ── Notification Bridge ─────────────────────────────────────────────────

function wireNotificationBridge(relay) {
  nerveBus.on("status-change", ({ name, from, to, error }) => {
    const level = to === STATUS.FAILED ? "error" : to === STATUS.DEGRADED ? "warn" : "info";
    logger[level](
      `[NerveBus] ${to === STATUS.HEALTHY ? "✅" : to === STATUS.DEGRADED ? "🟡" : "🔴"} ${name}: ${from} → ${to}${error ? ` — ${error}` : ""}`,
    );

    // Notify desktop UI if available
    if (relay._notifyDesktop) {
      try {
        relay._notifyDesktop("nerve-status", { name, from, to, error });
      } catch (e) {
        // [W1110-A14] A dead desktop channel used to look exactly like a quiet
        // nerve bus: the status event vanished with the stack and the UI badge
        // silently froze. Bounded to one warn per process.
        if (_trailOnce("notify-status")) {
          logger.warn("[NerveEndpoints] nerve-status UI notify dropped — desktop channel dead:", e?.message || e);
        }
      }
    }
  });

  nerveBus.on("recovery-start", ({ name, attempt }) => {
    logger.warn(`[NerveBus] 🔧 Auto-recovery starting for "${name}" (attempt ${attempt})`);
  });

  nerveBus.on("recovered", ({ name, to, attempt }) => {
    logger.info(`[NerveBus] ✅ "${name}" recovered on attempt ${attempt}`);
  });

  nerveBus.on("stale", ({ name, elapsed, threshold }) => {
    logger.debug(
      `[NerveBus] ⏳ "${name}" idle for ${Math.round(elapsed / 1000)}s (threshold: ${Math.round(threshold / 1000)}s) — degraded, not failed`,
    );
  });
}

// ── 7. Voice/TTS Endpoint (v3 Wave 1) ───────────────────────────────────

function wireVoiceEndpoint(relay) {
  nerveBus.register("voice", {
    heartbeatTimeoutMs: 600_000, // 10 min — passive service, only active on TTS use
    recoveryFn: async () => {
      // Kokoro worker already has its own auto-restart with exponential backoff.
      // We just report the state — the worker handles its own recovery.
      // But if health monitor detects it's down, we signal YOY to inform the user.
      return { success: true, note: "TTS worker manages own restart. OS Voice is always available as fallback." };
    },
  });

  // Monitor Kokoro worker state via Electron IPC (main process owns the worker)
  const { BrowserWindow } = require("electron");

  // Poll voice state every 60s — query main process for TTS status
  const voiceCheckInterval = setInterval(async () => {
    const kokoroReady = false;
    const kokoroLoading = false;
    try {
      const wins = BrowserWindow.getAllWindows();
      if (wins.length > 0) {
        const status = await wins[0].webContents.executeJavaScript("window._ttsStatus || null", true).catch(() => null);
        // Fallback: check if IPC invoke works via preload bridge
      }
    } catch (e) {
      // IPC not available — assume voice is available (OS Voice always works)
      // [W1110-A14] ...but not silently: a probe that throws on every 60s tick
      // used to leave no trace, so "OS voice is ready" was unfalsifiable.
      if (_trailOnce("voice-probe")) {
        logger.warn("[NerveEndpoints] voice probe threw — OS-voice readiness still reported:", e?.message || e);
      }
    }
    // Always signal that OS Voice fallback is available
    nerveBus.heartbeat("voice", { engine: "os-voice", state: "ready", kokoroReady, kokoroLoading });
  }, 60_000);
  if (voiceCheckInterval.unref) voiceCheckInterval.unref();
}

// ── 8. Channels Endpoint (v3 Wave 1) ─────────────────────────────────────

function wireChannelEndpoint(relay) {
  nerveBus.register("channels", {
    heartbeatTimeoutMs: 300_000, // 5 min — channels should report at least every 2 min (interval below must be < timeout)
    recoveryFn: async () => {
      // Attempt to reconnect any dead channels
      if (relay.messageHandlers && relay.messageHandlers.size > 0) {
        const activeChannels = [...relay.messageHandlers.keys()];
        return {
          success: true,
          channels: activeChannels,
          note: "Channels are passive — reconnection handled by individual adapters.",
        };
      }
      return { success: true, note: "No active channels" };
    },
  });

  // Heartbeat when a message is received from any channel
  const origHandleMessage = relay._processMessage?.bind(relay);
  if (origHandleMessage) {
    relay._processMessage = async (...args) => {
      const channelName = args[0]?.originChannel || args[0]?.channel || "desktop";
      nerveBus.heartbeat("channels", {
        lastChannel: channelName,
        activeChannels: relay.messageHandlers ? [...relay.messageHandlers.keys()] : [],
      });
      return origHandleMessage(...args);
    };
  }

  // Check channel connectivity every 5 min
  const channelCheckInterval = setInterval(() => {
    if (relay.messageHandlers && relay.messageHandlers.size > 0) {
      const channels = [...relay.messageHandlers.keys()];
      nerveBus.heartbeat("channels", { activeChannels: channels });
    } else {
      // No channels connected — this is fine for desktop-only mode
      nerveBus.heartbeat("channels", { activeChannels: [], note: "desktop-only mode" });
    }
  }, 120_000);
  if (channelCheckInterval.unref) channelCheckInterval.unref();
}

// ── 9. MCP Plugins Endpoint (v3 Wave 1) ──────────────────────────────────

function wireMCPPluginEndpoint(relay) {
  nerveBus.register("mcp-plugins", {
    heartbeatTimeoutMs: 600_000, // 10 min — passive, only active when plugins run
    recoveryFn: async () => {
      // MCP plugins are isolated — one crash shouldn't affect others
      return { success: true, note: "Individual plugins manage their own lifecycle." };
    },
  });

  // Monitor tool executor for plugin-related errors
  if (relay.toolExecutor) {
    const origExecute = relay.toolExecutor.execute?.bind(relay.toolExecutor);
    if (origExecute) {
      relay.toolExecutor.execute = async (...args) => {
        const toolName = args[0]?.name || args[0]?.tool || "";
        const isPluginTool = _isPluginTool(toolName);
        try {
          const result = await origExecute(...args);
          if (isPluginTool) nerveBus.heartbeat("mcp-plugins", { lastTool: toolName, status: "ok" });
          return result;
        } catch (e) {
          if (isPluginTool) nerveBus.error("mcp-plugins", e, { tool: toolName, phase: "execute" });
          throw e;
        }
      };
    }
  }
}

// ── 10. Document Generation Endpoint (v3 Wave 1) ─────────────────────────

function wireDocumentGenEndpoint(relay) {
  nerveBus.register("document-gen", {
    heartbeatTimeoutMs: 600_000, // 10 min — passive, only active when docs are generated
    recoveryFn: async () => {
      return {
        success: true,
        note: "Document generation failures are per-request. LibreOffice auto-restarts on next call.",
      };
    },
  });

  // Monitor IPC calls for document generation (these go through main.js IPC)
  // We hook into relay's onFileSaved callback to detect successful generation
  if (relay._fileSavedCallback) {
    const origCallback = relay._fileSavedCallback.bind(relay);
    relay._fileSavedCallback = (filePath, channelName) => {
      // Successful file creation = heartbeat for document-gen
      const ext = filePath.split(".").pop().toLowerCase();
      if (["docx", "pdf", "xlsx", "pptx", "odt", "ods", "csv", "png", "jpg", "svg"].includes(ext)) {
        nerveBus.heartbeat("document-gen", { lastFormat: ext, status: "ok" });
      }
      return origCallback(filePath, channelName);
    };
  }
}

// ── 13. Extraction Pipeline Endpoint (2026-09-18) ───────────────────────
// The fact-extraction pipeline starved silently for 25 days (8/24-9/18). This
// endpoint makes starvation OBSERVABLE (stale heartbeat → DEGRADED + warn
// event → prompt injection tells the agent) and FIXABLE (recoveryFn triggers
// the router re-resolve + agent setter sync — the real heal chain).
function wireExtractEndpoint(relay) {
  let router = null;
  try {
    router = require("../memory/internal-provider-router");
  } catch (e) {
    // [W1110-A14] The extraction endpoint then registers with a recoveryFn that
    // can only answer "router unavailable" — a heal chain that can never heal.
    if (_trailOnce("extract-router")) {
      logger.warn("[NerveEndpoints] extraction router unavailable — heal chain is a no-op:", e?.message || e);
    }
  }

  nerveBus.register("extraction", {
    heartbeatTimeoutMs: 3 * 86400_000, // 3 days of silence = starving
    recoveryFn: async () => {
      if (!router || typeof router.getExtractionHealth !== "function") {
        return { success: false, error: "router unavailable" };
      }
      const relayMem = relay && relay.memorySystem;
      let healed = false;
      if (relayMem && typeof relayMem.refreshProviders === "function") {
        try {
          healed =
            relayMem.refreshProviders(relayMem._providerConfig || {}, {
              skipProviderIds: relayMem._skipProviders || [],
            }) === true;
        } catch (e) {
          return _nerveFail(e);
        }
      }
      if (healed) {
        nerveBus.heartbeat("extraction", { healed: true });
      }
      return {
        success: healed,
        health: router.getExtractionHealth(),
        note: healed
          ? "provider re-resolved — next summarize() verifies"
          : "no memorySystem/refreshProviders available",
      };
    },
  });

  // Periodic check: ask the router; reflect health into the bus.
  const check = () => {
    try {
      if (!router || typeof router.getExtractionHealth !== "function") return;
      const h = router.getExtractionHealth();
      if (h && h.healthy === true) {
        nerveBus.heartbeat("extraction", { silentDays: h.silentDays || 0 });
      } else if (h && h.healthy === false && h.reason === "extraction-silent") {
        // Status stays HEALTHY until timeout — surface starving via warn event
        nerveBus.warn("extraction", `extraction silent ${h.silentDays}d — facts starving`, {
          silentDays: h.silentDays,
          reason: h.reason,
        });
      }
      // healthy === null (nothing since boot) or router-not-initialized: stay quiet
    } catch (e) {
      // [W1110-A14] Deliberately NOT a heartbeat: a throwing health probe must not
      // be able to fake freshness for a starving pipeline. Only the reason becomes
      // visible (bounded), so the next triage does not start from zero.
      if (_trailOnce("extract-health")) {
        logger.warn("[NerveEndpoints] extraction health probe threw — starvation check blind until next tick:", e?.message || e);
      }
    }
  };
  check();
  const t = setInterval(check, 6 * 3600_000); // every 6h
  if (t.unref) t.unref();
}

// ── 11. Integration Drift Endpoint (v3 Wave 1) ───────────────────────────

function wireIntegrationDriftEndpoint(relay) {
  nerveBus.register("integration-drift", {
    heartbeatTimeoutMs: 86400_000, // 24 hours — nightly check cycle
    recoveryFn: null, // Connectors are user-configured — can't auto-repair
  });

  // Wire health-drift results into NerveBus
  // health-drift.js runs during Midnight Review — we intercept its results
  if (relay.integrationManager) {
    // Heartbeat on startup
    nerveBus.heartbeat("integration-drift", {
      totalConnectors: relay.integrationManager.getConfiguredIntegrationIds?.()?.length || 0,
    });

    // The Midnight Review calls checkIntegrationHealth() — we wrap it
    const { checkIntegrationHealth } = require("../integrations/health-drift");
    // Note: checkIntegrationHealth is already called by the consolidation phase.
    // We don't re-wrap it here to avoid double-calling. Instead, we read results
    // periodically and report to NerveBus.
    const driftCheckInterval = setInterval(() => {
      try {
        const { getIntegrationHealthStatus } = require("../integrations/health-drift");
        const status = getIntegrationHealthStatus();
        const failing = Object.entries(status).filter(([, v]) => v.status !== "ok");
        if (failing.length > 0) {
          nerveBus.error("integration-drift", `${failing.length} connector(s) failing`, {
            failing: failing.map(([id, v]) => ({ id, status: v.status, error: v.error })),
          });
        } else {
          nerveBus.heartbeat("integration-drift", {
            totalChecked: Object.keys(status).length,
            allHealthy: true,
          });
        }
      } catch (e) {
        // Silent — drift module might not be initialized yet. [W1110-A14] Bounded:
        // an hourly throw means connector drift is unobservable forever.
        if (_trailOnce("drift-check")) {
          logger.warn("[NerveEndpoints] integration-drift check threw — connector drift unobservable:", e?.message || e);
        }
      }
    }, 3600_000); // Check every hour
    if (driftCheckInterval.unref) driftCheckInterval.unref();
  }
}

// ── 12. Smart Monitor Endpoint (v3 Wave 1) ───────────────────────────────

function wireSmartMonitorEndpoint(relay) {
  nerveBus.register("smart-monitor", {
    heartbeatTimeoutMs: 3600_000, // 1 hour — monitors run on long cycles
    recoveryFn: async () => {
      // Re-initialize smart monitor timers
      try {
        const { updateMonitorConfig } = require("../runtime/routine-agent/smart-monitor");
        if (relay.config) updateMonitorConfig(relay.config);
        return { success: true };
      } catch (_) {
        return { success: false, error: "Cannot reinitialize smart monitor" };
      }
    },
  });

  // Heartbeat when smart monitor fires successfully
  if (relay.routineAgent) {
    _wrapBus(relay.routineAgent, "runRoutine", "smart-monitor", {
      beat: () => ({ lastRun: Date.now(), status: "ok" }),
      err: { phase: "runRoutine" },
    });
  }
}


module.exports = {
  // [W1110-A14] trail internals exposed for the pin test (behaviour seam, same
  // idiom as heartbeat.js _selectUpcoming/_eventStartMs).
  _trailOnce,
  _trailState: () => ({ seen: Array.from(_trailSeen), counts: { ..._trailCounts } }),
  _trailReset: () => {
    _trailSeen.clear();
    for (const k of Object.keys(_trailCounts)) delete _trailCounts[k];
  },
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
};
