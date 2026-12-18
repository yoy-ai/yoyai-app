function createRuntimeBudget(overrides = {}) {
  return {
    maxSteps: Number.isFinite(overrides.maxSteps) ? overrides.maxSteps : 2,
    maxToolCalls: Number.isFinite(overrides.maxToolCalls) ? overrides.maxToolCalls : 3,
    maxReplans: Number.isFinite(overrides.maxReplans) ? overrides.maxReplans : 0,
    maxRuntimeMs: Number.isFinite(overrides.maxRuntimeMs) ? overrides.maxRuntimeMs : 60000,
    maxFailuresPerStep: Number.isFinite(overrides.maxFailuresPerStep) ? overrides.maxFailuresPerStep : 2,
    maxCostUsd: Number.isFinite(overrides.maxCostUsd) ? overrides.maxCostUsd : null,
  };
}

function createTaskEnvelope(input = {}) {
  return {
    requestId: input.requestId || `req_${Date.now()}`,
    sessionId: input.sessionId || "default",
    source: input.source || "desktop",
    channel: input.channel || input.source || "desktop",
    userId: input.userId || null,
    chatId: input.chatId || null,
    rawUserInput: String(input.rawUserInput || input.text || ""),
    normalizedInput: String(input.normalizedInput || input.text || ""),
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    inferredIntent: input.inferredIntent || "general_assistance",
    modality: input.modality || "chat",
    complexity: input.complexity || "simple",
    risk: input.risk || "low",
    autonomyMode: input.autonomyMode || "direct",
    requiresPlan: !!input.requiresPlan,
    requiresApproval: !!input.requiresApproval,
    metadata: input.metadata || {},
  };
}

function createTask(step = {}) {
  return {
    id: step.id || `task_${Date.now()}`,
    sessionId: step.sessionId || "default",
    source: step.source || "desktop",
    channel: step.channel || step.source || "desktop",
    goal: step.goal || "",
    mode: step.mode || "direct",
    status: step.status || "created",
    state: step.state || "created",
    envelope: step.envelope || null,
    plan: step.plan || null,
    currentStepId: step.currentStepId || null,
    checkpoints: Array.isArray(step.checkpoints) ? step.checkpoints : [],
    outputs: Array.isArray(step.outputs) ? step.outputs : [],
    approvals: Array.isArray(step.approvals) ? step.approvals : [],
    trace: Array.isArray(step.trace) ? step.trace : [],
    budget: createRuntimeBudget(step.budget),
    createdAt: step.createdAt || new Date().toISOString(),
    updatedAt: step.updatedAt || new Date().toISOString(),
  };
}

module.exports = {
  createRuntimeBudget,
  createTaskEnvelope,
  createTask,
};
