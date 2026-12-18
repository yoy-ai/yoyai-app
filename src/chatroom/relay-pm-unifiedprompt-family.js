// AME C598 — Unified system prompt band, VERBATIM cut from relay.js L816-850.
// Zero behavior change: try context.js buildSystemPrompt() (single source of truth,
// always "full" tier); fall back to legacy inline personality builder only if it
// throws or returns a short (<500 char) prompt. Delegate contract:
//   in:  personality, activeModel, messageData, liveConfig, memoryContext, topicContext
//   out: system prompt string (context.js output, or inline fallback join)
//   deps(this): config, dataDir, memorySystem, _harnessStatus, _buildPersonalityPrompt
// Sole external caller: relay-prompt-methods.js _buildSystemPromptPipeline (via host delegate).
const logger = require("../runtime/logger");
const { buildSystemPrompt } = require("../runtime/sdk/context");

function applyPmUnifiedPromptMethods(proto) {
  proto._pmUnifiedPrompt = function (personality, activeModel, messageData, liveConfig, memoryContext, topicContext = null) {
    try {
      const provider = activeModel?.provider || "unknown";
      const model = activeModel?.model || "unknown";
      const prompt = buildSystemPrompt(
        this.config,
        this.dataDir || ".",
        provider,
        model,
        this.memorySystem || null,
        this._harnessStatus || null,
        {}, // fileCaps — empty, ACO handles
        "full", // always full tier — system prompt never compressed
        messageData?.text || "",
        null, // memory search handled separately
        false, // deepThinking
        topicContext, // TOPIC ISOLATION: request-bound topic overrides global AWM
      );
      if (prompt && prompt.length > 500) {
        return prompt;
      }
      logger.debug("[Relay] buildSystemPrompt returned short prompt, falling back to inline");
    } catch (e) {
      logger.debug("[Relay] buildSystemPrompt error, using inline fallback:", e.message);
    }
    // FALLBACK: Use legacy inline builder (only if context.js fails)
    const personalityPrompt = this._buildPersonalityPrompt(personality, activeModel);
    const parts = [personalityPrompt];
    if (memoryContext) parts.push(memoryContext);
    return parts.join("\n\n");
  };
}

module.exports = { applyPmUnifiedPromptMethods };
