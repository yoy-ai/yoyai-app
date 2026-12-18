/**
 * cascade-engine.js — Truth Hierarchy + Partial Cascade for YOY NeuroMap
 *
 * When facts contradict (probe says X, memory says Y), this engine:
 * 1. Resolves which fact wins (Truth Hierarchy — 5 authority levels)
 * 2. Propagates the correction to all affected subsystems (Partial Cascade)
 * 3. Logs the transition (Transition Journal entry)
 *
 * Cascade Modes (Piaget-inspired):
 *   ASSIMILATE  — small change, high confidence → auto-fix all subsystems
 *   ACCOMMODATE — medium change → LLM proposes, user confirms
 *   REMAP       — major change → old and new coexist during transition
 *
 * Design principles:
 *   - PARTIAL cascade: update what succeeds, log failures, retry next cycle
 *   - Zero regex: uses structured data + LLM (multilanguage safe)
 *   - EventBus connected: emits cascade:triggered, fact:contradicted
 *   - No duplication: extends CurrentTruthResolver, doesn't replace it
 */

const { memoryEventBus, Events } = require("../memory-event-bus");

// ── Truth Hierarchy Levels ──────────────────────────────────────────────────
const TruthLevel = Object.freeze({
  SINGLE_OBSERVATION: 1, // One-time fact, lowest authority
  CONSOLIDATED: 2, // Cross-session pattern
  LLM_VERIFIED: 3, // LLM verified the fact
  ENVIRONMENTAL_PROBE: 4, // Probe detected the change
  USER_STATEMENT: 5, // Direct user statement, highest authority
});

// ── Cascade Modes ───────────────────────────────────────────────────────────
const CascadeMode = Object.freeze({
  ASSIMILATE: "assimilate", // Auto-fix, high confidence, small scope
  ACCOMMODATE: "accommodate", // Propose to user, medium confidence
  REMAP: "remap", // Coexist during transition, any confidence
});

// ── Cascade Target Priority Order ───────────────────────────────────────────
const CASCADE_TARGETS = [
  { id: "domain-knowledge", method: "updateFact", critical: true },
  { id: "capsule-store", method: "reinforceCapsule", critical: false },
  { id: "consolidation", method: "refreshSummary", critical: false },
  { id: "memory-keeper", method: "flagForReindex", critical: false },
  { id: "knowledge-md", method: "rewriteSection", critical: false },
  { id: "context-cache", method: "invalidatePrompt", critical: true },
  { id: "warrior-wakeup", method: "flagStale", critical: false },
  { id: "session-summaries", method: "amendSummary", critical: false },
  { id: "core-identity", method: "remapField", critical: false },
  { id: "tool-config", method: "assimilateTool", critical: false },
];

class CascadeEngine {
  /**
   * @param {object} deps — injected dependencies (no tight coupling)
   * @param {object} deps.domainKnowledgeStore [legacy] — never provided in Pure DCI
   * @param {object} deps.truthResolver — CurrentTruthResolver instance
   * @param {object} deps.eventBus — MemoryEventBus (defaults to singleton)
   * @param {object} deps.logger — console or custom logger
   */
  constructor(deps = {}) {
    this._domainStore = deps.domainKnowledgeStore || null;
    this._truthResolver = deps.truthResolver || null;
    this._eventBus = deps.eventBus || memoryEventBus;
    this._logger = deps.logger || console;

    // Cascade history for diagnostics (last 50)
    this._history = [];
    this._maxHistory = 50;

    // Pending accommodation proposals (waiting for user confirmation)
    this._pendingProposals = new Map();

    // Target handlers — registered by subsystems at init time
    this._targetHandlers = new Map();

    // Stats
    this._stats = {
      assimilated: 0,
      accommodated: 0,
      remapped: 0,
      partialFailures: 0,
      totalTargetsUpdated: 0,
    };
  }

  // ── Initialization ──────────────────────────────────────────────────────

  /**
   * Register a cascade target handler.
   * Each subsystem registers itself during init — no tight coupling.
   * @param {string} targetId — matches CASCADE_TARGETS[].id
   * @param {function} handler — async (mode, factKey, oldValue, newValue, meta) => boolean
   */
  registerTarget(targetId, handler) {
    if (typeof handler !== "function") {
      this._logger.warn?.(`[CascadeEngine] Invalid handler for ${targetId}`);
      return;
    }
    this._targetHandlers.set(targetId, handler);
  }

  // ── Truth Resolution ────────────────────────────────────────────────────

  /**
   * Resolve a contradiction between two facts.
   * @param {object} contradiction
   * @param {string} contradiction.key — fact key (e.g., "user.timezone")
   * @param {*} contradiction.existingValue — what's currently stored
   * @param {*} contradiction.newValue — what the source says now
   * @param {number} contradiction.existingLevel — TruthLevel of existing
   * @param {number} contradiction.newLevel — TruthLevel of new
   * @param {number} contradiction.confidence — 0-1 confidence in the new value
   * @param {string} contradiction.source — where the new value came from
   * @returns {object} resolution { winner, loser, mode, shouldCascade }
   */
  resolveTruth(contradiction) {
    const {
      key,
      existingValue,
      newValue,
      existingLevel = TruthLevel.CONSOLIDATED,
      newLevel = TruthLevel.SINGLE_OBSERVATION,
      confidence = 0.5,
      source = "unknown",
    } = contradiction;

    // No actual contradiction
    if (existingValue === newValue) {
      return { winner: "existing", mode: null, shouldCascade: false, reason: "values match" };
    }

    // Level comparison — higher level wins
    if (newLevel > existingLevel) {
      const mode = this._selectCascadeMode(newLevel, confidence, key);
      return {
        winner: "new",
        loser: "existing",
        key,
        oldValue: existingValue,
        newValue,
        mode,
        shouldCascade: true,
        winningLevel: newLevel,
        reason: `Level ${newLevel} > Level ${existingLevel}`,
        source,
      };
    }

    if (newLevel === existingLevel) {
      // Same level — confidence breaks the tie
      if (confidence >= 0.7) {
        const mode = this._selectCascadeMode(newLevel, confidence, key);
        return {
          winner: "new",
          loser: "existing",
          key,
          oldValue: existingValue,
          newValue,
          mode,
          shouldCascade: true,
          winningLevel: newLevel,
          reason: `Same level, high confidence (${confidence.toFixed(2)})`,
          source,
        };
      }
      return { winner: "existing", mode: null, shouldCascade: false, reason: "same level, low confidence" };
    }

    // New is lower level — keep existing
    return {
      winner: "existing",
      mode: null,
      shouldCascade: false,
      reason: `Level ${newLevel} < Level ${existingLevel}`,
    };
  }

  // ── Cascade Execution ───────────────────────────────────────────────────

  /**
   * Execute a partial cascade — update what succeeds, log failures.
   * @param {object} resolution — from resolveTruth()
   * @returns {object} cascade result { mode, success: [], failed: [], epoch }
   */
  async executeCascade(resolution) {
    const { key, oldValue, newValue, mode, source } = resolution;
    const cascadeId = `cascade-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const result = {
      id: cascadeId,
      mode,
      key,
      oldValue,
      newValue,
      source,
      success: [],
      failed: [],
      skipped: [],
      epoch: this._eventBus.epoch,
      timestamp: new Date().toISOString(),
    };

    // Emit cascade started
    this._eventBus.emit(Events.CASCADE_TRIGGERED, {
      id: cascadeId,
      mode,
      key,
      source,
    });

    // Pause event bus during cascade to avoid cascading events
    this._eventBus.pause();

    try {
      for (const target of CASCADE_TARGETS) {
        const handler = this._targetHandlers.get(target.id);
        if (!handler) {
          result.skipped.push({ target: target.id, reason: "no handler registered" });
          continue;
        }

        try {
          const updated = await handler(mode, key, oldValue, newValue, {
            source,
            cascadeId,
            confidence: resolution.confidence,
          });

          if (updated) {
            result.success.push(target.id);
            this._stats.totalTargetsUpdated++;
          } else {
            result.skipped.push({ target: target.id, reason: "handler returned false" });
          }
        } catch (err) {
          result.failed.push({ target: target.id, error: err.message || String(err) });
          this._logger.warn?.(`[CascadeEngine] Target ${target.id} failed: ${err.message}`);

          // Critical target failure → log but continue (partial cascade)
          if (target.critical) {
            this._stats.partialFailures++;
          }
        }
      }
    } finally {
      // Always resume event bus
      this._eventBus.resume(true);
    }

    // Record in history
    this._recordCascade(result);

    // Update stats
    if (mode === CascadeMode.ASSIMILATE) this._stats.assimilated++;
    else if (mode === CascadeMode.ACCOMMODATE) this._stats.accommodated++;
    else if (mode === CascadeMode.REMAP) this._stats.remapped++;

    return result;
  }

  // ── Probe Mismatch Handler ──────────────────────────────────────────────

  /**
   * Handle a PROBE_ENVIRONMENT event from EnvProbes.
   * Resolves the contradiction and cascades if needed.
   * @param {object} probeResult — from env-probes mismatch
   * @returns {object|null} cascade result or null if no cascade needed
   */
  async handleProbeMismatch(probeResult) {
    const { probe, expected, actual, detail } = probeResult;

    // Map probe type to truth levels
    const probeLevelMap = {
      timezone: TruthLevel.ENVIRONMENTAL_PROBE,
      hardware: TruthLevel.ENVIRONMENTAL_PROBE,
      filesystem: TruthLevel.ENVIRONMENTAL_PROBE,
      "git-remote": TruthLevel.ENVIRONMENTAL_PROBE,
      network: TruthLevel.ENVIRONMENTAL_PROBE,
      tools: TruthLevel.ENVIRONMENTAL_PROBE,
    };

    const newLevel = probeLevelMap[probe] || TruthLevel.ENVIRONMENTAL_PROBE;

    const contradiction = {
      key: `env.${probe}`,
      existingValue: expected,
      newValue: actual,
      existingLevel: TruthLevel.CONSOLIDATED, // stored facts are level 2
      newLevel,
      confidence: 0.95, // probes are high confidence
      source: `probe:${probe}`,
      detail,
    };

    const resolution = this.resolveTruth(contradiction);

    if (!resolution.shouldCascade) {
      this._logger.info?.(`[CascadeEngine] Probe ${probe}: no cascade needed (${resolution.reason})`);
      return null;
    }

    // For ASSIMILATE mode — just do it
    if (resolution.mode === CascadeMode.ASSIMILATE) {
      return await this.executeCascade(resolution);
    }

    // For ACCOMMODATE — create a proposal for user confirmation
    if (resolution.mode === CascadeMode.ACCOMMODATE) {
      const proposalId = `proposal-${Date.now()}`;
      this._pendingProposals.set(proposalId, {
        ...resolution,
        probe,
        createdAt: Date.now(),
      });

      this._logger.info?.(
        `[CascadeEngine] Probe ${probe}: accommodation proposal ${proposalId} created. ` +
          `"${expected}" → "${actual}". Awaiting user confirmation.`,
      );

      return {
        proposalId,
        mode: CascadeMode.ACCOMMODATE,
        key: `env.${probe}`,
        oldValue: expected,
        newValue: actual,
        status: "pending_user_confirmation",
        message: `Detected environment change: ${probe} changed from "${expected}" to "${actual}". Apply to all memory systems?`,
      };
    }

    // For REMAP — execute with both values preserved
    return await this.executeCascade(resolution);
  }

  /**
   * Confirm a pending accommodation proposal.
   * @param {string} proposalId
   * @returns {object|null} cascade result
   */
  async confirmProposal(proposalId) {
    const proposal = this._pendingProposals.get(proposalId);
    if (!proposal) {
      this._logger.warn?.(`[CascadeEngine] Unknown proposal: ${proposalId}`);
      return null;
    }

    this._pendingProposals.delete(proposalId);
    return await this.executeCascade(proposal);
  }

  /**
   * Reject a pending accommodation proposal.
   * @param {string} proposalId
   */
  rejectProposal(proposalId) {
    const proposal = this._pendingProposals.get(proposalId);
    if (!proposal) return;
    this._pendingProposals.delete(proposalId);
    this._logger.info?.(`[CascadeEngine] Proposal ${proposalId} rejected by user.`);
  }

  /**
   * Get all pending proposals (for UI display).
   * @returns {Array}
   */
  getPendingProposals() {
    return Array.from(this._pendingProposals.entries()).map(([id, proposal]) => ({
      id,
      key: proposal.key,
      oldValue: proposal.oldValue,
      newValue: proposal.newValue,
      probe: proposal.probe,
      createdAt: proposal.createdAt,
      message: `Environment change detected: ${proposal.probe} changed from "${proposal.oldValue}" to "${proposal.newValue}". Apply?`,
    }));
  }

  // ── User Statement Handler ──────────────────────────────────────────────

  /**
   * Handle a direct user statement that contradicts stored knowledge.
   * User statements are level 5 (highest authority) — always wins.
   * @param {string} key — fact key
   * @param {string} newValue — what the user said
   * @param {string} source — message context
   * @returns {object|null} cascade result
   */
  async handleUserCorrection(key, newValue, source = "user-statement") {
    if (!this._domainStore) return null;

    // Find existing fact
    const domains = this._domainStore.listDomains();
    let existingValue = null;
    let foundDomain = null;

    for (const domain of domains) {
      const facts = this._domainStore.getDomainFacts(domain);
      for (const fact of facts) {
        if (fact.key === key || this._keyMatches(fact, key)) {
          existingValue = fact.fact;
          foundDomain = domain;
          break;
        }
      }
      if (existingValue) break;
    }

    if (!existingValue || existingValue === newValue) return null;

    const resolution = this.resolveTruth({
      key,
      existingValue,
      newValue,
      existingLevel: TruthLevel.CONSOLIDATED,
      newLevel: TruthLevel.USER_STATEMENT,
      confidence: 1.0,
      source,
    });

    if (resolution.shouldCascade) {
      return await this.executeCascade(resolution);
    }

    return null;
  }

  // ── Diagnostics ─────────────────────────────────────────────────────────

  getStats() {
    return {
      ...this._stats,
      pendingProposals: this._pendingProposals.size,
      registeredTargets: this._targetHandlers.size,
      historySize: this._history.length,
    };
  }

  getCascadeHistory(lastN = 20) {
    return this._history.slice(-lastN);
  }

  // ── Internal ────────────────────────────────────────────────────────────

  /**
   * Select cascade mode based on truth level and confidence.
   * @private
   */
  _selectCascadeMode(level, confidence, key) {
    // User statement + high confidence → ASSIMILATE (user is always right)
    if (level === TruthLevel.USER_STATEMENT && confidence >= 0.9) {
      return CascadeMode.ASSIMILATE;
    }

    // Environmental probe + high confidence → ASSIMILATE
    if (level === TruthLevel.ENVIRONMENTAL_PROBE && confidence >= 0.9) {
      return CascadeMode.ASSIMILATE;
    }

    // Any level + medium confidence → ACCOMMODATE
    if (confidence >= 0.5) {
      return CascadeMode.ACCOMMODATE;
    }

    // Low confidence or major key → REMAP
    const majorKeys = ["user.name", "user.location", "user.timezone"];
    if (majorKeys.some((k) => key.includes(k)) || confidence < 0.5) {
      return CascadeMode.REMAP;
    }

    return CascadeMode.ACCOMMODATE;
  }

  /**
   * Check if a fact's content matches a key.
   * @private
   */
  _keyMatches(fact, key) {
    const factLower = (fact.fact || "").toLowerCase().trim();
    const keyLower = (key || "").toLowerCase().trim();
    // Guard: empty strings would make includes("") match every fact.
    if (!factLower || !keyLower) return false;
    return factLower.includes(keyLower) || keyLower.includes(factLower);
  }

  /**
   * Record cascade in history.
   * @private
   */
  _recordCascade(result) {
    this._history.push(result);
    if (this._history.length > this._maxHistory) {
      this._history = this._history.slice(-this._maxHistory);
    }
  }
}

module.exports = {
  CascadeEngine,
};
