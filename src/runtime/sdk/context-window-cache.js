"use strict";

const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
// [AME C274] Extracted verbatim from agent.js _runInner §1a (L828-850) —
// three-tier context-window cache for GraduatedSummarizer v3:
//   1. registryClient.getContextWindowSync (live registry)
//   2. registryLoader.findModel (unified registry file)
//   3. safe default 1M (see context-defaults.js)
// Zero behaviour change: pure cache-population, never blocks, never throws.

const registryLoader = require("../../ai/registry-loader");

function cacheContextWindow(agent, model, modelName) {
  if (!agent) return;
  // Look up the model's context window from the registry so proportion-based
  // compression scales with the actual model capacity (128K vs 1M vs 8K).
  if (agent.registryClient?.getContextWindowSync) {
    const cw = agent.registryClient.getContextWindowSync(model);
    if (cw) {
      agent._contextWindow = cw;
      agent._contextWindowSource = "registry-client";
    }
  }
  // Fallback: Unified AI Model Registry (single source of truth)
  if (!agent._contextWindow) {
    const regResult = registryLoader.findModel(modelName || model);
    if (regResult?.contextWindow && regResult.contextWindow > 0) {
      agent._contextWindow = regResult.contextWindow;
      agent._contextWindowSource = "registry-loader";
    }
  }
  // Final fallback: safe default
  if (!agent._contextWindow) {
    agent._contextWindow = DEFAULT_CONTEXT_WINDOW;
    agent._contextWindowSource = "default";
  }
}

module.exports = { cacheContextWindow };
