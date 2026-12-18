// [AME C326] Token accounting extracted VERBATIM from agent.js L2063-2137 (zone sha1 932d9d80260d).
// Usage drain (AI SDK v6 await result.usage) + provider affinity (noteProviderSuccess)
// + token stats JSONL (_logTokenStats) + budget recordUsage. Zero behaviour change:
// this._getTokenBudget/this._threadId parameterised as getBudget/fallbackThreadId.
const logger = require("../logger");
const { _logTokenStats } = require("./token-stats-logger");
const { noteProviderSuccess } = require("./agent-helpers");

async function accountTokens({
  result,
  modelName,
  threadId,
  source,
  provider,
  selected,
  _stageT,
  getBudget,
  fallbackThreadId,
}) {
  let _usageData = null;
  try {
    const usage = await result.usage;
    if (usage) {
      // AI SDK v6 standardized fields (verified in ai@6.0.141 asLanguageModelUsage):
      // inputTokens / outputTokens / totalTokens / cachedInputTokens / raw.
      // promptTokens/completionTokens are OpenAI wire names — never present on result.usage.
      const inp = usage.inputTokens ?? usage.promptTokens ?? 0;
      const out = usage.outputTokens ?? usage.completionTokens ?? 0;
      const total = usage.totalTokens || inp + out;
      // AI SDK v6 exposes cache hits as `cachedInputTokens` (from inputTokens.cacheRead).
      // Legacy names cachedTokens/cacheReadInputTokens never exist -> cached was silently 0.
      // DeepSeek (OpenAI-compat path) doesn't populate prompt_tokens_details; its native
      // prompt_cache_hit_tokens survives in usage.raw — use as fallback. [Token Audit V3 P1-1]
      const cached =
        usage.cachedInputTokens ||
        usage.cachedTokens ||
        usage.cacheReadInputTokens ||
        usage.raw?.prompt_cache_hit_tokens ||
        0;
      const cachePct = inp > 0 ? Math.round((cached / inp) * 100) : 0;
      logger.info(
        `[SDK:Agent] 📊 Tokens → prompt: ${inp}, completion: ${out}, total: ${total}, cached: ${cached}(${cachePct}%) | model: ${modelName}`,
      );
      _usageData = { input: inp, output: out, total, cached };
      // [P2-11] Provider affinity — record which entry actually served this
      // conversation so future turns keep the warm prefix cache.
      // noteProviderSuccess swallows its own errors internally (best-effort).
      noteProviderSuccess({
        threadId,
        source,
        provider,
        model: modelName,
        key: selected?.selectedEntry?.key,
        inputTokens: inp,
      });
      // Token efficiency logging — desktop path (mirror of engine.js)
      _logTokenStats({
        stages: _stageT
          ? {
              agentStart: _stageT.agentStart,
              recallStart: _stageT.recallStart,
              recallDone: _stageT.recallDone,
              gsStart: _stageT.gsStart,
              gsDone: _stageT.gsDone,
              preLLM: _stageT.preLLM,
              llmCall: _stageT.llmCall,
              llmFirstToken: _stageT.llmFirstToken,
              memDone: _stageT.memDone,
              lessDone: _stageT.lessDone,
            }
          : undefined,
        provider: provider || null,
        model: modelName || null,
        prompt_tokens: inp,
        completion_tokens: out,
        cached_tokens: cached,
        total_tokens: total,
      });
      const budget = await getBudget;
      if (budget && total > 0)
        // [C773] cached tokens discounted from the gate ledger (observability
        // via meta keeps the full picture in byThread).
        await budget.recordUsage(total, modelName, "direct", {
          threadId: threadId || fallbackThreadId || null,
          inputTokens: inp,
          outputTokens: out,
          cachedTokens: cached,
        });
    }
  } catch (_) {
    /* usage not available — non-fatal */
  }
  return _usageData;
}

module.exports = { accountTokens };
