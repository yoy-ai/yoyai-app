const { createTask } = require("./runtime-types");

function createTaskFromEnvelope(envelope, policy) {
  return createTask({
    id: `task_${Date.now()}`,
    sessionId: envelope.sessionId,
    source: envelope.source,
    channel: envelope.channel,
    goal: envelope.normalizedInput,
    mode: envelope.autonomyMode || "direct",
    status: "created",
    state: "created",
    envelope,
    budget: policy?.budget || undefined,
  });
}

module.exports = { createTaskFromEnvelope };
