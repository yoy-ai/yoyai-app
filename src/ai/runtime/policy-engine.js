const { createRuntimeBudget } = require("./runtime-types");

class PolicyEngine {
  evaluate(envelope = {}) {
    const risk = envelope.risk || "low";
    const complexity = envelope.complexity || "simple";

    const budget =
      complexity === "simple"
        ? createRuntimeBudget({ maxSteps: 2, maxToolCalls: 3, maxRuntimeMs: 60000 })
        : complexity === "medium"
          ? createRuntimeBudget({ maxSteps: 6, maxToolCalls: 10, maxRuntimeMs: 180000, maxReplans: 1 })
          : createRuntimeBudget({ maxSteps: 10, maxToolCalls: 20, maxRuntimeMs: 300000, maxReplans: 2 });

    const requiresApproval = !!envelope.requiresApproval || risk === "high";

    return {
      risk,
      complexity,
      mode: envelope.autonomyMode || "direct",
      requiresApproval,
      allowBackground: complexity !== "simple",
      allowedTools: "all",
      blockedTools: [],
      budget,
    };
  }
}

module.exports = { PolicyEngine };
