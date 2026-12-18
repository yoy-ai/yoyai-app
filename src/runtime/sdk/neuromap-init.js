"use strict";
// [AME C309] Extracted verbatim from src/runtime/sdk/agent.js constructor wiring
// (Phase 4c EnvProbes + Phase 4d CascadeEngine + Phase 4e TransitionJournal).
// Factory form — zero `this` inside; agent.js re-binds the returned handles onto
// its own fields so downstream readers keep working unchanged.

const EnvProbes = require("./specialists/env-probes");
const { CascadeEngine } = require("./specialists/cascade-engine");
const { TransitionJournal } = require("./specialists/transition-journal");

function buildNeuroMapStack({ userDataPath, dataDir, identityCore, scm, logger }) {
  let envProbes = null;
  let cascadeEngine = null;
  let transitionJournal = null;

  // ── Phase 4c: NeuroMap EnvProbes ──
  try {
    envProbes = new EnvProbes(userDataPath, identityCore || null);
    const probeResult = envProbes.init();
    if (probeResult.seeded) {
      logger.debug("[SDK:Agent] ✅ Phase 4c EnvProbes baseline seeded");
    } else if (probeResult.mismatches.length > 0) {
      logger.debug(`[SDK:Agent] ⚠️ Phase 4c EnvProbes: ${probeResult.mismatches.length} mismatches detected`);
    } else {
      logger.debug("[SDK:Agent] ✅ Phase 4c EnvProbes initialized — all clear");
    }
    envProbes.startPeriodicCycle();
  } catch (e4c) {
    logger.debug("[SDK:Agent] Phase 4c EnvProbes (non-fatal):", e4c.message);
    envProbes = null;
  }

  // ── Phase 4d: NeuroMap CascadeEngine (Truth Hierarchy + Partial Cascade) ──
  try {
    const { memoryEventBus, Events } = require("./memory-event-bus");
    cascadeEngine = new CascadeEngine({
      truthResolver: scm?.truthResolver || null,
      eventBus: memoryEventBus,
    });

    // Register cascade targets — subsystems register their own handlers
    // Context cache invalidation via epoch (already wired from Phase 1)
    cascadeEngine.registerTarget("context-cache", async (mode, key, oldVal, newVal, meta) => {
      memoryEventBus.advanceEpoch("cascade:" + key);
      return true;
    });

    // Operational state resolver
    if (scm?.truthResolver) {
      cascadeEngine.registerTarget("operational-state", async (mode, key, oldVal, newVal, meta) => {
        if (key.startsWith("env.")) {
          scm.truthResolver.setCurrentTruth(key, newVal, {
            source: meta.source,
            confidence: meta.confidence || 0.9,
          });
          return true;
        }
        return false;
      });
    }

    // Subscribe to PROBE_ENVIRONMENT events — auto-handle mismatches
    memoryEventBus.on(Events.PROBE_ENVIRONMENT, async (probeData) => {
      try {
        const result = await cascadeEngine.handleProbeMismatch(probeData);
        if (result) {
          if (result.status === "pending_user_confirmation") {
            logger.debug(`[CascadeEngine] 🟡 Accommodation proposal: ${result.message}`);
          } else {
            logger.debug(
              `[CascadeEngine] ✅ Cascade executed: ${result.key} (${result.mode}) — ${result.success.length} targets updated, ${result.failed.length} failed`,
            );
          }
        }
      } catch (cascadeErr) {
        logger.debug("[CascadeEngine] Probe cascade error (non-fatal):", cascadeErr.message);
      }
    });

    logger.debug("[SDK:Agent] ✅ Phase 4d CascadeEngine initialized (3 targets registered)");
  } catch (e4d) {
    logger.debug("[SDK:Agent] Phase 4d CascadeEngine (non-fatal):", e4d.message);
    cascadeEngine = null;
  }

  // ── Phase 4e: NeuroMap TransitionJournal (Preplay + Transition Tracking) ──
  try {
    const genService = scm?.generativeService ? scm.generativeService : null;
    transitionJournal = new TransitionJournal(dataDir, genService);
    const tjResult = transitionJournal.init();

    if (tjResult.overdue > 0) {
      logger.debug(`[SDK:Agent] ⚠️ Phase 4e TransitionJournal: ${tjResult.overdue} overdue transitions`);
    } else {
      logger.debug(`[SDK:Agent] ✅ Phase 4e TransitionJournal initialized (${tjResult.pending} pending)`);
    }
  } catch (e4e) {
    logger.debug("[SDK:Agent] Phase 4e TransitionJournal (non-fatal):", e4e.message);
    transitionJournal = null;
  }

  return { envProbes, cascadeEngine, transitionJournal };
}

module.exports = { buildNeuroMapStack };
