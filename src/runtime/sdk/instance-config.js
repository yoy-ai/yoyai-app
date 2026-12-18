"use strict";
/**
 * instance-config.js — SDKAgent instance configuration & limit resolution.
 *
 * Extracted VERBATIM from agent.js by the AME C391 knife (previously the bodies
 * of SDKAgent#updateConfig and SDKAgent#_getTierLimits).
 *
 * Contract: stateless functions — the owning SDKAgent instance is injected as
 * `agent`, so `this` ownership never leaves the caller (same shape as
 * ./specialist-wiring). agent.js keeps thin delegating methods so that
 * index.js's `super.updateConfig()` and external `agent._getTokenBudget()`
 * callers are unaffected.
 */

/**
 * Apply a partial config update onto the live SDKAgent instance.
 * Body is a verbatim move of the original SDKAgent#updateConfig.
 *
 * @param {object} agent     the SDKAgent instance (mutated in place)
 * @param {object} newConfig partial config patch
 * @param {object} deps      { setExecutor } — tool executor binder, injected
 */
function applyConfigUpdate(agent, newConfig = {}, deps = {}) {
  const setExecutor = deps.setExecutor;
  agent.config = { ...agent.config, ...newConfig };
  agent.security = newConfig.security || agent.security;
  agent.skills = newConfig.skills || agent.skills;
  agent.apiKeys = newConfig.apiKeys || agent.apiKeys;
  if (newConfig.toolExecutor) {
    agent.toolExecutor = newConfig.toolExecutor;
    setExecutor(agent.toolExecutor, agent.dataDir);
  }
  if (newConfig.memorySystem) agent.memorySystem = newConfig.memorySystem;
  // [Wave 1 Cleanup] Removed contextManager — no longer used
  // Reset token budget instance on config change (tier may have changed)
  agent._tokenBudgetInstance = null;
}

/**
 * Resolve dynamic step/timeout limits based on the user's automation tier.
 * Tier is read from config.advanced.automation.tier (UI setting):
 *   standard=30, advanced=60, unlimited=Infinity (default when unset).
 * NOTE (2026-09-23): previously ALL tiers returned Infinity — the UI tier
 * setting was silently disconnected and runaway agent loops burned cache
 * writes (contributor to the $92 cache-writes / 0%-hit incident).
 */
function resolveTierLimits(config) {
  const tier = config?.advanced?.automation?.tier || config?.automation?.tier || "unlimited";
  const maxSteps = tier === "standard" ? 30 : tier === "advanced" ? 60 : Infinity;
  // Timeouts stay unlimited — tasks run until completion; the 5 loop-safety
  // layers (stuck-loop, error-loop, rabbit-hole, tunnel-vision, sleep-loop)
  // prevent runaway loops. User-initiated abort remains the only hard stop.
  return { maxSteps, timeoutMs: Infinity };
}

module.exports = { applyConfigUpdate, resolveTierLimits };
