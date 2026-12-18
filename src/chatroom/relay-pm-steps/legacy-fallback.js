/**
 * relay-pm-steps/legacy-fallback.js — row 8.0 (pm-ai-pipeline) single owner.
 *
 * Byte-verbatim move of the legacy-fallback band from
 * relay-pm-pipeline.js _pmAiPipeline L396-492 @ origin/main 7d82163a
 * (2113 known-good residual; split THIS beat per handoff so no function
 * exceeds cognitive-complexity 30 — DoD (a) requires repo warning count
 * NOT to increase, so the old single 36-scoring owner is split once:
 * runLegacyFallback = key-walk half, attemptLegacyKey = key-preflight half).
 *
 * Contract (eslint-scope-derived, same as 2113): outer names allKeys,
 * engineResult, fullSystemPrompt, messageData, normalizedAttachments, aiResponse
 * + self; logger + turn-resume required at this depth (../../). Body declares
 * its own tools/model. Returns the resulting aiResponse (legacy success or
 * humanized error via self._pmHumanizeError — AME C652 owner unchanged).
 */

const logger = require("../../runtime/logger");

// ── key-preflight half: ONE key attempt — registry model → route plan →
// preflight → custom-opts → callAIWithTools → classify result.
// Returns { blocked, lastError } | { aiResponse } | { lastError }.
async function attemptLegacyKey(self, { keyEntry, model, tools, messageData, fullSystemPrompt, normalizedAttachments }) {
  const legacyRegistryModel = self.modelRegistry.getModel(keyEntry.provider, model);
  // v1.5.103: Use already normalized attachments from main path
  const legacyRoutePlan = await self.routingEngine.routeRequest({
    provider: keyEntry.provider,
    model,
    registryModel: legacyRegistryModel,
    attachments: normalizedAttachments,
  });
  const legacyPreflight = self.preflightBudgeter.buildPreflight({
    provider: keyEntry.provider,
    model,
    contextWindow:
      legacyRegistryModel?.limits?.contextWindow || self._getContextWindowForModel(keyEntry.provider, model),
    tpmHint: legacyRegistryModel?.limits?.tpmHint || null,
    systemPrompt: fullSystemPrompt,
    conversationText: "", // [Wave 1 Cleanup] Conversation handled by AI Engine separately
    userText: messageData.text || "",
    attachments: normalizedAttachments,
    routePlan: legacyRoutePlan,
  });
  if (legacyPreflight.decision === "block") {
    return { blocked: true, lastError: "Preflight blocked legacy send: " + legacyPreflight.blockers.join("; ") };
  }
  // Build customOptions from keyEntry if it has a custom endpoint
  const legacyCustomOpts = keyEntry.endpoint
    ? { endpoint: keyEntry.endpoint, authHeader: keyEntry.authHeader, authPrefix: keyEntry.authPrefix }
    : {};
  const result = await self.callAIWithTools(
    keyEntry.key,
    model,
    messageData.text,
    fullSystemPrompt,
    keyEntry.provider,
    tools,
    normalizedAttachments,
    legacyRoutePlan,
    legacyPreflight,
    legacyCustomOpts,
  );
  if (result.response && !result.response.startsWith("Error:")) {
    return { aiResponse: result.response };
  }
  return { lastError: result.response || "Empty response" };
}

// ── tools half: v1.5.86/v1.5.92 method-name compatibility ladder — single
// owner (moved verbatim out of runLegacyFallback so no half scores >30).
function resolveLegacyTools(self) {
  // Get tools for legacy mode
  // v1.5.86: Let getEnabledToolDefinitions handle security filtering
  // (web_search, web_fetch, scheduler are always available even in locked mode)
  if (!self.toolExecutor) return [];
  // v1.5.92: Try all method names for compatibility
  return (
    typeof self.toolExecutor.getEnabledToolDefinitions === "function"
      ? self.toolExecutor.getEnabledToolDefinitions() || []
      : typeof self.toolExecutor.getToolDefinitions === "function"
        ? self.toolExecutor.getToolDefinitions() || []
        : typeof self.toolExecutor.getAvailableTools === "function"
          ? self.toolExecutor.getAvailableTools() || []
          : []
  );
}

// ── key-walk half: [P3-84] bounded turn-resume rounds × key walk; owns
// lastError progression and the final error-humanization fallback.
async function runLegacyFallback(self, { aiResponse, allKeys, engineResult, fullSystemPrompt, messageData, normalizedAttachments }) {
  logger.debug("[Relay] Using legacy AI call (engine unavailable or failed)");
  let lastError = null;

  const tools = resolveLegacyTools(self);

  // [P3-84] Turn-level auto-resume (chatroom/TG surface): when the legacy
  // key walk dies on a TRANSIENT outage (network/DNS stall/429 storm) the
  // turn must not die — bounded rounds: retry the whole key walk after
  // 45/90/180s. Fatal classes (auth/moderation/our-own-400) fall through.
  const _tr = require("../../runtime/sdk/turn-resume");
  for (let _resumeRound = 0; _resumeRound <= _tr.MAX_TURN_RESUME_ROUNDS; _resumeRound++) {
    if (_resumeRound > 0) {
      const _delay = _tr.resumeDelayMs(_resumeRound);
      logger.warn(
        `[PM-Pipeline] 🔄 [TurnResume] round ${_resumeRound}/${_tr.MAX_TURN_RESUME_ROUNDS} in ${Math.round(_delay / 1000)}s — transient outage killed the key walk (${String(lastError).slice(0, 140)}); retrying instead of dying`,
      );
      await _tr.waitResumeDelay(_delay);
    }
    for (let i = 0; i < allKeys.length; i++) {
      const keyEntry = allKeys[i];
      const model = keyEntry.model || self.getDefaultModel(keyEntry.provider);
      logger.debug(`[Legacy] Attempt ${i + 1}/${allKeys.length}: ${keyEntry.name || keyEntry.provider} (${model})`);

      try {
        const r = await attemptLegacyKey(self, { keyEntry, model, tools, messageData, fullSystemPrompt, normalizedAttachments });
        if (r.blocked) {
          lastError = r.lastError;
          continue;
        }
        if (r.aiResponse) {
          aiResponse = r.aiResponse;
          logger.debug(`[Legacy] ✅ Success with ${keyEntry.name || keyEntry.provider}`);
          break;
        }
        lastError = r.lastError;
      } catch (e) {
        lastError = e.message;
      }
    }
    if (aiResponse) break;
    if (_resumeRound === _tr.MAX_TURN_RESUME_ROUNDS) break;
    if (!_tr.isTurnResumeEligible(new Error(String(lastError || "unknown")))) break;
  }

  if (!aiResponse) {
    aiResponse = self._pmHumanizeError(lastError, engineResult); // AME C652: error-humanization ladder -> relay-pm-errorhumanize-family.js (byte-verbatim pre-cut L460-474)
  }
  return aiResponse;
}

module.exports = { runLegacyFallback, attemptLegacyKey };
