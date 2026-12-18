const { createTaskEnvelope } = require("./runtime-types");

function normalizeTurnInput(input = {}) {
  return createTaskEnvelope({
    requestId: input.requestId,
    sessionId: input.sessionId,
    source: input.source || input.channel || "desktop",
    channel: input.channel || input.source || "desktop",
    userId: input.userId,
    chatId: input.chatId,
    text: input.text || input.rawUserInput || "",
    normalizedInput: input.text || input.normalizedInput || input.rawUserInput || "",
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    metadata: input.metadata || {},
  });
}

module.exports = { normalizeTurnInput };
